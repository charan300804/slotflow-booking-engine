import { Types } from 'mongoose';
import { postCommitBus } from '../src/core/post-commit-bus';
import { AuditLogModel } from '../src/modules/audit/audit-log.model';
import { sweepExpiredHolds } from '../src/modules/booking/booking.lifecycle';
import { BookingModel } from '../src/modules/booking/booking.model';
import { SlotClaimModel } from '../src/modules/booking/slot-claim.model';
import { EmailOutboxModel } from '../src/modules/notifications/email-outbox.model';
import { recoverStaleEmailLocks } from '../src/modules/notifications/notifications.service';
import { TenantModel } from '../src/modules/tenants/tenant.model';
import { startWorker, sweepAppointmentReminders } from '../src/worker';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.helper';

jest.setTimeout(60_000);

function alignedUtc(offsetHoursFromBase: number, baseMs: number): Date {
  return new Date(baseMs + offsetHoursFromBase * 60 * 60 * 1000);
}

describe('Embedded & Standalone Worker Sweeps', () => {
  beforeAll(async () => {
    await startTestDb();
  });

  afterAll(async () => {
    await stopTestDb();
  });

  beforeEach(async () => {
    await clearTestDb();
  });

  async function seedTenant() {
    return TenantModel.create({
      name: 'Worker Test Clinic',
      slug: `worker-clinic-${new Types.ObjectId().toString().slice(-6)}`,
      category: 'CLINIC',
      status: 'ACTIVE',
      timezone: 'UTC',
      currency: 'USD',
      bookingSettings: {
        slotStepMinutes: 15,
        defaultHoldMinutes: 10,
        minNoticeMinutes: 60,
        maxAdvanceBookingDays: 60,
        cancellationWindowMinutes: 120,
      },
      paymentConfig: {
        enabledGateways: ['STRIPE'],
        defaultGateway: 'STRIPE',
      },
      ownerUserId: new Types.ObjectId(),
    });
  }

  function buildBookingDoc(params: {
    tenantId: Types.ObjectId;
    bookingCode: string;
    status: 'CONFIRMED' | 'PENDING_PAYMENT';
    serviceStartUtc: Date;
    holdExpiresAt: Date;
    reminderSentAt?: Date | null;
  }) {
    const serviceEndUtc = new Date(params.serviceStartUtc.getTime() + 30 * 60 * 1000);
    return {
      tenantId: params.tenantId,
      bookingCode: params.bookingCode,
      providerId: new Types.ObjectId(),
      serviceId: new Types.ObjectId(),
      customerId: new Types.ObjectId(),
      createdByUserId: new Types.ObjectId(),
      idempotencyKey: `idem-${params.bookingCode}-${new Types.ObjectId().toString()}`,
      idempotencyRequestHash: 'a'.repeat(64),
      status: params.status,
      serviceStartUtc: params.serviceStartUtc,
      serviceEndUtc,
      effectiveStartUtc: params.serviceStartUtc,
      effectiveEndUtc: serviceEndUtc,
      occupiedSlotsUtc: [
        params.serviceStartUtc,
        new Date(params.serviceStartUtc.getTime() + 15 * 60 * 1000),
      ],
      providerTimezone: 'UTC',
      tenantTimezone: 'UTC',
      serviceSnapshot: {
        name: 'Consultation',
        durationMinutes: 30,
        beforeBufferMinutes: 0,
        afterBufferMinutes: 0,
        priceMinor: 5000,
        currency: 'USD',
      },
      providerSnapshot: {
        displayName: 'Dr. Worker',
        userId: new Types.ObjectId(),
      },
      customerSnapshot: {
        fullName: 'Alice Customer',
        email: 'alice@example.com',
      },
      pricing: {
        subtotalMinor: 5000,
        taxMinor: 0,
        totalMinor: 5000,
        refundedMinor: 0,
        currency: 'USD',
      },
      hold: {
        expiresAt: params.holdExpiresAt,
      },
      reconciliation: { status: 'NONE' as const },
      ...(params.status === 'CONFIRMED' ? { confirmedAt: new Date() } : {}),
      reminderSentAt: params.reminderSentAt ?? null,
    };
  }

  it('sweepAppointmentReminders sends reminders once for CONFIRMED bookings within 24h', async () => {
    const tenant = await seedTenant();
    const nowMs = Math.ceil(Date.now() / (15 * 60 * 1000)) * (15 * 60 * 1000);
    const now = new Date(nowMs);

    const dueBooking = await BookingModel.create(
      buildBookingDoc({
        tenantId: tenant._id,
        bookingCode: 'BK-REM-DUE',
        status: 'CONFIRMED',
        serviceStartUtc: alignedUtc(12, nowMs),
        holdExpiresAt: new Date(nowMs - 60_000),
      }),
    );

    // Too far in future (25h)
    await BookingModel.create(
      buildBookingDoc({
        tenantId: tenant._id,
        bookingCode: 'BK-REM-FAR',
        status: 'CONFIRMED',
        serviceStartUtc: alignedUtc(25, nowMs),
        holdExpiresAt: new Date(nowMs - 60_000),
      }),
    );

    // Not confirmed
    await BookingModel.create(
      buildBookingDoc({
        tenantId: tenant._id,
        bookingCode: 'BK-REM-HOLD',
        status: 'PENDING_PAYMENT',
        serviceStartUtc: alignedUtc(6, nowMs),
        holdExpiresAt: new Date(nowMs + 600_000),
      }),
    );

    const firstPass = await sweepAppointmentReminders(now);
    expect(firstPass.remindersSent).toBe(1);

    const updatedDue = await BookingModel.findById(dueBooking._id).lean();
    expect(updatedDue?.reminderSentAt).toBeTruthy();

    const outboxDocs = await EmailOutboxModel.find({ templateKey: 'BOOKING_REMINDER' }).lean();
    expect(outboxDocs).toHaveLength(1);
    expect(outboxDocs[0]?.bookingId?.toString()).toBe(dueBooking._id.toString());
    expect(outboxDocs[0]?.idempotencyKey).toBe(`booking:${dueBooking._id.toString()}:reminder`);

    // Second pass must be idempotent
    const secondPass = await sweepAppointmentReminders(now);
    expect(secondPass.remindersSent).toBe(0);
    const outboxAfter = await EmailOutboxModel.find({ templateKey: 'BOOKING_REMINDER' }).lean();
    expect(outboxAfter).toHaveLength(1);
  });

  it('sweepExpiredHolds expires overdue PENDING_PAYMENT holds and releases SlotClaims', async () => {
    const tenant = await seedTenant();
    const nowMs = Math.ceil(Date.now() / (15 * 60 * 1000)) * (15 * 60 * 1000);
    const now = new Date(nowMs);

    const expiredBooking = await BookingModel.create(
      buildBookingDoc({
        tenantId: tenant._id,
        bookingCode: 'BK-EXP-1',
        status: 'PENDING_PAYMENT',
        serviceStartUtc: alignedUtc(4, nowMs),
        holdExpiresAt: new Date(nowMs - 5_000),
      }),
    );

    const activeHoldBooking = await BookingModel.create(
      buildBookingDoc({
        tenantId: tenant._id,
        bookingCode: 'BK-ACT-1',
        status: 'PENDING_PAYMENT',
        serviceStartUtc: alignedUtc(6, nowMs),
        holdExpiresAt: new Date(nowMs + 300_000),
      }),
    );

    await SlotClaimModel.create([
      {
        tenantId: tenant._id,
        providerId: expiredBooking.providerId,
        bookingId: expiredBooking._id,
        slotStartUtc: expiredBooking.occupiedSlotsUtc[0]!,
        segmentType: 'SERVICE',
        status: 'HELD',
        isActive: true,
        expiresAt: expiredBooking.hold.expiresAt,
      },
      {
        tenantId: tenant._id,
        providerId: activeHoldBooking.providerId,
        bookingId: activeHoldBooking._id,
        slotStartUtc: activeHoldBooking.occupiedSlotsUtc[0]!,
        segmentType: 'SERVICE',
        status: 'HELD',
        isActive: true,
        expiresAt: activeHoldBooking.hold.expiresAt,
      },
    ]);

    const result = await sweepExpiredHolds(now);
    expect(result.expiredCount).toBe(1);

    const reloadedExpired = await BookingModel.findById(expiredBooking._id).lean();
    expect(reloadedExpired?.status).toBe('EXPIRED');

    const reloadedActive = await BookingModel.findById(activeHoldBooking._id).lean();
    expect(reloadedActive?.status).toBe('PENDING_PAYMENT');

    const releasedClaims = await SlotClaimModel.find({ bookingId: expiredBooking._id }).lean();
    expect(releasedClaims[0]?.status).toBe('RELEASED');
    expect(releasedClaims[0]?.isActive).toBe(false);
    expect(releasedClaims[0]?.releaseReason).toBe('HOLD_EXPIRED');

    const expiredEmails = await EmailOutboxModel.find({
      bookingId: expiredBooking._id,
      templateKey: 'BOOKING_EXPIRED',
    }).lean();
    expect(expiredEmails).toHaveLength(1);

    const audit = await AuditLogModel.findOne({
      resourceId: expiredBooking._id.toString(),
      action: 'BOOKING_EXPIRED',
    }).lean();
    expect(audit).toBeTruthy();
  });

  it('recoverStaleEmailLocks resets expired PROCESSING locks back to PENDING', async () => {
    const now = new Date();

    const staleItem = await EmailOutboxModel.create({
      idempotencyKey: 'stale-lock-1',
      toEmail: 'stale@example.com',
      templateKey: 'REGISTRATION_CONFIRMATION',
      subject: 'Welcome',
      templatePayload: { fullName: 'Stale User' },
      status: 'PROCESSING',
      attempts: 0,
      maxAttempts: 5,
      nextAttemptAt: new Date(now.getTime() - 120_000),
      lockedUntil: new Date(now.getTime() - 10_000),
      lockOwner: 'crashed-instance',
    });

    const freshItem = await EmailOutboxModel.create({
      idempotencyKey: 'fresh-lock-1',
      toEmail: 'fresh@example.com',
      templateKey: 'REGISTRATION_CONFIRMATION',
      subject: 'Welcome',
      templatePayload: { fullName: 'Fresh User' },
      status: 'PROCESSING',
      attempts: 0,
      maxAttempts: 5,
      nextAttemptAt: new Date(now.getTime() - 10_000),
      lockedUntil: new Date(now.getTime() + 60_000),
      lockOwner: 'active-instance',
    });

    const recovered = await recoverStaleEmailLocks(now);
    expect(recovered.recoveredCount).toBe(1);

    const reloadedStale = await EmailOutboxModel.findById(staleItem._id).lean();
    expect(reloadedStale?.status).toBe('PENDING');
    expect(reloadedStale?.lockedUntil).toBeNull();
    expect(reloadedStale?.lockOwner).toBeNull();

    const reloadedFresh = await EmailOutboxModel.findById(freshItem._id).lean();
    expect(reloadedFresh?.status).toBe('PROCESSING');
    expect(reloadedFresh?.lockOwner).toBe('active-instance');
  });

  it('startWorker aborts and stops cleanly without leaving active listeners or errors', async () => {
    const controller = new AbortController();
    const worker = startWorker(controller.signal);

    // Let startup catch-up sweeps settle briefly, then abort
    await new Promise((resolve) => setTimeout(resolve, 100));
    controller.abort();
    await expect(worker.stop()).resolves.toBeUndefined();

    // Calling stop again is idempotent, and publishing email:wakeup after abort does not throw
    await expect(worker.stop()).resolves.toBeUndefined();
    expect(() => {
      postCommitBus.publish('email:wakeup', { reason: 'POST_ABORT_CHECK' });
    }).not.toThrow();
  });
});
