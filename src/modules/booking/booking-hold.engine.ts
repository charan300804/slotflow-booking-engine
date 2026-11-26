import crypto from 'node:crypto';
import type { ClientSession, Types } from 'mongoose';
import { isDuplicateKeyError, runInTransaction, trusted } from '../../core/db';
import { ConflictError, NotFoundError, ValidationError } from '../../core/errors';
import { postCommitBus } from '../../core/post-commit-bus';
import {
  discretizeOccupiedSlots,
  formatLocalDisplay,
  formatUtcBookingDateStamp,
} from '../../core/time';
import { recordAudit } from '../audit/audit.service';
import { assertWindowBookableInTx } from '../availability/availability.engine';
import { ProviderProfileModel } from '../catalog/provider-profile.model';
import { ServiceModel } from '../catalog/service.model';
import { UserModel } from '../identity/user.model';
import { enqueueEmail } from '../notifications/notifications.service';
import { TenantMembershipModel } from '../tenants/tenant-membership.model';
import { TenantModel } from '../tenants/tenant.model';
import { expireSingleHold } from './booking.lifecycle';
import { type BookingDocument, BookingModel } from './booking.model';
import { SlotClaimModel } from './slot-claim.model';

export interface ExecuteHoldTransactionParams {
  tenantId: Types.ObjectId;
  providerId: Types.ObjectId;
  serviceId: Types.ObjectId;
  customerId: Types.ObjectId;
  createdByUserId: Types.ObjectId;
  actorRole: 'CUSTOMER' | 'TENANT_ADMIN';
  serviceStartUtc: Date;
  idempotencyKey: string;
  notes?: string;
  correlationId?: string;
  now?: Date;
}

export type BeforeCommitHook = (booking: BookingDocument, session: ClientSession) => Promise<void>;

export interface ExecuteHoldTransactionResult {
  booking: BookingDocument;
  isIdempotentReplay: boolean;
}

export function computeIdempotencyRequestHash(input: {
  providerId: Types.ObjectId;
  serviceId: Types.ObjectId;
  serviceStartUtc: Date;
  customerId: Types.ObjectId;
}): string {
  const canonical = JSON.stringify({
    providerId: input.providerId.toString(),
    serviceId: input.serviceId.toString(),
    serviceStartUtc: input.serviceStartUtc.toISOString(),
    customerId: input.customerId.toString(),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function generateBookingCode(now: Date): string {
  const dateStamp = formatUtcBookingDateStamp(now);
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `BK-${dateStamp}-${suffix}`;
}

function formatMinorAmount(amountMinor: number, currency: string): string {
  return `${currency} ${(amountMinor / 100).toFixed(2)}`;
}

async function checkExistingIdempotentBooking(
  tenantId: Types.ObjectId,
  createdByUserId: Types.ObjectId,
  idempotencyKey: string,
  requestHash: string,
  session?: ClientSession,
): Promise<ExecuteHoldTransactionResult | null> {
  const query = BookingModel.findOne({ tenantId, createdByUserId, idempotencyKey });
  if (session) {
    query.session(session);
  }
  const existing = await query;
  if (!existing) {
    return null;
  }

  if (existing.idempotencyRequestHash !== requestHash) {
    throw new ConflictError(
      'IDEMPOTENCY_KEY_CONFLICT',
      'Idempotency-Key was already used with different booking parameters',
    );
  }

  return { booking: existing, isIdempotentReplay: true };
}

export async function executeHoldTransaction(
  params: ExecuteHoldTransactionParams,
  beforeCommitHook?: BeforeCommitHook,
): Promise<ExecuteHoldTransactionResult> {
  const {
    tenantId,
    providerId,
    serviceId,
    customerId,
    createdByUserId,
    actorRole,
    serviceStartUtc,
    idempotencyKey,
    notes,
    correlationId,
  } = params;

  const requestHash = computeIdempotencyRequestHash({
    providerId,
    serviceId,
    serviceStartUtc,
    customerId,
  });

  // Fast-path pre-transaction idempotency check
  const preTxReplay = await checkExistingIdempotentBooking(
    tenantId,
    createdByUserId,
    idempotencyKey,
    requestHash,
  );
  if (preTxReplay) {
    return preTxReplay;
  }

  let hasRetriedStaleReclamation = false;

  while (true) {
    const now = params.now ?? new Date();
    let occupiedSlotsForReclamation: Date[] = [];

    try {
      const txResult = await runInTransaction(async (session) => {
        const inTxReplay = await checkExistingIdempotentBooking(
          tenantId,
          createdByUserId,
          idempotencyKey,
          requestHash,
          session,
        );
        if (inTxReplay) {
          return inTxReplay;
        }

        const tenant = await TenantModel.findById(tenantId).session(session).lean();
        const service = await ServiceModel.findOne({ _id: serviceId, tenantId })
          .session(session)
          .lean();
        const provider = await ProviderProfileModel.findOne({ _id: providerId, tenantId })
          .session(session)
          .lean();
        const customer = await UserModel.findById(customerId).session(session).lean();

        if (!tenant || tenant.status !== 'ACTIVE') {
          throw new NotFoundError('TENANT_NOT_FOUND', 'Active tenant workspace not found');
        }
        if (!service) {
          throw new NotFoundError('RESOURCE_NOT_FOUND', 'Service not found in this tenant');
        }
        if (!service.isActive) {
          throw new ConflictError('SLOT_NOT_AVAILABLE', 'Selected service is not active');
        }
        if (!provider) {
          throw new NotFoundError('RESOURCE_NOT_FOUND', 'Provider not found in this tenant');
        }
        if (!provider.isActive || !provider.serviceIds.some((id) => id.equals(serviceId))) {
          throw new ConflictError(
            'SLOT_NOT_AVAILABLE',
            'Provider is inactive or does not offer the selected service',
          );
        }
        if (!customer || customer.status !== 'ACTIVE') {
          throw new NotFoundError('RESOURCE_NOT_FOUND', 'Active customer user not found');
        }

        if (!createdByUserId.equals(customerId)) {
          const customerMembership = await TenantMembershipModel.findOne({
            tenantId,
            userId: customerId,
            status: 'ACTIVE',
          })
            .session(session)
            .lean();
          if (!customerMembership) {
            throw new ValidationError(
              'Target walk-in customer does not have an active membership in this tenant',
              [{ field: 'customerId', issue: 'Customer must belong to this tenant' }],
            );
          }
        }

        const discretized = discretizeOccupiedSlots({
          serviceStartUtc,
          durationMinutes: service.durationMinutes,
          beforeBufferMinutes: service.beforeBufferMinutes,
          afterBufferMinutes: service.afterBufferMinutes,
        });
        occupiedSlotsForReclamation = discretized.occupiedSlotsUtc;

        const effectiveMinNoticeMinutes =
          service.minNoticeMinutes ?? tenant.bookingSettings.minNoticeMinutes;
        const effectiveMaxAdvanceDays =
          service.maxAdvanceBookingDays ?? tenant.bookingSettings.maxAdvanceBookingDays;

        await assertWindowBookableInTx({
          tenantId,
          providerId,
          serviceId,
          serviceStartUtc,
          effectiveStartUtc: discretized.effectiveStartUtc,
          effectiveEndUtc: discretized.effectiveEndUtc,
          providerTimezone: provider.timezone,
          minNoticeMinutes: effectiveMinNoticeMinutes,
          maxAdvanceBookingDays: effectiveMaxAdvanceDays,
          now,
          session,
        });

        const holdExpiresAt = new Date(
          now.getTime() + tenant.bookingSettings.defaultHoldMinutes * 60_000,
        );
        const bookingCode = generateBookingCode(now);

        const createdBookings = await BookingModel.create(
          [
            {
              tenantId,
              bookingCode,
              providerId,
              serviceId,
              customerId,
              createdByUserId,
              idempotencyKey,
              idempotencyRequestHash: requestHash,
              status: 'PENDING_PAYMENT',
              serviceStartUtc,
              serviceEndUtc: discretized.serviceEndUtc,
              effectiveStartUtc: discretized.effectiveStartUtc,
              effectiveEndUtc: discretized.effectiveEndUtc,
              occupiedSlotsUtc: discretized.occupiedSlotsUtc,
              providerTimezone: provider.timezone,
              tenantTimezone: tenant.timezone,
              serviceSnapshot: {
                name: service.name,
                durationMinutes: service.durationMinutes,
                beforeBufferMinutes: service.beforeBufferMinutes,
                afterBufferMinutes: service.afterBufferMinutes,
                priceMinor: service.priceMinor,
                currency: service.currency,
              },
              providerSnapshot: {
                displayName: provider.displayName,
                userId: provider.userId,
              },
              customerSnapshot: {
                fullName: customer.fullName,
                email: customer.email,
              },
              pricing: {
                subtotalMinor: service.priceMinor,
                taxMinor: 0,
                totalMinor: service.priceMinor,
                refundedMinor: 0,
                currency: service.currency,
              },
              hold: {
                expiresAt: holdExpiresAt,
              },
              reconciliation: {
                status: 'NONE',
              },
              ...(notes ? { notes } : {}),
            },
          ],
          { session },
        );

        const booking = createdBookings[0]!;

        // Sorted ascending by slotStartUtc (guaranteed by discretizeOccupiedSlots) to prevent lock-order deadlocks
        const claimDocs = discretized.segments.map((seg) => ({
          tenantId,
          providerId,
          bookingId: booking._id,
          slotStartUtc: seg.slotStartUtc,
          segmentType: seg.segmentType,
          status: 'HELD' as const,
          isActive: true,
          expiresAt: holdExpiresAt,
        }));

        await SlotClaimModel.insertMany(claimDocs, { session, ordered: true });

        const appointmentLocal = formatLocalDisplay(
          serviceStartUtc,
          tenant.timezone,
        ).localStartDisplay;
        const holdExpiresLocal = formatLocalDisplay(
          holdExpiresAt,
          tenant.timezone,
        ).localStartDisplay;

        await enqueueEmail(
          {
            tenantId,
            bookingId: booking._id,
            userId: customerId,
            idempotencyKey: `booking:${booking._id.toString()}:hold_created`,
            toEmail: customer.email,
            templateKey: 'BOOKING_HOLD_CREATED',
            templatePayload: {
              customerName: customer.fullName,
              tenantName: tenant.name,
              bookingCode: booking.bookingCode,
              serviceName: service.name,
              providerName: provider.displayName,
              appointmentLocal,
              holdExpiresLocal,
              amountFormatted: formatMinorAmount(service.priceMinor, service.currency),
            },
          },
          session,
        );

        await recordAudit(
          {
            tenantId,
            actorUserId: createdByUserId,
            actorRole,
            action: 'BOOKING_HOLD_CREATED',
            resourceType: 'Booking',
            resourceId: booking._id.toString(),
            correlationId,
            metadata: {
              bookingCode: booking.bookingCode,
              providerId: providerId.toString(),
              serviceId: serviceId.toString(),
              serviceStartUtc: serviceStartUtc.toISOString(),
              holdExpiresAt: holdExpiresAt.toISOString(),
            },
          },
          session,
        );

        if (beforeCommitHook) {
          await beforeCommitHook(booking, session);
        }

        return { booking, isIdempotentReplay: false };
      });

      if (!txResult.isIdempotentReplay) {
        postCommitBus.publish('slot:held', {
          tenantId: txResult.booking.tenantId.toString(),
          providerId: txResult.booking.providerId.toString(),
          slotStartUtc: txResult.booking.occupiedSlotsUtc.map((d) => d.toISOString()),
          expiresAt: txResult.booking.hold.expiresAt.toISOString(),
        });

        postCommitBus.publish('booking:created', {
          tenantId: txResult.booking.tenantId.toString(),
          bookingId: txResult.booking._id.toString(),
          providerId: txResult.booking.providerId.toString(),
          customerId: txResult.booking.customerId.toString(),
          status: txResult.booking.status,
          serviceStartUtc: txResult.booking.serviceStartUtc.toISOString(),
          holdExpiresAt: txResult.booking.hold.expiresAt.toISOString(),
        });
      }

      return txResult;
    } catch (err) {
      if (!isDuplicateKeyError(err)) {
        throw err;
      }

      // Check whether the E11000 was caused by a concurrent identical-key idempotency race
      const postAbortReplay = await checkExistingIdempotentBooking(
        tenantId,
        createdByUserId,
        idempotencyKey,
        requestHash,
      );
      if (postAbortReplay) {
        return postAbortReplay;
      }

      // Otherwise E11000 occurred on slot_claims partial unique index
      const conflictingClaims = await SlotClaimModel.find({
        tenantId,
        providerId,
        isActive: true,
        slotStartUtc: trusted({ $in: occupiedSlotsForReclamation }),
      })
        .select('bookingId status expiresAt')
        .lean();

      const hasActiveOrConfirmedConflict = conflictingClaims.some(
        (claim) =>
          claim.status === 'CONFIRMED' ||
          !claim.expiresAt ||
          claim.expiresAt.getTime() > now.getTime(),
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

      // All conflicting active claims belong to expired holds (expiresAt <= now): reclaim inline once
      const distinctStaleBookingIds = [
        ...new Set(conflictingClaims.map((claim) => claim.bookingId.toString())),
      ];
      for (const staleBookingId of distinctStaleBookingIds) {
        await expireSingleHold(staleBookingId, 'HOLD_EXPIRED', now);
      }

      hasRetriedStaleReclamation = true;
    }
  }
}
