import { runInTransaction, connectDb, disconnectDb, trusted } from './core/db';
import { logger } from './core/logger';
import { postCommitBus } from './core/post-commit-bus';
import { closeRateLimitStore, getRateLimitStore } from './core/redis';
import { formatLocalDisplay } from './core/time';
import { sweepExpiredHolds } from './modules/booking/booking.lifecycle';
import { BookingModel } from './modules/booking/booking.model';
import {
  enqueueEmail,
  processDueEmailsBatch,
  recoverStaleEmailLocks,
} from './modules/notifications/notifications.service';
import { sweepPaymentReconciliations } from './modules/payments/payments.service';
import { TenantModel } from './modules/tenants/tenant.model';

const HOLD_EXPIRATION_INTERVAL_MS = 15_000;
const EMAIL_DISPATCH_INTERVAL_MS = 15_000;
const STALE_LOCK_RECOVERY_INTERVAL_MS = 30_000;
const APPOINTMENT_REMINDER_INTERVAL_MS = 60_000;
const PAYMENT_RECONCILIATION_INTERVAL_MS = 30_000;
const REMINDER_LOOKAHEAD_MS = 24 * 60 * 60 * 1000;

export interface RunningWorker {
  stop: () => Promise<void>;
}

export async function sweepAppointmentReminders(
  now: Date = new Date(),
  limit = 50,
): Promise<{ remindersSent: number }> {
  const windowEnd = new Date(now.getTime() + REMINDER_LOOKAHEAD_MS);

  const candidates = await BookingModel.find({
    status: 'CONFIRMED',
    reminderSentAt: null,
    serviceStartUtc: trusted({ $gte: now, $lte: windowEnd }),
  })
    .sort({ serviceStartUtc: 1 })
    .limit(limit)
    .select('_id')
    .lean();

  let remindersSent = 0;

  for (const candidate of candidates) {
    const reminded = await runInTransaction(async (session) => {
      const booking = await BookingModel.findOneAndUpdate(
        {
          _id: candidate._id,
          status: 'CONFIRMED',
          reminderSentAt: null,
        },
        trusted({
          $set: {
            reminderSentAt: now,
          },
        }),
        { session, new: true },
      );

      if (!booking) {
        return false;
      }

      const tenant = await TenantModel.findById(booking.tenantId)
        .select('name')
        .session(session)
        .lean();
      const tenantName = tenant?.name ?? 'Workspace';
      const appointmentLocal = formatLocalDisplay(
        booking.serviceStartUtc,
        booking.tenantTimezone,
      ).localStartDisplay;

      await enqueueEmail(
        {
          tenantId: booking.tenantId,
          bookingId: booking._id,
          userId: booking.customerId,
          idempotencyKey: `booking:${booking._id.toString()}:reminder`,
          toEmail: booking.customerSnapshot.email,
          templateKey: 'BOOKING_REMINDER',
          templatePayload: {
            customerName: booking.customerSnapshot.fullName,
            tenantName,
            bookingCode: booking.bookingCode,
            serviceName: booking.serviceSnapshot.name,
            providerName: booking.providerSnapshot.displayName,
            appointmentLocal,
          },
        },
        session,
      );

      return true;
    });

    if (reminded) {
      remindersSent += 1;
    }
  }

  if (remindersSent > 0) {
    postCommitBus.publish('email:wakeup', { reason: 'BOOKING_REMINDER' });
  }

  return { remindersSent };
}

interface SweepTask {
  name: string;
  intervalMs: number;
  run: () => Promise<void>;
}

export function startWorker(signal: AbortSignal): RunningWorker {
  const timers: NodeJS.Timeout[] = [];
  const inFlightTasks = new Set<Promise<void>>();
  let stopped = signal.aborted;

  function createGuardedRunner(name: string, fn: () => Promise<void>): () => Promise<void> {
    let running = false;

    return () => {
      if (stopped || signal.aborted || running) {
        return Promise.resolve();
      }

      running = true;
      const promise = (async () => {
        try {
          await fn();
        } catch (err) {
          logger.error({ err, sweep: name }, 'Worker sweep failed');
        } finally {
          running = false;
        }
      })();

      inFlightTasks.add(promise);
      void promise.finally(() => {
        inFlightTasks.delete(promise);
      });

      return promise;
    };
  }

  const runHoldExpiration = createGuardedRunner('hold-expiration', async () => {
    await sweepExpiredHolds();
  });

  const runEmailDispatch = createGuardedRunner('email-outbox-dispatch', async () => {
    await processDueEmailsBatch({ signal });
  });

  const runStaleLockRecovery = createGuardedRunner('stale-outbox-lock-recovery', async () => {
    await recoverStaleEmailLocks();
  });

  const runAppointmentReminders = createGuardedRunner('appointment-reminders', async () => {
    await sweepAppointmentReminders();
  });

  const runPaymentReconciliations = createGuardedRunner('payment-reconciliations', async () => {
    await sweepPaymentReconciliations();
  });

  const sweeps: SweepTask[] = [
    {
      name: 'hold-expiration',
      intervalMs: HOLD_EXPIRATION_INTERVAL_MS,
      run: runHoldExpiration,
    },
    {
      name: 'email-outbox-dispatch',
      intervalMs: EMAIL_DISPATCH_INTERVAL_MS,
      run: runEmailDispatch,
    },
    {
      name: 'stale-outbox-lock-recovery',
      intervalMs: STALE_LOCK_RECOVERY_INTERVAL_MS,
      run: runStaleLockRecovery,
    },
    {
      name: 'appointment-reminders',
      intervalMs: APPOINTMENT_REMINDER_INTERVAL_MS,
      run: runAppointmentReminders,
    },
    {
      name: 'payment-reconciliations',
      intervalMs: PAYMENT_RECONCILIATION_INTERVAL_MS,
      run: runPaymentReconciliations,
    },
  ];

  const unsubscribeEmailWakeup = postCommitBus.subscribe('email:wakeup', () => {
    if (!stopped && !signal.aborted) {
      void runEmailDispatch();
    }
  });

  const cleanup = (): void => {
    if (stopped) {
      return;
    }
    stopped = true;
    for (const timer of timers) {
      clearInterval(timer);
    }
    timers.length = 0;
    unsubscribeEmailWakeup();
  };

  signal.addEventListener('abort', cleanup, { once: true });

  if (!signal.aborted) {
    for (const sweep of sweeps) {
      const timer = setInterval(() => {
        void sweep.run();
      }, sweep.intervalMs);
      timer.unref?.();
      timers.push(timer);
    }

    // Immediate startup catch-up pass
    void runHoldExpiration();
    void runStaleLockRecovery().then(() => runEmailDispatch());
    void runPaymentReconciliations();
    void runAppointmentReminders();
  }

  return {
    stop: async (): Promise<void> => {
      cleanup();
      if (inFlightTasks.size > 0) {
        await Promise.allSettled(Array.from(inFlightTasks));
      }
    },
  };
}

if (require.main === module) {
  const shutdownController = new AbortController();
  let worker: RunningWorker | null = null;
  let shuttingDown = false;

  const handleSignal = (signalName: string): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ signal: signalName }, 'Standalone worker shutting down');
    shutdownController.abort();

    void (async () => {
      try {
        if (worker) {
          await worker.stop();
        }
        await Promise.allSettled([disconnectDb(), closeRateLimitStore()]);
        logger.info({ signal: signalName }, 'Standalone worker shutdown complete');
        process.exit(0);
      } catch (err) {
        logger.error({ err, signal: signalName }, 'Standalone worker shutdown failed');
        process.exit(1);
      }
    })();
  };

  process.on('SIGTERM', () => handleSignal('SIGTERM'));
  process.on('SIGINT', () => handleSignal('SIGINT'));

  (async () => {
    await connectDb();
    getRateLimitStore();
    worker = startWorker(shutdownController.signal);
    logger.info('Standalone worker started');
  })().catch((err: unknown) => {
    logger.fatal({ err }, 'Failed to start standalone worker');
    process.exit(1);
  });
}
