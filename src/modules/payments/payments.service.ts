import { type ClientSession, Types } from 'mongoose';
import { isDuplicateKeyError, runInTransaction, trusted } from '../../core/db';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  PaymentGatewayUnavailableError,
  ServiceUnavailableError,
  ValidationError,
} from '../../core/errors';
import { logger } from '../../core/logger';
import { postCommitBus } from '../../core/post-commit-bus';
import { recordAudit } from '../audit/audit.service';
import {
  type ExecuteHoldTransactionParams,
  executeHoldTransaction,
} from '../booking/booking-hold.engine';
import { confirmBookingInTx } from '../booking/booking.lifecycle';
import { type BookingDocument, BookingModel } from '../booking/booking.model';
import { SlotClaimModel } from '../booking/slot-claim.model';
import { enqueueEmail } from '../notifications/notifications.service';
import { TenantModel, type PaymentGatewayName } from '../tenants/tenant.model';
import { getPaymentGateway } from './gateway/gateway.registry';
import type {
  CreatePaymentSessionResult,
  VerifiedWebhookPayload,
} from './gateway/payment-gateway.interface';
import { type PaymentDocument, PaymentModel } from './payment.model';
import { type WebhookEventDocument, WebhookEventModel } from './webhook-event.model';

const WEBHOOK_IN_FLIGHT_STALE_MS = 60_000;
const MAX_AUTO_REFUND_RETRIES = 5;

function formatMinorAmount(amountMinor: number, currency: string): string {
  return `${currency} ${(amountMinor / 100).toFixed(2)}`;
}

async function getTenantName(tenantId: Types.ObjectId, session?: ClientSession): Promise<string> {
  const query = TenantModel.findById(tenantId).select('name').lean();
  if (session) {
    query.session(session);
  }
  const tenant = await query;
  return tenant?.name ?? 'Workspace';
}

async function getTenantAdminEmail(
  tenantId: Types.ObjectId,
  fallbackEmail: string,
  session?: ClientSession,
): Promise<string> {
  const query = TenantModel.findById(tenantId).select('branding.supportEmail').lean();
  if (session) {
    query.session(session);
  }
  const tenant = await query;
  return tenant?.branding?.supportEmail ?? fallbackEmail;
}

async function applyGatewaySessionToPayment(
  paymentId: Types.ObjectId,
  sessionResult: CreatePaymentSessionResult,
): Promise<PaymentDocument> {
  const idUpdate: Record<string, string> = {};
  if (sessionResult.gatewayOrderId) {
    idUpdate.gatewayOrderId = sessionResult.gatewayOrderId;
  }
  if (sessionResult.gatewayPaymentIntentId) {
    idUpdate.gatewayPaymentIntentId = sessionResult.gatewayPaymentIntentId;
  }

  if (Object.keys(idUpdate).length > 0) {
    await PaymentModel.updateOne({ _id: paymentId }, trusted({ $set: idUpdate }));
  }

  // Strictly guarded transition: never overwrite AUTHORIZED or CAPTURED backwards if a fast webhook arrived first
  const transitioned = await PaymentModel.findOneAndUpdate(
    { _id: paymentId, status: 'CREATED' },
    trusted({ $set: { status: 'PENDING' } }),
    { new: true },
  );

  if (transitioned) {
    return transitioned;
  }

  const current = await PaymentModel.findById(paymentId);
  if (!current) {
    throw new NotFoundError('RESOURCE_NOT_FOUND', 'Payment not found');
  }
  return current;
}

export interface BookingWithPaymentSessionParams extends ExecuteHoldTransactionParams {
  gateway?: PaymentGatewayName;
}

export interface BookingWithPaymentSessionResult {
  booking: BookingDocument;
  payment: PaymentDocument;
  paymentSession: CreatePaymentSessionResult | null;
  isIdempotentReplay: boolean;
}

export async function createBookingWithPaymentSession(
  params: BookingWithPaymentSessionParams,
): Promise<BookingWithPaymentSessionResult> {
  const tenant = await TenantModel.findById(params.tenantId).select('paymentConfig').lean();
  if (!tenant) {
    throw new NotFoundError('TENANT_NOT_FOUND', 'Active tenant workspace not found');
  }

  const chosenGateway = params.gateway ?? tenant.paymentConfig.defaultGateway;
  if (!tenant.paymentConfig.enabledGateways.includes(chosenGateway)) {
    throw new ValidationError(`Gateway ${chosenGateway} is not enabled for this tenant`, [
      { field: 'gateway', issue: 'Unsupported or disabled payment gateway for this tenant' },
    ]);
  }

  let createdPayment: PaymentDocument | null = null;

  const holdResult = await executeHoldTransaction(params, async (booking, session) => {
    const attemptNumber = 1;
    const docs = await PaymentModel.create(
      [
        {
          tenantId: booking.tenantId,
          bookingId: booking._id,
          providerId: booking.providerId,
          customerId: booking.customerId,
          gateway: chosenGateway,
          attemptNumber,
          idempotencyKey: `pay_${booking._id.toString()}_att_${attemptNumber}`,
          amountMinor: booking.pricing.totalMinor,
          refundedAmountMinor: 0,
          currency: booking.pricing.currency,
          status: 'CREATED',
          reconciliationStatus: 'NONE',
          refundRetryCount: 0,
        },
      ],
      { session },
    );
    createdPayment = docs[0] ?? null;
  });

  if (holdResult.isIdempotentReplay || !createdPayment) {
    const existingPayment = await PaymentModel.findOne({
      bookingId: holdResult.booking._id,
      tenantId: holdResult.booking.tenantId,
    }).sort({ attemptNumber: -1 });

    if (!existingPayment) {
      throw new NotFoundError('RESOURCE_NOT_FOUND', 'Payment record for booking not found');
    }

    let paymentSession: CreatePaymentSessionResult | null = null;
    if (existingPayment.status === 'CREATED') {
      const gw = getPaymentGateway(existingPayment.gateway);
      try {
        paymentSession = await gw.createOrderOrIntent({
          tenantId: holdResult.booking.tenantId.toString(),
          providerId: holdResult.booking.providerId.toString(),
          bookingId: holdResult.booking._id.toString(),
          paymentId: existingPayment._id.toString(),
          amountMinor: existingPayment.amountMinor,
          currency: existingPayment.currency,
          idempotencyKey: existingPayment.idempotencyKey,
          customerEmail: holdResult.booking.customerSnapshot.email,
          description: `${holdResult.booking.serviceSnapshot.name} (${holdResult.booking.bookingCode})`,
        });
      } catch (err) {
        throw new PaymentGatewayUnavailableError(
          'Payment gateway temporarily unavailable',
          {
            bookingId: holdResult.booking._id.toString(),
            paymentId: existingPayment._id.toString(),
            retryEndpoint: `/api/v1/bookings/${holdResult.booking._id.toString()}/payment-session`,
          },
          err,
        );
      }
      const updated = await applyGatewaySessionToPayment(existingPayment._id, paymentSession);
      return {
        booking: holdResult.booking,
        payment: updated,
        paymentSession,
        isIdempotentReplay: true,
      };
    }

    if (existingPayment.status === 'PENDING') {
      const gw = getPaymentGateway(existingPayment.gateway);
      if (gw.retrievePaymentSession) {
        paymentSession = await gw.retrievePaymentSession({
          gatewayOrderId: existingPayment.gatewayOrderId,
          gatewayPaymentIntentId: existingPayment.gatewayPaymentIntentId,
          amountMinor: existingPayment.amountMinor,
          currency: existingPayment.currency,
        });
      }
    }

    return {
      booking: holdResult.booking,
      payment: existingPayment,
      paymentSession,
      isIdempotentReplay: holdResult.isIdempotentReplay,
    };
  }

  const paymentDoc: PaymentDocument = createdPayment;
  const gw = getPaymentGateway(paymentDoc.gateway);

  let sessionResult: CreatePaymentSessionResult;
  try {
    sessionResult = await gw.createOrderOrIntent({
      tenantId: holdResult.booking.tenantId.toString(),
      providerId: holdResult.booking.providerId.toString(),
      bookingId: holdResult.booking._id.toString(),
      paymentId: paymentDoc._id.toString(),
      amountMinor: paymentDoc.amountMinor,
      currency: paymentDoc.currency,
      idempotencyKey: paymentDoc.idempotencyKey,
      customerEmail: holdResult.booking.customerSnapshot.email,
      description: `${holdResult.booking.serviceSnapshot.name} (${holdResult.booking.bookingCode})`,
    });
  } catch (err) {
    throw new PaymentGatewayUnavailableError(
      'Payment gateway temporarily unavailable',
      {
        bookingId: holdResult.booking._id.toString(),
        paymentId: paymentDoc._id.toString(),
        retryEndpoint: `/api/v1/bookings/${holdResult.booking._id.toString()}/payment-session`,
      },
      err,
    );
  }

  const updatedPayment = await applyGatewaySessionToPayment(paymentDoc._id, sessionResult);

  return {
    booking: holdResult.booking,
    payment: updatedPayment,
    paymentSession: sessionResult,
    isIdempotentReplay: false,
  };
}

export interface CreateOrResumePaymentSessionParams {
  tenantId: Types.ObjectId;
  bookingId: Types.ObjectId;
  actorUserId: Types.ObjectId;
  actorRole: 'CUSTOMER' | 'TENANT_ADMIN';
  requestedGateway?: PaymentGatewayName;
  enabledGateways: PaymentGatewayName[];
  defaultGateway: PaymentGatewayName;
  now?: Date;
}

export interface CreateOrResumePaymentSessionResult {
  booking: BookingDocument;
  payment: PaymentDocument;
  paymentSession: CreatePaymentSessionResult;
}

export async function createOrResumePaymentSession(
  params: CreateOrResumePaymentSessionParams,
): Promise<CreateOrResumePaymentSessionResult> {
  const now = params.now ?? new Date();

  const booking = await BookingModel.findOne({
    _id: params.bookingId,
    tenantId: params.tenantId,
  });

  if (!booking) {
    throw new NotFoundError('RESOURCE_NOT_FOUND', 'Booking not found');
  }

  if (params.actorRole === 'CUSTOMER' && !booking.customerId.equals(params.actorUserId)) {
    throw new ForbiddenError(
      'FORBIDDEN',
      'You do not have permission to initiate payment for this booking',
    );
  }

  if (booking.status !== 'PENDING_PAYMENT' || booking.hold.expiresAt.getTime() <= now.getTime()) {
    throw new ConflictError(
      'HOLD_EXPIRED',
      'Booking hold has expired or booking is no longer awaiting payment',
    );
  }

  const attempts = await PaymentModel.find({
    bookingId: booking._id,
    tenantId: params.tenantId,
  }).sort({ attemptNumber: -1 });

  const hasSettledOrActive = attempts.some((p) =>
    ['AUTHORIZED', 'CAPTURED', 'REFUND_PENDING', 'REFUNDED'].includes(p.status),
  );
  if (hasSettledOrActive) {
    throw new ConflictError(
      'INVALID_STATE_TRANSITION',
      'Booking already has an authorized, captured, or refunded payment',
    );
  }

  const latest = attempts[0];
  const targetGateway = params.requestedGateway ?? latest?.gateway ?? params.defaultGateway;
  if (!params.enabledGateways.includes(targetGateway)) {
    throw new ValidationError(`Gateway ${targetGateway} is not enabled for this tenant`, [
      { field: 'gateway', issue: 'Unsupported or disabled payment gateway for this tenant' },
    ]);
  }

  // Case 1: Latest payment is CREATED on same gateway -> retry createOrderOrIntent
  if (latest && latest.status === 'CREATED' && latest.gateway === targetGateway) {
    const gw = getPaymentGateway(targetGateway);
    const sessionResult = await gw.createOrderOrIntent({
      tenantId: booking.tenantId.toString(),
      providerId: booking.providerId.toString(),
      bookingId: booking._id.toString(),
      paymentId: latest._id.toString(),
      amountMinor: latest.amountMinor,
      currency: latest.currency,
      idempotencyKey: latest.idempotencyKey,
      customerEmail: booking.customerSnapshot.email,
      description: `${booking.serviceSnapshot.name} (${booking.bookingCode})`,
    });
    const updated = await applyGatewaySessionToPayment(latest._id, sessionResult);
    return { booking, payment: updated, paymentSession: sessionResult };
  }

  // Case 2: Latest payment is PENDING on same gateway -> retrieve/resume existing session
  if (latest && latest.status === 'PENDING' && latest.gateway === targetGateway) {
    const gw = getPaymentGateway(targetGateway);
    if (gw.retrievePaymentSession) {
      const sessionResult = await gw.retrievePaymentSession({
        gatewayOrderId: latest.gatewayOrderId,
        gatewayPaymentIntentId: latest.gatewayPaymentIntentId,
        amountMinor: latest.amountMinor,
        currency: latest.currency,
      });
      return { booking, payment: latest, paymentSession: sessionResult };
    }
  }

  // Case 3: No prior attempt, latest is FAILED, or switching gateways -> supersede open attempts & create N+1
  const newPayment = await runInTransaction(async (session) => {
    const freshBooking = await BookingModel.findOne({
      _id: booking._id,
      tenantId: params.tenantId,
    }).session(session);
    if (
      !freshBooking ||
      freshBooking.status !== 'PENDING_PAYMENT' ||
      freshBooking.hold.expiresAt.getTime() <= now.getTime()
    ) {
      throw new ConflictError(
        'HOLD_EXPIRED',
        'Booking hold expired before payment session creation',
      );
    }

    const existingAttempts = await PaymentModel.find({
      bookingId: booking._id,
      tenantId: params.tenantId,
    })
      .sort({ attemptNumber: -1 })
      .session(session);

    if (
      existingAttempts.some((p) =>
        ['AUTHORIZED', 'CAPTURED', 'REFUND_PENDING', 'REFUNDED'].includes(p.status),
      )
    ) {
      throw new ConflictError(
        'INVALID_STATE_TRANSITION',
        'Booking already has an authorized, captured, or refunded payment',
      );
    }

    await PaymentModel.updateMany(
      {
        bookingId: booking._id,
        tenantId: params.tenantId,
        status: trusted({ $in: ['CREATED', 'PENDING'] }),
      },
      trusted({
        $set: {
          status: 'FAILED',
          failureCode: 'SUPERSEDED_BY_NEW_ATTEMPT',
          failureReason: 'Superseded by a new payment attempt',
        },
      }),
      { session },
    );

    const nextAttempt = (existingAttempts[0]?.attemptNumber ?? 0) + 1;
    const docs = await PaymentModel.create(
      [
        {
          tenantId: booking.tenantId,
          bookingId: booking._id,
          providerId: booking.providerId,
          customerId: booking.customerId,
          gateway: targetGateway,
          attemptNumber: nextAttempt,
          idempotencyKey: `pay_${booking._id.toString()}_att_${nextAttempt}`,
          amountMinor: booking.pricing.totalMinor,
          refundedAmountMinor: 0,
          currency: booking.pricing.currency,
          status: 'CREATED',
          reconciliationStatus: 'NONE',
          refundRetryCount: 0,
        },
      ],
      { session },
    );

    return docs[0]!;
  });

  const gw = getPaymentGateway(targetGateway);
  let sessionResult: CreatePaymentSessionResult;
  try {
    sessionResult = await gw.createOrderOrIntent({
      tenantId: booking.tenantId.toString(),
      providerId: booking.providerId.toString(),
      bookingId: booking._id.toString(),
      paymentId: newPayment._id.toString(),
      amountMinor: newPayment.amountMinor,
      currency: newPayment.currency,
      idempotencyKey: newPayment.idempotencyKey,
      customerEmail: booking.customerSnapshot.email,
      description: `${booking.serviceSnapshot.name} (${booking.bookingCode})`,
    });
  } catch (err) {
    throw new PaymentGatewayUnavailableError(
      'Payment gateway temporarily unavailable',
      {
        bookingId: booking._id.toString(),
        paymentId: newPayment._id.toString(),
        retryEndpoint: `/api/v1/bookings/${booking._id.toString()}/payment-session`,
      },
      err,
    );
  }

  const updated = await applyGatewaySessionToPayment(newPayment._id, sessionResult);
  return { booking, payment: updated, paymentSession: sessionResult };
}

async function resolvePaymentForWebhook(
  verified: VerifiedWebhookPayload,
  session: ClientSession,
): Promise<PaymentDocument | null> {
  const { lookup, gateway } = verified;

  if (lookup.paymentId && Types.ObjectId.isValid(lookup.paymentId)) {
    const byId = await PaymentModel.findOne({
      _id: new Types.ObjectId(lookup.paymentId),
      gateway,
    }).session(session);
    if (byId) return byId;
  }

  if (lookup.gatewayPaymentIntentId) {
    const byPi = await PaymentModel.findOne({
      gateway,
      gatewayPaymentIntentId: lookup.gatewayPaymentIntentId,
    }).session(session);
    if (byPi) return byPi;
  }

  if (lookup.gatewayOrderId) {
    const byOrder = await PaymentModel.findOne({
      gateway,
      gatewayOrderId: lookup.gatewayOrderId,
    }).session(session);
    if (byOrder) return byOrder;
  }

  if (lookup.gatewayPaymentId) {
    const byPaymentId = await PaymentModel.findOne({
      gateway,
      gatewayPaymentId: lookup.gatewayPaymentId,
    }).session(session);
    if (byPaymentId) return byPaymentId;
  }

  if (lookup.gatewayRefundId) {
    const byRefundId = await PaymentModel.findOne({
      gateway,
      gatewayRefundId: lookup.gatewayRefundId,
    }).session(session);
    if (byRefundId) return byRefundId;
  }

  return null;
}

export interface ProcessWebhookResult {
  received: true;
  deduplicated: boolean;
  eventId: string;
}

export async function processWebhook(
  gatewayName: PaymentGatewayName,
  rawBody: Buffer,
  headers: Record<string, string | string[] | undefined>,
  correlationId?: string,
  now: Date = new Date(),
): Promise<ProcessWebhookResult> {
  // 1. Verify raw signature FIRST before touching DB
  const gateway = getPaymentGateway(gatewayName);
  const verified = gateway.verifyWebhook(rawBody, headers);

  // 2. Idempotent WebhookEvent ledger insert & concurrency handling
  let webhookEventDoc: WebhookEventDocument | null = null;
  try {
    const created = await WebhookEventModel.create([
      {
        gateway: verified.gateway,
        eventId: verified.eventId,
        eventType: verified.eventType,
        signatureVerified: true,
        payloadHash: verified.payloadHash,
        processingStatus: 'RECEIVED',
        sanitizedSummary: verified.sanitizedSummary,
        attempts: 1,
        receivedAt: now,
      },
    ]);
    webhookEventDoc = created[0] ?? null;
  } catch (err) {
    if (!isDuplicateKeyError(err)) {
      throw err;
    }

    const existing = await WebhookEventModel.findOne({
      gateway: verified.gateway,
      eventId: verified.eventId,
    });

    if (!existing) {
      throw new ServiceUnavailableError('WEBHOOK_IN_FLIGHT', 'Webhook event state unavailable');
    }

    if (
      existing.processingStatus === 'PROCESSED' ||
      existing.processingStatus === 'IGNORED_DUPLICATE_OR_STALE'
    ) {
      if (existing.payloadHash !== verified.payloadHash) {
        logger.warn(
          { gateway: verified.gateway, eventId: verified.eventId },
          'Duplicate webhook delivery had mismatched payloadHash',
        );
      }
      return { received: true, deduplicated: true, eventId: verified.eventId };
    }

    if (existing.processingStatus === 'RECEIVED') {
      const staleCutoff = new Date(now.getTime() - WEBHOOK_IN_FLIGHT_STALE_MS);
      if (existing.receivedAt.getTime() > staleCutoff.getTime()) {
        throw new ServiceUnavailableError(
          'WEBHOOK_IN_FLIGHT',
          'Webhook event is currently being processed by another handler',
        );
      }

      const reclaimed = await WebhookEventModel.findOneAndUpdate(
        {
          gateway: verified.gateway,
          eventId: verified.eventId,
          processingStatus: 'RECEIVED',
          receivedAt: trusted({ $lte: staleCutoff }),
        },
        trusted({
          $set: { receivedAt: now },
          $inc: { attempts: 1 },
        }),
        { new: true },
      );

      if (!reclaimed) {
        throw new ServiceUnavailableError(
          'WEBHOOK_IN_FLIGHT',
          'Webhook event reclaimed concurrently by another handler',
        );
      }
      webhookEventDoc = reclaimed;
    } else if (existing.processingStatus === 'FAILED') {
      const retried = await WebhookEventModel.findOneAndUpdate(
        {
          gateway: verified.gateway,
          eventId: verified.eventId,
          processingStatus: 'FAILED',
        },
        trusted({
          $set: { processingStatus: 'RECEIVED', receivedAt: now },
          $unset: { errorMessage: '' },
          $inc: { attempts: 1 },
        }),
        { new: true },
      );

      if (!retried) {
        throw new ServiceUnavailableError(
          'WEBHOOK_IN_FLIGHT',
          'Failed webhook event is already being retried',
        );
      }
      webhookEventDoc = retried;
    }
  }

  if (!webhookEventDoc) {
    throw new ServiceUnavailableError('WEBHOOK_IN_FLIGHT', 'Unable to acquire webhook ledger row');
  }

  const eventDocId = webhookEventDoc._id;
  let autoRefundPaymentId: Types.ObjectId | null = null;
  const postCommitEvents: Array<() => void> = [];

  try {
    await runInTransaction(async (session) => {
      if (verified.normalizedKind === 'UNHANDLED') {
        await WebhookEventModel.updateOne(
          { _id: eventDocId },
          trusted({
            $set: {
              processingStatus: 'IGNORED_DUPLICATE_OR_STALE',
              processedAt: now,
            },
          }),
          { session },
        );
        return;
      }

      const payment = await resolvePaymentForWebhook(verified, session);
      if (!payment) {
        throw new NotFoundError(
          'RESOURCE_NOT_FOUND',
          `Target payment not found for ${verified.gateway} event ${verified.eventId}`,
        );
      }

      const booking = await BookingModel.findOne({
        _id: payment.bookingId,
        tenantId: payment.tenantId,
      }).session(session);

      if (!booking) {
        throw new NotFoundError(
          'RESOURCE_NOT_FOUND',
          `Target booking not found for payment ${payment._id.toString()}`,
        );
      }

      await WebhookEventModel.updateOne(
        { _id: eventDocId },
        trusted({
          $set: {
            tenantId: payment.tenantId,
            bookingId: booking._id,
            paymentId: payment._id,
          },
        }),
        { session },
      );

      if (verified.normalizedKind === 'PAYMENT_AUTHORIZED') {
        if (payment.status === 'CREATED' || payment.status === 'PENDING') {
          await PaymentModel.updateOne(
            { _id: payment._id },
            trusted({
              $set: {
                status: 'AUTHORIZED',
                authorizedAt: now,
                ...(verified.lookup.gatewayPaymentId
                  ? { gatewayPaymentId: verified.lookup.gatewayPaymentId }
                  : {}),
              },
            }),
            { session },
          );
          await WebhookEventModel.updateOne(
            { _id: eventDocId },
            trusted({ $set: { processingStatus: 'PROCESSED', processedAt: now } }),
            { session },
          );
          postCommitEvents.push(() => {
            postCommitBus.publish('payment:updated', {
              tenantId: payment.tenantId.toString(),
              bookingId: booking._id.toString(),
              paymentId: payment._id.toString(),
              providerId: payment.providerId.toString(),
              customerId: payment.customerId.toString(),
              status: 'AUTHORIZED',
              amountMinor: payment.amountMinor,
              currency: payment.currency,
            });
          });
        } else {
          await WebhookEventModel.updateOne(
            { _id: eventDocId },
            trusted({ $set: { processingStatus: 'IGNORED_DUPLICATE_OR_STALE', processedAt: now } }),
            { session },
          );
        }
        return;
      }

      if (verified.normalizedKind === 'PAYMENT_CAPTURED') {
        if (
          payment.status === 'CAPTURED' ||
          payment.status === 'REFUND_PENDING' ||
          payment.status === 'REFUNDED'
        ) {
          await WebhookEventModel.updateOne(
            { _id: eventDocId },
            trusted({ $set: { processingStatus: 'IGNORED_DUPLICATE_OR_STALE', processedAt: now } }),
            { session },
          );
          return;
        }

        const newerAttempt = await PaymentModel.findOne({
          bookingId: booking._id,
          attemptNumber: trusted({ $gt: payment.attemptNumber }),
        })
          .select('_id')
          .session(session)
          .lean();

        const isSupersededAttempt =
          payment.failureCode === 'SUPERSEDED_BY_NEW_ATTEMPT' || Boolean(newerAttempt);

        // Case A: Booking is PENDING_PAYMENT and this attempt is not superseded
        if (booking.status === 'PENDING_PAYMENT' && !isSupersededAttempt) {
          const activeClaimsCount = await SlotClaimModel.countDocuments({
            bookingId: booking._id,
            isActive: true,
          }).session(session);

          if (activeClaimsCount > 0) {
            const confirmedBooking = await confirmBookingInTx(
              {
                tenantId: booking.tenantId,
                bookingId: booking._id,
                confirmedAt: now,
                actorRole: 'WEBHOOK',
                correlationId,
              },
              session,
            );

            if (confirmedBooking) {
              await PaymentModel.updateOne(
                { _id: payment._id },
                trusted({
                  $set: {
                    status: 'CAPTURED',
                    capturedAt: now,
                    ...(verified.lookup.gatewayPaymentId
                      ? { gatewayPaymentId: verified.lookup.gatewayPaymentId }
                      : {}),
                  },
                }),
                { session },
              );

              await recordAudit(
                {
                  tenantId: payment.tenantId,
                  actorUserId: null,
                  actorRole: 'WEBHOOK',
                  action: 'PAYMENT_CAPTURED',
                  resourceType: 'Payment',
                  resourceId: payment._id.toString(),
                  correlationId,
                  metadata: {
                    bookingId: booking._id.toString(),
                    gateway: payment.gateway,
                    amountMinor: payment.amountMinor,
                    currency: payment.currency,
                  },
                },
                session,
              );

              await WebhookEventModel.updateOne(
                { _id: eventDocId },
                trusted({ $set: { processingStatus: 'PROCESSED', processedAt: now } }),
                { session },
              );

              postCommitEvents.push(() => {
                postCommitBus.publish('booking:confirmed', {
                  tenantId: confirmedBooking.tenantId.toString(),
                  bookingId: confirmedBooking._id.toString(),
                  providerId: confirmedBooking.providerId.toString(),
                  customerId: confirmedBooking.customerId.toString(),
                  status: 'CONFIRMED',
                  serviceStartUtc: confirmedBooking.serviceStartUtc.toISOString(),
                  confirmedAt: now.toISOString(),
                });
                postCommitBus.publish('payment:updated', {
                  tenantId: payment.tenantId.toString(),
                  bookingId: booking._id.toString(),
                  paymentId: payment._id.toString(),
                  providerId: payment.providerId.toString(),
                  customerId: payment.customerId.toString(),
                  status: 'CAPTURED',
                  amountMinor: payment.amountMinor,
                  currency: payment.currency,
                });
              });
              return;
            }
          }
        }

        // Case B: Duplicate capture across distinct Payment attempts (Booking already CONFIRMED/REFUND_PENDING/REFUNDED)
        if (
          booking.status === 'CONFIRMED' ||
          booking.status === 'REFUND_PENDING' ||
          booking.status === 'REFUNDED'
        ) {
          await PaymentModel.updateOne(
            { _id: payment._id },
            trusted({
              $set: {
                status: 'CAPTURED',
                capturedAt: now,
                reconciliationStatus: 'LATE_CAPTURE_REFUND_PENDING',
                ...(verified.lookup.gatewayPaymentId
                  ? { gatewayPaymentId: verified.lookup.gatewayPaymentId }
                  : {}),
              },
            }),
            { session },
          );

          const tenantName = await getTenantName(booking.tenantId, session);
          const adminEmail = await getTenantAdminEmail(
            booking.tenantId,
            booking.customerSnapshot.email,
            session,
          );

          await recordAudit(
            {
              tenantId: payment.tenantId,
              actorUserId: null,
              actorRole: 'WEBHOOK',
              action: 'DUPLICATE_PAYMENT_CAPTURE_DETECTED',
              resourceType: 'Payment',
              resourceId: payment._id.toString(),
              correlationId,
              metadata: {
                bookingId: booking._id.toString(),
                attemptNumber: payment.attemptNumber,
              },
            },
            session,
          );

          await enqueueEmail(
            {
              tenantId: booking.tenantId,
              bookingId: booking._id,
              userId: null,
              idempotencyKey: `payment:${payment._id.toString()}:duplicate_capture_alert`,
              toEmail: adminEmail,
              templateKey: 'ADMIN_RECONCILIATION_ALERT',
              templatePayload: {
                tenantName,
                bookingCode: booking.bookingCode,
                bookingId: booking._id.toString(),
                paymentId: payment._id.toString(),
                reconciliationStatus: 'LATE_CAPTURE_REFUND_PENDING',
                summary: `Duplicate capture detected on payment attempt #${payment.attemptNumber}; auto-refund queued.`,
              },
            },
            session,
          );

          await WebhookEventModel.updateOne(
            { _id: eventDocId },
            trusted({ $set: { processingStatus: 'PROCESSED', processedAt: now } }),
            { session },
          );

          autoRefundPaymentId = payment._id;
          postCommitEvents.push(() => {
            postCommitBus.publish('reconciliation:alert', {
              tenantId: booking.tenantId.toString(),
              bookingId: booking._id.toString(),
              paymentId: payment._id.toString(),
              reconciliationStatus: 'LATE_CAPTURE_REFUND_PENDING',
              message: 'Duplicate capture detected across payment attempts',
              detectedAt: now.toISOString(),
            });
          });
          return;
        }

        // Case C: Late payment after hold expired / released (Booking is EXPIRED, PAYMENT_FAILED, CANCELLED)
        await BookingModel.updateOne(
          { _id: booking._id, tenantId: booking.tenantId },
          trusted({
            $set: {
              reconciliation: {
                status: 'LATE_PAYMENT_DETECTED',
                detectedAt: now,
                notes: 'Gateway captured after slot release',
              },
            },
          }),
          { session },
        );

        await PaymentModel.updateOne(
          { _id: payment._id },
          trusted({
            $set: {
              status: 'CAPTURED',
              capturedAt: now,
              reconciliationStatus: 'LATE_CAPTURE_REFUND_PENDING',
              ...(verified.lookup.gatewayPaymentId
                ? { gatewayPaymentId: verified.lookup.gatewayPaymentId }
                : {}),
            },
          }),
          { session },
        );

        const tenantName = await getTenantName(booking.tenantId, session);
        const adminEmail = await getTenantAdminEmail(
          booking.tenantId,
          booking.customerSnapshot.email,
          session,
        );

        await recordAudit(
          {
            tenantId: booking.tenantId,
            actorUserId: null,
            actorRole: 'WEBHOOK',
            action: 'LATE_PAYMENT_DETECTED',
            resourceType: 'Booking',
            resourceId: booking._id.toString(),
            correlationId,
            metadata: {
              paymentId: payment._id.toString(),
              bookingStatus: booking.status,
            },
          },
          session,
        );

        await enqueueEmail(
          {
            tenantId: booking.tenantId,
            bookingId: booking._id,
            userId: null,
            idempotencyKey: `booking:${booking._id.toString()}:late_payment_alert`,
            toEmail: adminEmail,
            templateKey: 'ADMIN_RECONCILIATION_ALERT',
            templatePayload: {
              tenantName,
              bookingCode: booking.bookingCode,
              bookingId: booking._id.toString(),
              paymentId: payment._id.toString(),
              reconciliationStatus: 'LATE_PAYMENT_DETECTED',
              summary:
                'Late payment captured after booking hold expired or was released; auto-refund initiated.',
            },
          },
          session,
        );

        await WebhookEventModel.updateOne(
          { _id: eventDocId },
          trusted({ $set: { processingStatus: 'PROCESSED', processedAt: now } }),
          { session },
        );

        autoRefundPaymentId = payment._id;
        postCommitEvents.push(() => {
          postCommitBus.publish('reconciliation:alert', {
            tenantId: booking.tenantId.toString(),
            bookingId: booking._id.toString(),
            paymentId: payment._id.toString(),
            reconciliationStatus: 'LATE_PAYMENT_DETECTED',
            message: 'Late payment captured after hold expiration',
            detectedAt: now.toISOString(),
          });
        });
        return;
      }

      if (verified.normalizedKind === 'PAYMENT_FAILED') {
        const newerAttempt = await PaymentModel.findOne({
          bookingId: booking._id,
          attemptNumber: trusted({ $gt: payment.attemptNumber }),
        })
          .select('_id')
          .session(session)
          .lean();

        const isSuperseded =
          payment.failureCode === 'SUPERSEDED_BY_NEW_ATTEMPT' || Boolean(newerAttempt);
        const isStaleAfterCapture =
          ['CAPTURED', 'REFUND_PENDING', 'REFUNDED'].includes(payment.status) ||
          booking.status === 'CONFIRMED';

        if (isSuperseded || isStaleAfterCapture) {
          await WebhookEventModel.updateOne(
            { _id: eventDocId },
            trusted({ $set: { processingStatus: 'IGNORED_DUPLICATE_OR_STALE', processedAt: now } }),
            { session },
          );
          return;
        }

        await PaymentModel.updateOne(
          { _id: payment._id },
          trusted({
            $set: {
              status: 'FAILED',
              failureCode: verified.failureCode ?? 'PAYMENT_FAILED',
              failureReason: verified.failureReason ?? 'Payment failed at gateway',
              ...(verified.lookup.gatewayPaymentId
                ? { gatewayPaymentId: verified.lookup.gatewayPaymentId }
                : {}),
            },
          }),
          { session },
        );

        const isHoldExpired = booking.hold.expiresAt.getTime() <= now.getTime();
        const isIntentCanceled = verified.eventType === 'payment_intent.canceled';

        if (booking.status === 'PENDING_PAYMENT' && (isIntentCanceled || isHoldExpired)) {
          await BookingModel.updateOne(
            { _id: booking._id, tenantId: booking.tenantId, status: 'PENDING_PAYMENT' },
            trusted({
              $set: {
                status: 'PAYMENT_FAILED',
                'hold.releasedAt': now,
              },
            }),
            { session },
          );

          await SlotClaimModel.updateMany(
            { bookingId: booking._id, isActive: true },
            trusted({
              $set: {
                status: 'RELEASED',
                isActive: false,
                releasedAt: now,
                releaseReason: 'PAYMENT_FAILED',
              },
            }),
            { session },
          );

          const tenantName = await getTenantName(booking.tenantId, session);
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
                failureReason: verified.failureReason ?? 'Payment failed',
              },
            },
            session,
          );

          await recordAudit(
            {
              tenantId: booking.tenantId,
              actorUserId: null,
              actorRole: 'WEBHOOK',
              action: 'BOOKING_PAYMENT_FAILED',
              resourceType: 'Booking',
              resourceId: booking._id.toString(),
              correlationId,
              metadata: {
                paymentId: payment._id.toString(),
                failureCode: verified.failureCode ?? 'PAYMENT_FAILED',
              },
            },
            session,
          );

          postCommitEvents.push(() => {
            postCommitBus.publish('slot:released', {
              tenantId: booking.tenantId.toString(),
              providerId: booking.providerId.toString(),
              slotStartUtc: booking.occupiedSlotsUtc.map((d) => d.toISOString()),
              reason: 'PAYMENT_FAILED',
            });
          });
        }

        await WebhookEventModel.updateOne(
          { _id: eventDocId },
          trusted({ $set: { processingStatus: 'PROCESSED', processedAt: now } }),
          { session },
        );

        postCommitEvents.push(() => {
          postCommitBus.publish('payment:updated', {
            tenantId: payment.tenantId.toString(),
            bookingId: booking._id.toString(),
            paymentId: payment._id.toString(),
            providerId: payment.providerId.toString(),
            customerId: payment.customerId.toString(),
            status: 'FAILED',
            amountMinor: payment.amountMinor,
            currency: payment.currency,
            failureCode: verified.failureCode ?? 'PAYMENT_FAILED',
            failureReason: verified.failureReason ?? 'Payment failed at gateway',
          });
        });
        return;
      }

      if (verified.normalizedKind === 'REFUND_PENDING') {
        if (payment.status === 'CAPTURED') {
          await PaymentModel.updateOne(
            { _id: payment._id },
            trusted({
              $set: {
                status: 'REFUND_PENDING',
                refundInitiatedAt: payment.refundInitiatedAt ?? now,
                ...(verified.lookup.gatewayRefundId
                  ? { gatewayRefundId: verified.lookup.gatewayRefundId }
                  : {}),
              },
            }),
            { session },
          );
        }
        await WebhookEventModel.updateOne(
          { _id: eventDocId },
          trusted({ $set: { processingStatus: 'PROCESSED', processedAt: now } }),
          { session },
        );
        return;
      }

      if (verified.normalizedKind === 'REFUND_SUCCEEDED') {
        if (payment.status === 'REFUNDED') {
          await WebhookEventModel.updateOne(
            { _id: eventDocId },
            trusted({ $set: { processingStatus: 'IGNORED_DUPLICATE_OR_STALE', processedAt: now } }),
            { session },
          );
          return;
        }

        const isLateRecon =
          payment.reconciliationStatus === 'LATE_CAPTURE_REFUND_PENDING' ||
          payment.reconciliationStatus === 'MANUAL_REVIEW_REQUIRED';

        await PaymentModel.updateOne(
          { _id: payment._id },
          trusted({
            $set: {
              status: 'REFUNDED',
              refundedAmountMinor: payment.amountMinor,
              refundedAt: now,
              ...(isLateRecon ? { reconciliationStatus: 'LATE_CAPTURE_REFUNDED' } : {}),
              ...(verified.lookup.gatewayRefundId
                ? { gatewayRefundId: verified.lookup.gatewayRefundId }
                : {}),
            },
          }),
          { session },
        );

        const tenantName = await getTenantName(booking.tenantId, session);

        if (booking.status === 'CONFIRMED' || booking.status === 'REFUND_PENDING') {
          await BookingModel.updateOne(
            { _id: booking._id, tenantId: booking.tenantId },
            trusted({
              $set: {
                status: 'REFUNDED',
                'pricing.refundedMinor': payment.amountMinor,
              },
            }),
            { session },
          );

          await SlotClaimModel.updateMany(
            { bookingId: booking._id, isActive: true },
            trusted({
              $set: {
                status: 'RELEASED',
                isActive: false,
                releasedAt: now,
                releaseReason: 'REFUNDED',
              },
            }),
            { session },
          );

          await enqueueEmail(
            {
              tenantId: booking.tenantId,
              bookingId: booking._id,
              userId: booking.customerId,
              idempotencyKey: `payment:${payment._id.toString()}:refund_processed`,
              toEmail: booking.customerSnapshot.email,
              templateKey: 'REFUND_PROCESSED',
              templatePayload: {
                customerName: booking.customerSnapshot.fullName,
                tenantName,
                bookingCode: booking.bookingCode,
                amountFormatted: formatMinorAmount(payment.amountMinor, payment.currency),
                reason: 'Full refund processed',
              },
            },
            session,
          );

          postCommitEvents.push(() => {
            postCommitBus.publish('slot:released', {
              tenantId: booking.tenantId.toString(),
              providerId: booking.providerId.toString(),
              slotStartUtc: booking.occupiedSlotsUtc.map((d) => d.toISOString()),
              reason: 'REFUNDED',
            });
          });
        } else if (booking.reconciliation.status !== 'NONE') {
          await BookingModel.updateOne(
            { _id: booking._id, tenantId: booking.tenantId },
            trusted({
              $set: {
                'reconciliation.status': 'RECONCILED_REFUNDED',
                'reconciliation.resolvedAt': now,
              },
            }),
            { session },
          );
        }

        await recordAudit(
          {
            tenantId: payment.tenantId,
            actorUserId: null,
            actorRole: 'WEBHOOK',
            action: 'PAYMENT_REFUNDED',
            resourceType: 'Payment',
            resourceId: payment._id.toString(),
            correlationId,
            metadata: {
              bookingId: booking._id.toString(),
              amountMinor: payment.amountMinor,
              isLateRecon,
            },
          },
          session,
        );

        await WebhookEventModel.updateOne(
          { _id: eventDocId },
          trusted({ $set: { processingStatus: 'PROCESSED', processedAt: now } }),
          { session },
        );

        postCommitEvents.push(() => {
          postCommitBus.publish('payment:updated', {
            tenantId: payment.tenantId.toString(),
            bookingId: booking._id.toString(),
            paymentId: payment._id.toString(),
            providerId: payment.providerId.toString(),
            customerId: payment.customerId.toString(),
            status: 'REFUNDED',
            amountMinor: payment.amountMinor,
            currency: payment.currency,
          });
        });
        return;
      }

      if (verified.normalizedKind === 'REFUND_FAILED') {
        await recordAudit(
          {
            tenantId: payment.tenantId,
            actorUserId: null,
            actorRole: 'WEBHOOK',
            action: 'PAYMENT_REFUND_FAILED',
            resourceType: 'Payment',
            resourceId: payment._id.toString(),
            correlationId,
            metadata: {
              bookingId: booking._id.toString(),
              failureCode: verified.failureCode,
              failureReason: verified.failureReason,
            },
          },
          session,
        );
        await WebhookEventModel.updateOne(
          { _id: eventDocId },
          trusted({ $set: { processingStatus: 'PROCESSED', processedAt: now } }),
          { session },
        );
      }
    });
  } catch (err) {
    const errorMessage = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    await WebhookEventModel.updateOne(
      { _id: eventDocId },
      trusted({
        $set: {
          processingStatus: 'FAILED',
          errorMessage,
        },
      }),
    );
    throw err;
  }

  for (const publishFn of postCommitEvents) {
    publishFn();
  }

  if (autoRefundPaymentId) {
    await executeAutoRefundForLateCapture(autoRefundPaymentId, now);
  }

  return { received: true, deduplicated: false, eventId: verified.eventId };
}

export async function processStripeWebhook(
  rawBody: Buffer,
  headers: Record<string, string | string[] | undefined>,
  correlationId?: string,
): Promise<ProcessWebhookResult> {
  return processWebhook('STRIPE', rawBody, headers, correlationId);
}

export async function processRazorpayWebhook(
  rawBody: Buffer,
  headers: Record<string, string | string[] | undefined>,
  correlationId?: string,
): Promise<ProcessWebhookResult> {
  return processWebhook('RAZORPAY', rawBody, headers, correlationId);
}

export async function executeAutoRefundForLateCapture(
  paymentId: Types.ObjectId,
  now: Date = new Date(),
): Promise<void> {
  const payment = await PaymentModel.findById(paymentId);
  if (!payment || payment.reconciliationStatus !== 'LATE_CAPTURE_REFUND_PENDING') {
    return;
  }
  if (payment.gatewayRefundId) {
    return;
  }

  const gateway = getPaymentGateway(payment.gateway);
  try {
    const refundResult = await gateway.refundPayment({
      paymentId: payment._id.toString(),
      gatewayPaymentId: payment.gatewayPaymentId,
      gatewayPaymentIntentId: payment.gatewayPaymentIntentId,
      amountMinor: payment.amountMinor,
      reason: 'expired_hold_late_capture',
      idempotencyKey: `late_refund_${payment._id.toString()}`,
    });

    const isSucceeded = refundResult.status === 'SUCCEEDED';

    await runInTransaction(async (session) => {
      const p = await PaymentModel.findById(payment._id).session(session);
      if (!p) return;
      const b = await BookingModel.findOne({ _id: p.bookingId, tenantId: p.tenantId }).session(
        session,
      );
      if (!b) return;

      await PaymentModel.updateOne(
        { _id: p._id },
        trusted({
          $set: {
            gatewayRefundId: refundResult.gatewayRefundId,
            status: isSucceeded ? 'REFUNDED' : 'REFUND_PENDING',
            refundInitiatedAt: p.refundInitiatedAt ?? now,
            ...(isSucceeded
              ? {
                  refundedAt: now,
                  refundedAmountMinor: p.amountMinor,
                  reconciliationStatus: 'LATE_CAPTURE_REFUNDED',
                }
              : {}),
          },
        }),
        { session },
      );

      if (b.reconciliation.status !== 'NONE') {
        await BookingModel.updateOne(
          { _id: b._id, tenantId: b.tenantId },
          trusted({
            $set: {
              'reconciliation.status': isSucceeded
                ? 'RECONCILED_REFUNDED'
                : 'AUTO_REFUND_INITIATED',
              ...(isSucceeded ? { 'reconciliation.resolvedAt': now } : {}),
            },
          }),
          { session },
        );
      }

      const tenantName = await getTenantName(b.tenantId, session);
      await enqueueEmail(
        {
          tenantId: b.tenantId,
          bookingId: b._id,
          userId: b.customerId,
          idempotencyKey: `booking:${b._id.toString()}:late_refund_notice`,
          toEmail: b.customerSnapshot.email,
          templateKey: 'LATE_PAYMENT_REFUND_NOTICE',
          templatePayload: {
            customerName: b.customerSnapshot.fullName,
            tenantName,
            bookingCode: b.bookingCode,
            amountFormatted: formatMinorAmount(p.amountMinor, p.currency),
          },
        },
        session,
      );

      await recordAudit(
        {
          tenantId: b.tenantId,
          actorUserId: null,
          actorRole: 'SYSTEM_WORKER',
          action: 'LATE_PAYMENT_AUTO_REFUNDED',
          resourceType: 'Payment',
          resourceId: p._id.toString(),
          metadata: {
            bookingId: b._id.toString(),
            gatewayRefundId: refundResult.gatewayRefundId,
            status: refundResult.status,
          },
        },
        session,
      );
    });
  } catch (err) {
    const nextRetry = payment.refundRetryCount + 1;
    const exhausted = nextRetry >= MAX_AUTO_REFUND_RETRIES;

    await runInTransaction(async (session) => {
      await PaymentModel.updateOne(
        { _id: payment._id },
        trusted({
          $set: {
            refundRetryCount: nextRetry,
            ...(exhausted ? { reconciliationStatus: 'MANUAL_REVIEW_REQUIRED' } : {}),
          },
        }),
        { session },
      );

      if (exhausted) {
        const b = await BookingModel.findOne({
          _id: payment.bookingId,
          tenantId: payment.tenantId,
        }).session(session);

        if (b) {
          if (b.reconciliation.status !== 'NONE') {
            await BookingModel.updateOne(
              { _id: b._id, tenantId: b.tenantId },
              trusted({
                $set: {
                  'reconciliation.status': 'MANUAL_ACTION_REQUIRED',
                },
              }),
              { session },
            );
          }

          const tenantName = await getTenantName(b.tenantId, session);
          const adminEmail = await getTenantAdminEmail(
            b.tenantId,
            b.customerSnapshot.email,
            session,
          );
          await enqueueEmail(
            {
              tenantId: b.tenantId,
              bookingId: b._id,
              userId: null,
              idempotencyKey: `booking:${b._id.toString()}:manual_recon_alert`,
              toEmail: adminEmail,
              templateKey: 'ADMIN_RECONCILIATION_ALERT',
              templatePayload: {
                tenantName,
                bookingCode: b.bookingCode,
                bookingId: b._id.toString(),
                paymentId: payment._id.toString(),
                reconciliationStatus: 'MANUAL_ACTION_REQUIRED',
                summary: `Automated refund failed after ${nextRetry} attempts; manual review required.`,
              },
            },
            session,
          );
        }
      }
    });

    if (exhausted) {
      postCommitBus.publish('reconciliation:alert', {
        tenantId: payment.tenantId.toString(),
        bookingId: payment.bookingId.toString(),
        paymentId: payment._id.toString(),
        reconciliationStatus: 'MANUAL_ACTION_REQUIRED',
        message: 'Auto-refund failed after maximum retries; manual intervention required',
        detectedAt: now.toISOString(),
      });
    } else {
      logger.warn(
        { err, paymentId: payment._id.toString(), attempt: nextRetry },
        'Auto-refund attempt failed; will retry in reconciliation sweep',
      );
    }
  }
}

export interface InitiateManualRefundParams {
  tenantId: Types.ObjectId;
  paymentId: Types.ObjectId;
  actorUserId: Types.ObjectId;
  reason: string;
  amountMinor?: number;
  idempotencyKey?: string;
  correlationId?: string;
  now?: Date;
}

export async function initiateManualRefund(
  params: InitiateManualRefundParams,
): Promise<PaymentDocument> {
  const now = params.now ?? new Date();

  const phase1 = await runInTransaction(async (session) => {
    const payment = await PaymentModel.findOne({
      _id: params.paymentId,
      tenantId: params.tenantId,
    }).session(session);

    if (!payment) {
      throw new NotFoundError('RESOURCE_NOT_FOUND', 'Payment not found');
    }

    if (params.amountMinor !== undefined && params.amountMinor !== payment.amountMinor) {
      throw new ValidationError('Only full refunds are supported in v1', [
        {
          field: 'amountMinor',
          issue: `Partial refunds are not supported; expected full amount ${payment.amountMinor}`,
        },
      ]);
    }

    if (payment.status !== 'CAPTURED') {
      throw new ConflictError(
        'INVALID_STATE_TRANSITION',
        `Cannot refund payment in status ${payment.status}`,
      );
    }

    const booking = await BookingModel.findOne({
      _id: payment.bookingId,
      tenantId: params.tenantId,
    }).session(session);

    if (!booking) {
      throw new NotFoundError('RESOURCE_NOT_FOUND', 'Associated booking not found');
    }

    const updatedPayment = await PaymentModel.findOneAndUpdate(
      { _id: payment._id, tenantId: params.tenantId, status: 'CAPTURED' },
      trusted({
        $set: {
          status: 'REFUND_PENDING',
          refundInitiatedAt: now,
        },
      }),
      { session, new: true },
    );

    if (!updatedPayment) {
      throw new ConflictError('INVALID_STATE_TRANSITION', 'Payment state changed concurrently');
    }

    await BookingModel.updateOne(
      { _id: booking._id, tenantId: params.tenantId },
      trusted({
        $set: {
          status: 'REFUND_PENDING',
        },
      }),
      { session },
    );

    await SlotClaimModel.updateMany(
      { bookingId: booking._id, isActive: true },
      trusted({
        $set: {
          status: 'RELEASED',
          isActive: false,
          releasedAt: now,
          releaseReason: 'REFUNDED',
        },
      }),
      { session },
    );

    await recordAudit(
      {
        tenantId: params.tenantId,
        actorUserId: params.actorUserId,
        actorRole: 'TENANT_ADMIN',
        action: 'PAYMENT_REFUND_INITIATED',
        resourceType: 'Payment',
        resourceId: payment._id.toString(),
        correlationId: params.correlationId,
        metadata: {
          bookingId: booking._id.toString(),
          reason: params.reason,
          amountMinor: payment.amountMinor,
        },
      },
      session,
    );

    return { payment: updatedPayment, booking };
  });

  postCommitBus.publish('slot:released', {
    tenantId: phase1.booking.tenantId.toString(),
    providerId: phase1.booking.providerId.toString(),
    slotStartUtc: phase1.booking.occupiedSlotsUtc.map((d) => d.toISOString()),
    reason: 'REFUNDED',
  });

  // Phase 2: Call gateway outside Tx (recoverable via Sweep #5 if outbound call fails)
  const gw = getPaymentGateway(phase1.payment.gateway);
  const refundIdempotencyKey =
    params.idempotencyKey ??
    `refund_${phase1.booking._id.toString()}_${phase1.payment._id.toString()}`;

  const gwResult = await gw.refundPayment({
    paymentId: phase1.payment._id.toString(),
    gatewayPaymentId: phase1.payment.gatewayPaymentId,
    gatewayPaymentIntentId: phase1.payment.gatewayPaymentIntentId,
    amountMinor: phase1.payment.amountMinor,
    reason: params.reason,
    idempotencyKey: refundIdempotencyKey,
  });

  const isSucceeded = gwResult.status === 'SUCCEEDED';

  const finalizedPayment = await runInTransaction(async (session) => {
    const updated = await PaymentModel.findOneAndUpdate(
      { _id: phase1.payment._id, tenantId: params.tenantId },
      trusted({
        $set: {
          gatewayRefundId: gwResult.gatewayRefundId,
          ...(isSucceeded
            ? {
                status: 'REFUNDED',
                refundedAmountMinor: phase1.payment.amountMinor,
                refundedAt: now,
              }
            : {}),
        },
      }),
      { session, new: true },
    );

    if (isSucceeded) {
      await BookingModel.updateOne(
        { _id: phase1.booking._id, tenantId: params.tenantId },
        trusted({
          $set: {
            status: 'REFUNDED',
            'pricing.refundedMinor': phase1.payment.amountMinor,
          },
        }),
        { session },
      );

      const tenantName = await getTenantName(params.tenantId, session);
      await enqueueEmail(
        {
          tenantId: params.tenantId,
          bookingId: phase1.booking._id,
          userId: phase1.booking.customerId,
          idempotencyKey: `payment:${phase1.payment._id.toString()}:refund_processed`,
          toEmail: phase1.booking.customerSnapshot.email,
          templateKey: 'REFUND_PROCESSED',
          templatePayload: {
            customerName: phase1.booking.customerSnapshot.fullName,
            tenantName,
            bookingCode: phase1.booking.bookingCode,
            amountFormatted: formatMinorAmount(phase1.payment.amountMinor, phase1.payment.currency),
            reason: params.reason,
          },
        },
        session,
      );
    }

    return updated;
  });

  return finalizedPayment ?? phase1.payment;
}

export async function sweepPaymentReconciliations(
  now: Date = new Date(),
  limit = 25,
): Promise<{ lateCaptureProcessed: number; stuckRefundsProcessed: number }> {
  // 1. Retry pending late-capture refunds
  const lateCaptureCandidates = await PaymentModel.find({
    reconciliationStatus: 'LATE_CAPTURE_REFUND_PENDING',
    gatewayRefundId: null,
  })
    .sort({ updatedAt: 1 })
    .limit(limit)
    .select('_id')
    .lean();

  let lateCaptureProcessed = 0;
  for (const candidate of lateCaptureCandidates) {
    await executeAutoRefundForLateCapture(candidate._id, now);
    lateCaptureProcessed += 1;
  }

  // 2. Recover stuck cancellation/manual refunds (REFUND_PENDING with gatewayRefundId == null and refundInitiatedAt <= now - 15s)
  const staleCutoff = new Date(now.getTime() - 15_000);
  const stuckRefunds = await PaymentModel.find({
    status: 'REFUND_PENDING',
    gatewayRefundId: null,
    refundInitiatedAt: trusted({ $lte: staleCutoff }),
  })
    .sort({ refundInitiatedAt: 1 })
    .limit(limit);

  let stuckRefundsProcessed = 0;
  for (const payment of stuckRefunds) {
    try {
      const gw = getPaymentGateway(payment.gateway);
      const gwResult = await gw.refundPayment({
        paymentId: payment._id.toString(),
        gatewayPaymentId: payment.gatewayPaymentId,
        gatewayPaymentIntentId: payment.gatewayPaymentIntentId,
        amountMinor: payment.amountMinor,
        reason: 'sweep_stuck_refund_recovery',
        idempotencyKey: `refund_${payment.bookingId.toString()}_${payment._id.toString()}`,
      });

      const isSucceeded = gwResult.status === 'SUCCEEDED';
      await runInTransaction(async (session) => {
        await PaymentModel.updateOne(
          { _id: payment._id },
          trusted({
            $set: {
              gatewayRefundId: gwResult.gatewayRefundId,
              ...(isSucceeded
                ? {
                    status: 'REFUNDED',
                    refundedAmountMinor: payment.amountMinor,
                    refundedAt: now,
                  }
                : {}),
            },
          }),
          { session },
        );

        if (isSucceeded) {
          await BookingModel.updateOne(
            { _id: payment.bookingId, tenantId: payment.tenantId },
            trusted({
              $set: {
                status: 'REFUNDED',
                'pricing.refundedMinor': payment.amountMinor,
              },
            }),
            { session },
          );
        }
      });
      stuckRefundsProcessed += 1;
    } catch (err) {
      logger.warn(
        { err, paymentId: payment._id.toString() },
        'Stuck refund recovery failed; will retry on next sweep',
      );
    }
  }

  return { lateCaptureProcessed, stuckRefundsProcessed };
}

export async function resolveReconciliation(params: {
  tenantId: Types.ObjectId;
  bookingId: Types.ObjectId;
  actorUserId: Types.ObjectId;
  resolutionNotes: string;
  correlationId?: string;
  now?: Date;
}): Promise<BookingDocument> {
  const now = params.now ?? new Date();

  return runInTransaction(async (session) => {
    const booking = await BookingModel.findOne({
      _id: params.bookingId,
      tenantId: params.tenantId,
    }).session(session);

    if (!booking) {
      throw new NotFoundError('RESOURCE_NOT_FOUND', 'Booking not found');
    }

    if (booking.reconciliation.status !== 'MANUAL_ACTION_REQUIRED') {
      throw new ConflictError(
        'INVALID_STATE_TRANSITION',
        `Reconciliation cannot be resolved from state ${booking.reconciliation.status}`,
      );
    }

    const updated = await BookingModel.findOneAndUpdate(
      { _id: booking._id, tenantId: params.tenantId },
      trusted({
        $set: {
          'reconciliation.status': 'RECONCILED_REFUNDED',
          'reconciliation.resolvedAt': now,
          'reconciliation.notes': params.resolutionNotes,
        },
      }),
      { session, new: true },
    );

    if (!updated) {
      throw new NotFoundError('RESOURCE_NOT_FOUND', 'Booking not found');
    }

    await PaymentModel.updateMany(
      {
        bookingId: booking._id,
        tenantId: params.tenantId,
        reconciliationStatus: 'MANUAL_REVIEW_REQUIRED',
      },
      trusted({
        $set: {
          reconciliationStatus: 'LATE_CAPTURE_REFUNDED',
          status: 'REFUNDED',
          refundedAt: now,
        },
      }),
      { session },
    );

    await recordAudit(
      {
        tenantId: params.tenantId,
        actorUserId: params.actorUserId,
        actorRole: 'TENANT_ADMIN',
        action: 'LATE_PAYMENT_RECONCILED',
        resourceType: 'Booking',
        resourceId: booking._id.toString(),
        correlationId: params.correlationId,
        metadata: {
          resolutionNotes: params.resolutionNotes,
          resolvedAt: now.toISOString(),
        },
      },
      session,
    );

    return updated;
  });
}
