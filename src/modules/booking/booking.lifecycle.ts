import crypto from 'node:crypto';
import { type ClientSession, Types } from 'mongoose';
import { isDuplicateKeyError, runInTransaction, trusted } from '../../core/db';
import { ConflictError, ForbiddenError, NotFoundError } from '../../core/errors';
import { postCommitBus } from '../../core/post-commit-bus';
import { discretizeOccupiedSlots, formatLocalDisplay } from '../../core/time';
import { type AuditActorRole } from '../audit/audit-log.model';
import { recordAudit } from '../audit/audit.service';
import { assertWindowBookableInTx } from '../availability/availability.engine';
import type { SlotClaimReaderPort } from '../availability/availability.ports';
import { ProviderProfileModel } from '../catalog/provider-profile.model';
import { enqueueEmail } from '../notifications/notifications.service';
import { TenantModel } from '../tenants/tenant.model';
import { type BookingDocument, BookingModel } from './booking.model';
import { type SlotReleaseReason, SlotClaimModel } from './slot-claim.model';

export function createSlotClaimReaderPort(): SlotClaimReaderPort {
  return {
    async findActiveClaimsInRange(
      tenantId: Types.ObjectId,
      providerId: Types.ObjectId,
      rangeStartUtc: Date,
      rangeEndUtc: Date,
      session?: ClientSession,
    ) {
      const query = SlotClaimModel.find({
        tenantId,
        providerId,
        isActive: true,
        slotStartUtc: trusted({ $gte: rangeStartUtc, $lt: rangeEndUtc }),
      })
        .select('slotStartUtc status expiresAt')
        .lean();

      if (session) {
        query.session(session);
      }

      const rows = await query;
      return rows.map((row) => ({
        slotStartUtc: row.slotStartUtc,
        status: row.status as 'HELD' | 'CONFIRMED',
        expiresAt: row.expiresAt ?? null,
      }));
    },
  };
}

function formatMinorAmount(amountMinor: number, currency: string): string {
  return `${currency} ${(amountMinor / 100).toFixed(2)}`;
}

export async function expireSingleHold(
  bookingId: Types.ObjectId | string,
  reason: Extract<SlotReleaseReason, 'HOLD_EXPIRED' | 'PAYMENT_FAILED'> = 'HOLD_EXPIRED',
  now: Date = new Date(),
): Promise<BookingDocument | null> {
  const bookingObjectId =
    bookingId instanceof Types.ObjectId ? bookingId : new Types.ObjectId(bookingId);
  const targetStatus = reason === 'PAYMENT_FAILED' ? 'PAYMENT_FAILED' : 'EXPIRED';

  const expiredBooking = await runInTransaction(async (session) => {
    const booking = await BookingModel.findOneAndUpdate(
      {
        _id: bookingObjectId,
        status: 'PENDING_PAYMENT',
        'hold.expiresAt': trusted({ $lte: now }),
      },
      trusted({
        $set: {
          status: targetStatus,
          'hold.expiredAt': now,
          'hold.releasedAt': now,
        },
      }),
      { session, new: true },
    );

    if (!booking) {
      return null;
    }

    await SlotClaimModel.updateMany(
      { bookingId: booking._id, isActive: true },
      trusted({
        $set: {
          status: 'RELEASED',
          isActive: false,
          releasedAt: now,
          releaseReason: reason,
        },
      }),
      { session },
    );

    const tenant = await TenantModel.findById(booking.tenantId)
      .select('name')
      .session(session)
      .lean();
    const tenantName = tenant?.name ?? 'Workspace';
    const appointmentLocal = formatLocalDisplay(
      booking.serviceStartUtc,
      booking.tenantTimezone,
    ).localStartDisplay;

    if (targetStatus === 'PAYMENT_FAILED') {
      await enqueueEmail(
        {
          tenantId: booking.tenantId,
          bookingId: booking._id,
          userId: booking.customerId,
          idempotencyKey: `booking:${booking._id.toString()}:payment_failed`,
          toEmail: booking.customerSnapshot.email,
          templateKey: 'PAYMENT_FAILED',
          templatePayload: {
            customerName: booking.customerSnapshot.fullName,
            tenantName,
            bookingCode: booking.bookingCode,
            serviceName: booking.serviceSnapshot.name,
            failureReason: 'Hold expired after failed payment attempt',
          },
        },
        session,
      );
    } else {
      await enqueueEmail(
        {
          tenantId: booking.tenantId,
          bookingId: booking._id,
          userId: booking.customerId,
          idempotencyKey: `booking:${booking._id.toString()}:expired`,
          toEmail: booking.customerSnapshot.email,
          templateKey: 'BOOKING_EXPIRED',
          templatePayload: {
            customerName: booking.customerSnapshot.fullName,
            tenantName,
            bookingCode: booking.bookingCode,
            serviceName: booking.serviceSnapshot.name,
            appointmentLocal,
          },
        },
        session,
      );
    }

    await recordAudit(
      {
        tenantId: booking.tenantId,
        actorUserId: null,
        actorRole: 'SYSTEM_WORKER',
        action: targetStatus === 'PAYMENT_FAILED' ? 'BOOKING_PAYMENT_FAILED' : 'BOOKING_EXPIRED',
        resourceType: 'Booking',
        resourceId: booking._id.toString(),
        metadata: {
          bookingCode: booking.bookingCode,
          reason,
        },
      },
      session,
    );

    return booking;
  });

  if (expiredBooking) {
    postCommitBus.publish('slot:released', {
      tenantId: expiredBooking.tenantId.toString(),
      providerId: expiredBooking.providerId.toString(),
      slotStartUtc: expiredBooking.occupiedSlotsUtc.map((d) => d.toISOString()),
      reason,
    });

    postCommitBus.publish('booking:expired', {
      tenantId: expiredBooking.tenantId.toString(),
      bookingId: expiredBooking._id.toString(),
      providerId: expiredBooking.providerId.toString(),
      customerId: expiredBooking.customerId.toString(),
      status: expiredBooking.status,
      expiredAt: now.toISOString(),
    });
  }

  return expiredBooking;
}

export async function sweepExpiredHolds(
  now: Date = new Date(),
  limit = 50,
): Promise<{ expiredCount: number }> {
  const candidates = await BookingModel.find({
    status: 'PENDING_PAYMENT',
    'hold.expiresAt': trusted({ $lte: now }),
  })
    .sort({ 'hold.expiresAt': 1 })
    .limit(limit)
    .select('_id')
    .lean();

  let expiredCount = 0;
  for (const candidate of candidates) {
    const expired = await expireSingleHold(candidate._id, 'HOLD_EXPIRED', now);
    if (expired) {
      expiredCount += 1;
    }
  }

  return { expiredCount };
}

export interface ConfirmBookingInTxParams {
  tenantId: Types.ObjectId;
  bookingId: Types.ObjectId;
  confirmedAt?: Date;
  actorUserId?: Types.ObjectId | null;
  actorRole?: AuditActorRole;
  correlationId?: string;
}

export async function confirmBookingInTx(
  params: ConfirmBookingInTxParams,
  session: ClientSession,
): Promise<BookingDocument | null> {
  const confirmedAt = params.confirmedAt ?? new Date();

  const booking = await BookingModel.findOneAndUpdate(
    {
      _id: params.bookingId,
      tenantId: params.tenantId,
      status: 'PENDING_PAYMENT',
    },
    trusted({
      $set: {
        status: 'CONFIRMED',
        confirmedAt,
      },
    }),
    { session, new: true },
  );

  if (!booking) {
    return null;
  }

  await SlotClaimModel.updateMany(
    { bookingId: booking._id, isActive: true },
    trusted({
      $set: {
        status: 'CONFIRMED',
        isActive: true,
        expiresAt: null,
      },
    }),
    { session },
  );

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
      idempotencyKey: `booking:${booking._id.toString()}:confirmed`,
      toEmail: booking.customerSnapshot.email,
      templateKey: 'BOOKING_CONFIRMED',
      templatePayload: {
        customerName: booking.customerSnapshot.fullName,
        tenantName,
        bookingCode: booking.bookingCode,
        serviceName: booking.serviceSnapshot.name,
        providerName: booking.providerSnapshot.displayName,
        appointmentLocal,
        amountFormatted: formatMinorAmount(booking.pricing.totalMinor, booking.pricing.currency),
        ...(booking.notes ? { notes: booking.notes } : {}),
      },
    },
    session,
  );

  await recordAudit(
    {
      tenantId: booking.tenantId,
      actorUserId: params.actorUserId ?? null,
      actorRole: params.actorRole ?? 'WEBHOOK',
      action: 'BOOKING_CONFIRMED',
      resourceType: 'Booking',
      resourceId: booking._id.toString(),
      correlationId: params.correlationId,
      metadata: {
        bookingCode: booking.bookingCode,
        confirmedAt: confirmedAt.toISOString(),
      },
    },
    session,
  );

  return booking;
}

export interface CancelBookingInTxParams {
  tenantId: Types.ObjectId;
  bookingId: Types.ObjectId;
  actorUserId: Types.ObjectId;
  actorRole: 'CUSTOMER' | 'TENANT_ADMIN';
  reason?: string;
  issueRefund?: boolean;
  cancellationWindowMinutes: number;
  tenantName: string;
  now?: Date;
  correlationId?: string;
}

export interface CancelBookingResult {
  booking: BookingDocument;
  targetStatus: 'CANCELLED' | 'REFUND_PENDING';
  refundEligible: boolean;
}

export async function cancelBookingInTx(
  params: CancelBookingInTxParams,
  session: ClientSession,
): Promise<CancelBookingResult> {
  const now = params.now ?? new Date();
  const booking = await BookingModel.findOne({
    _id: params.bookingId,
    tenantId: params.tenantId,
  }).session(session);

  if (!booking) {
    throw new NotFoundError('RESOURCE_NOT_FOUND', 'Booking not found');
  }

  if (params.actorRole === 'CUSTOMER' && !booking.customerId.equals(params.actorUserId)) {
    throw new ForbiddenError('FORBIDDEN', 'You do not have permission to cancel this booking');
  }

  if (booking.status !== 'PENDING_PAYMENT' && booking.status !== 'CONFIRMED') {
    throw new ConflictError(
      'INVALID_STATE_TRANSITION',
      `Cannot cancel a booking in status ${booking.status}`,
    );
  }

  let targetStatus: 'CANCELLED' | 'REFUND_PENDING' = 'CANCELLED';
  let refundEligible = false;

  if (booking.status === 'CONFIRMED') {
    if (params.actorRole === 'CUSTOMER') {
      const cutoffMs =
        booking.serviceStartUtc.getTime() - params.cancellationWindowMinutes * 60_000;
      if (now.getTime() > cutoffMs) {
        throw new ConflictError(
          'CANCELLATION_WINDOW_CLOSED',
          'The self-service cancellation window for this appointment has passed',
        );
      }
    }

    refundEligible = params.actorRole === 'TENANT_ADMIN' ? (params.issueRefund ?? true) : true;
    targetStatus = refundEligible ? 'REFUND_PENDING' : 'CANCELLED';
  }

  const updated = await BookingModel.findOneAndUpdate(
    { _id: booking._id, tenantId: params.tenantId, status: booking.status },
    trusted({
      $set: {
        status: targetStatus,
        cancellation: {
          cancelledAt: now,
          cancelledByUserId: params.actorUserId,
          cancelledByRole: params.actorRole,
          ...(params.reason ? { reason: params.reason } : {}),
          refundEligible,
        },
      },
    }),
    { session, new: true },
  );

  if (!updated) {
    throw new ConflictError(
      'INVALID_STATE_TRANSITION',
      'Booking status changed concurrently during cancellation',
    );
  }

  await SlotClaimModel.updateMany(
    { bookingId: updated._id, isActive: true },
    trusted({
      $set: {
        status: 'RELEASED',
        isActive: false,
        releasedAt: now,
        releaseReason: 'CANCELLED',
      },
    }),
    { session },
  );

  const appointmentLocal = formatLocalDisplay(
    updated.serviceStartUtc,
    updated.tenantTimezone,
  ).localStartDisplay;

  await enqueueEmail(
    {
      tenantId: updated.tenantId,
      bookingId: updated._id,
      userId: updated.customerId,
      idempotencyKey: `booking:${updated._id.toString()}:cancelled`,
      toEmail: updated.customerSnapshot.email,
      templateKey: 'BOOKING_CANCELLED',
      templatePayload: {
        customerName: updated.customerSnapshot.fullName,
        tenantName: params.tenantName,
        bookingCode: updated.bookingCode,
        serviceName: updated.serviceSnapshot.name,
        appointmentLocal,
        ...(params.reason ? { reason: params.reason } : {}),
        refundInitiated: refundEligible,
      },
    },
    session,
  );

  await recordAudit(
    {
      tenantId: updated.tenantId,
      actorUserId: params.actorUserId,
      actorRole: params.actorRole,
      action: 'BOOKING_CANCELLED',
      resourceType: 'Booking',
      resourceId: updated._id.toString(),
      correlationId: params.correlationId,
      metadata: {
        bookingCode: updated.bookingCode,
        previousStatus: booking.status,
        targetStatus,
        refundEligible,
        ...(params.reason ? { reason: params.reason } : {}),
      },
    },
    session,
  );

  return { booking: updated, targetStatus, refundEligible };
}

export async function cancelBooking(
  params: Omit<CancelBookingInTxParams, 'now'>,
  now: Date = new Date(),
): Promise<CancelBookingResult> {
  const result = await runInTransaction((session) =>
    cancelBookingInTx({ ...params, now }, session),
  );

  postCommitBus.publish('slot:released', {
    tenantId: result.booking.tenantId.toString(),
    providerId: result.booking.providerId.toString(),
    slotStartUtc: result.booking.occupiedSlotsUtc.map((d) => d.toISOString()),
    reason: 'CANCELLED',
  });

  postCommitBus.publish('booking:cancelled', {
    tenantId: result.booking.tenantId.toString(),
    bookingId: result.booking._id.toString(),
    providerId: result.booking.providerId.toString(),
    customerId: result.booking.customerId.toString(),
    status: result.booking.status,
    cancelledAt: now.toISOString(),
  });

  return result;
}

export interface RescheduleBookingParams {
  tenantId: Types.ObjectId;
  bookingId: Types.ObjectId;
  actorUserId: Types.ObjectId;
  actorRole: 'CUSTOMER' | 'PROVIDER' | 'TENANT_ADMIN';
  serviceStartUtc: Date;
  reason?: string;
  cancellationWindowMinutes: number;
  tenantName: string;
  correlationId?: string;
}

export interface RescheduleBookingResult {
  booking: BookingDocument;
  previousOccupiedSlotsUtc: Date[];
}

export async function rescheduleBooking(
  params: RescheduleBookingParams,
  now?: Date,
): Promise<RescheduleBookingResult> {
  let hasRetriedStaleReclamation = false;

  while (true) {
    const attemptNow = now ?? new Date();
    let bookingProviderId: Types.ObjectId | null = null;
    let occupiedSlotsForReclamation: Date[] = [];

    try {
      const txResult = await runInTransaction(async (session) => {
        const booking = await BookingModel.findOne({
          _id: params.bookingId,
          tenantId: params.tenantId,
        }).session(session);

        if (!booking) {
          throw new NotFoundError('RESOURCE_NOT_FOUND', 'Booking not found');
        }

        if (params.actorRole === 'CUSTOMER') {
          if (!booking.customerId.equals(params.actorUserId)) {
            throw new ForbiddenError(
              'FORBIDDEN',
              'You do not have permission to reschedule this booking',
            );
          }
        } else if (params.actorRole === 'PROVIDER') {
          const provider = await ProviderProfileModel.findOne({
            tenantId: params.tenantId,
            userId: params.actorUserId,
          })
            .select('_id')
            .session(session)
            .lean();
          if (!provider || !booking.providerId.equals(provider._id)) {
            throw new ForbiddenError(
              'FORBIDDEN',
              'You do not have permission to reschedule this booking',
            );
          }
        }

        if (booking.status !== 'PENDING_PAYMENT' && booking.status !== 'CONFIRMED') {
          throw new ConflictError(
            'INVALID_STATE_TRANSITION',
            `Cannot reschedule a booking in status ${booking.status}`,
          );
        }

        if (
          booking.status === 'PENDING_PAYMENT' &&
          booking.hold.expiresAt.getTime() <= attemptNow.getTime()
        ) {
          throw new ConflictError(
            'HOLD_EXPIRED',
            'Booking hold has expired and cannot be rescheduled',
          );
        }

        if (booking.status === 'CONFIRMED' && params.actorRole === 'CUSTOMER') {
          const cutoffMs =
            booking.serviceStartUtc.getTime() - params.cancellationWindowMinutes * 60_000;
          if (attemptNow.getTime() > cutoffMs) {
            throw new ConflictError(
              'CANCELLATION_WINDOW_CLOSED',
              'The self-service reschedule window for this appointment has passed',
            );
          }
        }

        const discretized = discretizeOccupiedSlots({
          serviceStartUtc: params.serviceStartUtc,
          durationMinutes: booking.serviceSnapshot.durationMinutes,
          beforeBufferMinutes: booking.serviceSnapshot.beforeBufferMinutes,
          afterBufferMinutes: booking.serviceSnapshot.afterBufferMinutes,
        });

        bookingProviderId = booking.providerId;
        occupiedSlotsForReclamation = discretized.occupiedSlotsUtc;

        await assertWindowBookableInTx({
          tenantId: params.tenantId,
          providerId: booking.providerId,
          serviceId: booking.serviceId,
          serviceStartUtc: params.serviceStartUtc,
          effectiveStartUtc: discretized.effectiveStartUtc,
          effectiveEndUtc: discretized.effectiveEndUtc,
          now: attemptNow,
          session,
        });

        await SlotClaimModel.updateMany(
          { bookingId: booking._id, isActive: true },
          trusted({
            $set: {
              status: 'RELEASED',
              isActive: false,
              releasedAt: attemptNow,
              expiresAt: null,
            },
          }),
          { session },
        );

        const claimStatus =
          booking.status === 'CONFIRMED' ? ('CONFIRMED' as const) : ('HELD' as const);
        const claimExpiresAt = booking.status === 'CONFIRMED' ? null : booking.hold.expiresAt;
        const newClaimDocs = discretized.segments.map((seg) => ({
          tenantId: params.tenantId,
          providerId: booking.providerId,
          bookingId: booking._id,
          slotStartUtc: seg.slotStartUtc,
          segmentType: seg.segmentType,
          status: claimStatus,
          isActive: true,
          expiresAt: claimExpiresAt,
        }));

        await SlotClaimModel.insertMany(newClaimDocs, { session, ordered: true });

        const previousServiceStartUtc = booking.serviceStartUtc;
        const previousOccupiedSlotsUtc = booking.occupiedSlotsUtc;

        const updated = await BookingModel.findOneAndUpdate(
          { _id: booking._id, tenantId: params.tenantId, status: booking.status },
          trusted({
            $set: {
              serviceStartUtc: params.serviceStartUtc,
              serviceEndUtc: discretized.serviceEndUtc,
              effectiveStartUtc: discretized.effectiveStartUtc,
              effectiveEndUtc: discretized.effectiveEndUtc,
              occupiedSlotsUtc: discretized.occupiedSlotsUtc,
              ...(booking.status === 'CONFIRMED' ? { reminderSentAt: null } : {}),
            },
          }),
          { session, new: true },
        );

        if (!updated) {
          throw new ConflictError(
            'INVALID_STATE_TRANSITION',
            'Booking status changed concurrently during reschedule',
          );
        }

        const appointmentLocal = formatLocalDisplay(
          updated.serviceStartUtc,
          updated.tenantTimezone,
        ).localStartDisplay;
        const emailIdempotencyKey = `booking:${updated._id.toString()}:rescheduled:${attemptNow.getTime()}:${crypto.randomBytes(4).toString('hex')}`;

        if (updated.status === 'CONFIRMED') {
          await enqueueEmail(
            {
              tenantId: updated.tenantId,
              bookingId: updated._id,
              userId: updated.customerId,
              idempotencyKey: emailIdempotencyKey,
              toEmail: updated.customerSnapshot.email,
              templateKey: 'BOOKING_CONFIRMED',
              subject: `[${params.tenantName}] Booking rescheduled (${updated.bookingCode})`,
              templatePayload: {
                customerName: updated.customerSnapshot.fullName,
                tenantName: params.tenantName,
                bookingCode: updated.bookingCode,
                serviceName: updated.serviceSnapshot.name,
                providerName: updated.providerSnapshot.displayName,
                appointmentLocal,
                amountFormatted: formatMinorAmount(
                  updated.pricing.totalMinor,
                  updated.pricing.currency,
                ),
                ...(updated.notes ? { notes: updated.notes } : {}),
              },
            },
            session,
          );
        } else {
          const holdExpiresLocal = formatLocalDisplay(
            updated.hold.expiresAt,
            updated.tenantTimezone,
          ).localStartDisplay;
          await enqueueEmail(
            {
              tenantId: updated.tenantId,
              bookingId: updated._id,
              userId: updated.customerId,
              idempotencyKey: emailIdempotencyKey,
              toEmail: updated.customerSnapshot.email,
              templateKey: 'BOOKING_HOLD_CREATED',
              subject: `[${params.tenantName}] Booking hold rescheduled (${updated.bookingCode})`,
              templatePayload: {
                customerName: updated.customerSnapshot.fullName,
                tenantName: params.tenantName,
                bookingCode: updated.bookingCode,
                serviceName: updated.serviceSnapshot.name,
                providerName: updated.providerSnapshot.displayName,
                appointmentLocal,
                holdExpiresLocal,
                amountFormatted: formatMinorAmount(
                  updated.pricing.totalMinor,
                  updated.pricing.currency,
                ),
              },
            },
            session,
          );
        }

        await recordAudit(
          {
            tenantId: updated.tenantId,
            actorUserId: params.actorUserId,
            actorRole: params.actorRole,
            action: 'BOOKING_RESCHEDULED',
            resourceType: 'Booking',
            resourceId: updated._id.toString(),
            correlationId: params.correlationId,
            metadata: {
              bookingCode: updated.bookingCode,
              previousServiceStartUtc: previousServiceStartUtc.toISOString(),
              newServiceStartUtc: updated.serviceStartUtc.toISOString(),
              ...(params.reason ? { reason: params.reason } : {}),
            },
          },
          session,
        );

        return {
          booking: updated,
          previousOccupiedSlotsUtc,
        };
      });

      postCommitBus.publish('slot:released', {
        tenantId: txResult.booking.tenantId.toString(),
        providerId: txResult.booking.providerId.toString(),
        slotStartUtc: txResult.previousOccupiedSlotsUtc.map((d) => d.toISOString()),
      });

      postCommitBus.publish('slot:held', {
        tenantId: txResult.booking.tenantId.toString(),
        providerId: txResult.booking.providerId.toString(),
        slotStartUtc: txResult.booking.occupiedSlotsUtc.map((d) => d.toISOString()),
        expiresAt: txResult.booking.hold.expiresAt.toISOString(),
      });

      return txResult;
    } catch (err) {
      if (!isDuplicateKeyError(err)) {
        throw err;
      }

      const conflictingClaims =
        bookingProviderId && occupiedSlotsForReclamation.length > 0
          ? await SlotClaimModel.find({
              tenantId: params.tenantId,
              providerId: bookingProviderId,
              isActive: true,
              slotStartUtc: trusted({ $in: occupiedSlotsForReclamation }),
              bookingId: trusted({ $ne: params.bookingId }),
            })
              .select('bookingId status expiresAt')
              .lean()
          : [];

      const hasActiveOrConfirmedConflict = conflictingClaims.some(
        (claim) =>
          claim.status === 'CONFIRMED' ||
          !claim.expiresAt ||
          claim.expiresAt.getTime() > attemptNow.getTime(),
      );

      if (
        hasActiveOrConfirmedConflict ||
        conflictingClaims.length === 0 ||
        hasRetriedStaleReclamation
      ) {
        throw new ConflictError(
          'SLOT_ALREADY_CLAIMED',
          'One or more requested time segments are no longer available.',
        );
      }

      const distinctStaleBookingIds = [
        ...new Set(conflictingClaims.map((claim) => claim.bookingId.toString())),
      ];
      for (const staleBookingId of distinctStaleBookingIds) {
        await expireSingleHold(staleBookingId, 'HOLD_EXPIRED', attemptNow);
      }

      hasRetriedStaleReclamation = true;
    }
  }
}
