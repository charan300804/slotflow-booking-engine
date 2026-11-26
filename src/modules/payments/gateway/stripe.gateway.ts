import crypto from 'node:crypto';
import Stripe from 'stripe';
import { env } from '../../../core/env';
import { PaymentGatewayUnavailableError, WebhookSignatureError } from '../../../core/errors';
import type {
  CreatePaymentSessionInput,
  CreatePaymentSessionResult,
  FetchPaymentStatusInput,
  FetchPaymentStatusResult,
  NormalizedWebhookKind,
  PaymentGateway,
  RefundPaymentInput,
  RefundPaymentResult,
  RetrievePaymentSessionInput,
  VerifiedWebhookPayload,
} from './payment-gateway.interface';

function headerString(
  headers: Record<string, string | string[] | undefined>,
  key: string,
): string | undefined {
  const raw = headers[key] ?? headers[key.toLowerCase()];
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) return raw[0];
  return undefined;
}

function asRecord(val: unknown): Record<string, unknown> {
  return typeof val === 'object' && val !== null ? (val as Record<string, unknown>) : {};
}

function asString(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function asNumber(val: unknown): number | undefined {
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

export class StripeGateway implements PaymentGateway {
  public readonly gateway = 'STRIPE' as const;
  private readonly stripe: Stripe;
  private readonly webhookSecret: string;

  constructor(options?: { secretKey?: string; webhookSecret?: string; stripeClient?: Stripe }) {
    const secretKey = options?.secretKey ?? env.STRIPE_SECRET_KEY ?? 'sk_test_placeholder';
    this.webhookSecret = options?.webhookSecret ?? env.STRIPE_WEBHOOK_SECRET ?? 'whsec_placeholder';
    this.stripe = options?.stripeClient ?? new Stripe(secretKey);
  }

  public async createOrderOrIntent(
    input: CreatePaymentSessionInput,
  ): Promise<CreatePaymentSessionResult> {
    try {
      const pi = await this.stripe.paymentIntents.create(
        {
          amount: input.amountMinor,
          currency: input.currency.toLowerCase(),
          automatic_payment_methods: { enabled: true },
          receipt_email: input.customerEmail,
          description: input.description,
          metadata: {
            tenantId: input.tenantId,
            providerId: input.providerId,
            bookingId: input.bookingId,
            paymentId: input.paymentId,
          },
        },
        { idempotencyKey: input.idempotencyKey },
      );

      return {
        gateway: 'STRIPE',
        gatewayPaymentIntentId: pi.id,
        clientPayload: {
          paymentIntentId: pi.id,
          clientSecret: pi.client_secret ?? '',
        },
      };
    } catch (err) {
      throw new PaymentGatewayUnavailableError(
        'Stripe payment intent creation failed',
        undefined,
        err,
      );
    }
  }

  public async retrievePaymentSession(
    input: RetrievePaymentSessionInput,
  ): Promise<CreatePaymentSessionResult> {
    if (!input.gatewayPaymentIntentId) {
      throw new PaymentGatewayUnavailableError(
        'Missing gatewayPaymentIntentId for Stripe retrieve',
      );
    }
    try {
      const pi = await this.stripe.paymentIntents.retrieve(input.gatewayPaymentIntentId);
      return {
        gateway: 'STRIPE',
        gatewayPaymentIntentId: pi.id,
        clientPayload: {
          paymentIntentId: pi.id,
          clientSecret: pi.client_secret ?? '',
        },
      };
    } catch (err) {
      throw new PaymentGatewayUnavailableError(
        'Stripe payment intent retrieval failed',
        undefined,
        err,
      );
    }
  }

  public verifyWebhook(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): VerifiedWebhookPayload {
    if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
      throw new WebhookSignatureError('Webhook body must be a non-empty raw Buffer');
    }

    const signature = headerString(headers, 'stripe-signature');
    if (!signature) {
      throw new WebhookSignatureError('Missing Stripe-Signature header');
    }

    let event: Stripe.Event;
    try {
      event = this.stripe.webhooks.constructEvent(rawBody, signature, this.webhookSecret);
    } catch (err) {
      throw new WebhookSignatureError('Stripe webhook signature verification failed', err);
    }

    const payloadHash = crypto.createHash('sha256').update(rawBody).digest('hex');
    const obj = asRecord(event.data.object);
    const metadata = asRecord(obj.metadata);

    let normalizedKind: NormalizedWebhookKind = 'UNHANDLED';
    let gatewayPaymentIntentId: string | undefined;
    let gatewayPaymentId: string | undefined;
    let gatewayRefundId: string | undefined;
    let amountMinor: number | undefined;
    let refundedAmountMinor: number | undefined;
    let currency: string | undefined;
    let failureCode: string | undefined;
    let failureReason: string | undefined;

    switch (event.type) {
      case 'payment_intent.succeeded': {
        normalizedKind = 'PAYMENT_CAPTURED';
        gatewayPaymentIntentId = asString(obj.id);
        gatewayPaymentId = asString(obj.latest_charge);
        amountMinor = asNumber(obj.amount_received) ?? asNumber(obj.amount);
        currency = asString(obj.currency)?.toUpperCase();
        break;
      }
      case 'payment_intent.amount_capturable_updated': {
        normalizedKind = 'PAYMENT_AUTHORIZED';
        gatewayPaymentIntentId = asString(obj.id);
        gatewayPaymentId = asString(obj.latest_charge);
        amountMinor = asNumber(obj.amount);
        currency = asString(obj.currency)?.toUpperCase();
        break;
      }
      case 'payment_intent.payment_failed': {
        normalizedKind = 'PAYMENT_FAILED';
        gatewayPaymentIntentId = asString(obj.id);
        const lastError = asRecord(obj.last_payment_error);
        failureCode = asString(lastError.code) ?? 'PAYMENT_FAILED';
        failureReason = asString(lastError.message) ?? 'Payment failed at gateway';
        amountMinor = asNumber(obj.amount);
        currency = asString(obj.currency)?.toUpperCase();
        break;
      }
      case 'payment_intent.canceled': {
        normalizedKind = 'PAYMENT_FAILED';
        gatewayPaymentIntentId = asString(obj.id);
        failureCode = 'PAYMENT_INTENT_CANCELED';
        failureReason = asString(obj.cancellation_reason) ?? 'Payment intent canceled';
        amountMinor = asNumber(obj.amount);
        currency = asString(obj.currency)?.toUpperCase();
        break;
      }
      case 'charge.refunded': {
        normalizedKind = 'REFUND_SUCCEEDED';
        gatewayPaymentId = asString(obj.id);
        gatewayPaymentIntentId = asString(obj.payment_intent);
        refundedAmountMinor = asNumber(obj.amount_refunded);
        amountMinor = asNumber(obj.amount);
        currency = asString(obj.currency)?.toUpperCase();
        break;
      }
      case 'refund.updated': {
        const refundStatus = asString(obj.status);
        gatewayRefundId = asString(obj.id);
        gatewayPaymentIntentId = asString(obj.payment_intent);
        gatewayPaymentId = asString(obj.charge);
        refundedAmountMinor = asNumber(obj.amount);
        currency = asString(obj.currency)?.toUpperCase();
        if (refundStatus === 'pending') {
          normalizedKind = 'REFUND_PENDING';
        } else if (refundStatus === 'succeeded') {
          normalizedKind = 'REFUND_SUCCEEDED';
        } else if (refundStatus === 'failed' || refundStatus === 'canceled') {
          normalizedKind = 'REFUND_FAILED';
          failureCode = asString(obj.failure_reason) ?? 'REFUND_FAILED';
          failureReason = `Stripe refund ${refundStatus}`;
        }
        break;
      }
      default:
        normalizedKind = 'UNHANDLED';
    }

    return {
      gateway: 'STRIPE',
      eventId: event.id,
      eventType: event.type,
      payloadHash,
      occurredAt: new Date(event.created * 1000),
      normalizedKind,
      lookup: {
        tenantId: asString(metadata.tenantId),
        bookingId: asString(metadata.bookingId),
        paymentId: asString(metadata.paymentId),
        gatewayPaymentIntentId,
        gatewayPaymentId,
        gatewayRefundId,
      },
      amountMinor,
      refundedAmountMinor,
      currency,
      failureCode: failureCode?.slice(0, 80),
      failureReason: failureReason?.slice(0, 300),
      sanitizedSummary: {
        eventType: event.type,
        gatewayPaymentIntentId,
        gatewayPaymentId,
        gatewayRefundId,
        amountMinor,
        refundedAmountMinor,
        currency,
      },
    };
  }

  public async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentResult> {
    try {
      const refund = await this.stripe.refunds.create(
        {
          ...(input.gatewayPaymentIntentId
            ? { payment_intent: input.gatewayPaymentIntentId }
            : input.gatewayPaymentId
              ? { charge: input.gatewayPaymentId }
              : {}),
          amount: input.amountMinor,
          reason: 'requested_by_customer',
          metadata: {
            paymentId: input.paymentId,
            refundReason: input.reason.slice(0, 200),
          },
        },
        { idempotencyKey: input.idempotencyKey },
      );

      return {
        gatewayRefundId: refund.id,
        status: refund.status === 'succeeded' ? 'SUCCEEDED' : 'PENDING',
        amountMinor: refund.amount,
      };
    } catch (err) {
      throw new PaymentGatewayUnavailableError('Stripe refund request failed', undefined, err);
    }
  }

  public async fetchPaymentStatus(
    lookup: FetchPaymentStatusInput,
  ): Promise<FetchPaymentStatusResult> {
    if (!lookup.gatewayPaymentIntentId) {
      throw new PaymentGatewayUnavailableError('Missing gatewayPaymentIntentId for Stripe status');
    }
    try {
      const pi = await this.stripe.paymentIntents.retrieve(lookup.gatewayPaymentIntentId);
      let status: FetchPaymentStatusResult['status'] = 'PENDING';
      if (pi.status === 'succeeded') status = 'CAPTURED';
      else if (pi.status === 'requires_capture') status = 'AUTHORIZED';
      else if (pi.status === 'canceled') status = 'FAILED';

      return {
        status,
        gatewayPaymentId: typeof pi.latest_charge === 'string' ? pi.latest_charge : undefined,
      };
    } catch (err) {
      throw new PaymentGatewayUnavailableError(
        'Stripe payment status fetch failed',
        undefined,
        err,
      );
    }
  }
}
