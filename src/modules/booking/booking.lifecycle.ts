import { type ClientSession, Types } from 'mongoose';
import { runInTransaction, trusted } from '../../core/db';
import { ConflictError, ForbiddenError, NotFoundError } from '../../core/errors';
import { postCommitBus } from '../../core/post-commit-bus';
import { formatLocalDisplay } from '../../core/time';
import { type AuditActorRole } from '../audit/audit-log.model';
import { recordAudit } from '../audit/audit.service';
import type { SlotClaimReaderPort } from '../availability/availability.ports';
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
