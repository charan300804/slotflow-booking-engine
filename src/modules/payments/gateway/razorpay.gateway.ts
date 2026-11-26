import crypto from 'node:crypto';
import Razorpay from 'razorpay';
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

export class RazorpayGateway implements PaymentGateway {
  public readonly gateway = 'RAZORPAY' as const;
  private readonly client: Razorpay;
  private readonly keyId: string;
  private readonly webhookSecret: string;

  constructor(options?: {
    keyId?: string;
    keySecret?: string;
    webhookSecret?: string;
    client?: Razorpay;
  }) {
    this.keyId = options?.keyId ?? env.RAZORPAY_KEY_ID ?? 'rzp_test_placeholder';
    const keySecret = options?.keySecret ?? env.RAZORPAY_KEY_SECRET ?? 'rzp_secret_placeholder';
    this.webhookSecret =
      options?.webhookSecret ?? env.RAZORPAY_WEBHOOK_SECRET ?? 'rzp_webhook_placeholder';
    this.client =
      options?.client ??
      new Razorpay({
        key_id: this.keyId,
        key_secret: keySecret,
      });
  }

  public async createOrderOrIntent(
    input: CreatePaymentSessionInput,
  ): Promise<CreatePaymentSessionResult> {
    try {
      const order = await this.client.orders.create({
        amount: input.amountMinor,
        currency: input.currency,
        receipt: input.bookingId.slice(0, 40),
        notes: {
          tenantId: input.tenantId,
          providerId: input.providerId,
          bookingId: input.bookingId,
          paymentId: input.paymentId,
        },
        payment_capture: true,
      });

      return {
        gateway: 'RAZORPAY',
        gatewayOrderId: order.id,
        clientPayload: {
          orderId: order.id,
          keyId: this.keyId,
          amountMinor: input.amountMinor,
          currency: input.currency,
        },
      };
    } catch (err) {
      throw new PaymentGatewayUnavailableError('Razorpay order creation failed', undefined, err);
    }
  }

  public retrievePaymentSession(
    input: RetrievePaymentSessionInput,
  ): Promise<CreatePaymentSessionResult> {
    if (!input.gatewayOrderId) {
      return Promise.reject(
        new PaymentGatewayUnavailableError('Missing gatewayOrderId for Razorpay session'),
      );
    }
    return Promise.resolve({
      gateway: 'RAZORPAY',
      gatewayOrderId: input.gatewayOrderId,
      clientPayload: {
        orderId: input.gatewayOrderId,
        keyId: this.keyId,
        amountMinor: input.amountMinor,
        currency: input.currency,
      },
    });
  }

  public verifyWebhook(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): VerifiedWebhookPayload {
    if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
      throw new WebhookSignatureError('Webhook body must be a non-empty raw Buffer');
    }

    const signature = headerString(headers, 'x-razorpay-signature');
    if (!signature) {
      throw new WebhookSignatureError('Missing X-Razorpay-Signature header');
    }

    const expectedHex = crypto
      .createHmac('sha256', this.webhookSecret)
      .update(rawBody)
      .digest('hex');

    const expectedBuf = Buffer.from(expectedHex, 'utf8');
    const actualBuf = Buffer.from(signature.trim(), 'utf8');
    if (
      expectedBuf.length !== actualBuf.length ||
      !crypto.timingSafeEqual(expectedBuf, actualBuf)
    ) {
      throw new WebhookSignatureError('Razorpay webhook signature verification failed');
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = asRecord(JSON.parse(rawBody.toString('utf8')));
    } catch (err) {
      throw new WebhookSignatureError('Razorpay webhook body is not valid JSON', err);
    }

    const payloadHash = crypto.createHash('sha256').update(rawBody).digest('hex');
    const eventType = asString(parsed.event) ?? 'unknown';
    const createdAtSec = asNumber(parsed.created_at) ?? Math.floor(Date.now() / 1000);
    const payload = asRecord(parsed.payload);

    const paymentEntity = asRecord(asRecord(payload.payment).entity);
    const orderEntity = asRecord(asRecord(payload.order).entity);
    const refundEntity = asRecord(asRecord(payload.refund).entity);

    const primaryEntityId =
      asString(refundEntity.id) ??
      asString(paymentEntity.id) ??
      asString(orderEntity.id) ??
      'unknown';

    const eventId =
      headerString(headers, 'x-razorpay-event-id') ??
      crypto
        .createHash('sha256')
        .update(`${eventType}:${primaryEntityId}:${String(createdAtSec)}`)
        .digest('hex');

    const paymentNotes = asRecord(paymentEntity.notes);
    const orderNotes = asRecord(orderEntity.notes);
    const refundNotes = asRecord(refundEntity.notes);
    const notes = { ...orderNotes, ...paymentNotes, ...refundNotes };

    let normalizedKind: NormalizedWebhookKind = 'UNHANDLED';
    switch (eventType) {
      case 'payment.authorized':
        normalizedKind = 'PAYMENT_AUTHORIZED';
        break;
      case 'payment.captured':
      case 'order.paid':
        normalizedKind = 'PAYMENT_CAPTURED';
        break;
      case 'payment.failed':
        normalizedKind = 'PAYMENT_FAILED';
        break;
      case 'refund.created':
        normalizedKind = 'REFUND_PENDING';
        break;
      case 'refund.processed':
        normalizedKind = 'REFUND_SUCCEEDED';
        break;
      case 'refund.failed':
        normalizedKind = 'REFUND_FAILED';
        break;
      default:
        normalizedKind = 'UNHANDLED';
    }

    const gatewayOrderId = asString(paymentEntity.order_id) ?? asString(orderEntity.id);
    const gatewayPaymentId = asString(paymentEntity.id) ?? asString(refundEntity.payment_id);
    const gatewayRefundId = asString(refundEntity.id);
    const amountMinor = asNumber(paymentEntity.amount) ?? asNumber(orderEntity.amount);
    const refundedAmountMinor = asNumber(refundEntity.amount);
    const currency =
      asString(paymentEntity.currency)?.toUpperCase() ??
      asString(orderEntity.currency)?.toUpperCase() ??
      asString(refundEntity.currency)?.toUpperCase();

    const failureCode = asString(paymentEntity.error_code);
    const failureReason =
      asString(paymentEntity.error_description) ?? asString(paymentEntity.error_reason);

    return {
      gateway: 'RAZORPAY',
      eventId,
      eventType,
      payloadHash,
      occurredAt: new Date(createdAtSec * 1000),
      normalizedKind,
      lookup: {
        tenantId: asString(notes.tenantId),
        bookingId: asString(notes.bookingId),
        paymentId: asString(notes.paymentId),
        gatewayOrderId,
        gatewayPaymentId,
        gatewayRefundId,
      },
      amountMinor,
      refundedAmountMinor,
      currency,
      failureCode: failureCode?.slice(0, 80),
      failureReason: failureReason?.slice(0, 300),
      sanitizedSummary: {
        eventType,
        gatewayOrderId,
        gatewayPaymentId,
        gatewayRefundId,
        amountMinor,
        refundedAmountMinor,
        currency,
      },
    };
  }

  public async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentResult> {
    if (!input.gatewayPaymentId) {
      throw new PaymentGatewayUnavailableError('Missing gatewayPaymentId for Razorpay refund');
    }
    try {
      const refund = await this.client.payments.refund(input.gatewayPaymentId, {
        amount: input.amountMinor,
        speed: 'normal',
        notes: {
          paymentId: input.paymentId,
          idempotencyKey: input.idempotencyKey,
          reason: input.reason.slice(0, 200),
        },
        receipt: input.idempotencyKey.slice(0, 40),
      });

      return {
        gatewayRefundId: refund.id,
        status: refund.status === 'processed' ? 'SUCCEEDED' : 'PENDING',
        amountMinor: Number(refund.amount ?? input.amountMinor),
      };
    } catch (err) {
      throw new PaymentGatewayUnavailableError('Razorpay refund request failed', undefined, err);
    }
  }

  public async fetchPaymentStatus(
    lookup: FetchPaymentStatusInput,
  ): Promise<FetchPaymentStatusResult> {
    try {
      if (lookup.gatewayPaymentId) {
        const payment = await this.client.payments.fetch(lookup.gatewayPaymentId);
        let status: FetchPaymentStatusResult['status'] = 'PENDING';
        if (payment.status === 'captured') status = 'CAPTURED';
        else if (payment.status === 'authorized') status = 'AUTHORIZED';
        else if (payment.status === 'failed') status = 'FAILED';
        else if (payment.status === 'refunded') status = 'REFUNDED';
        return { status, gatewayPaymentId: payment.id };
      }

      if (lookup.gatewayOrderId) {
        const order = await this.client.orders.fetch(lookup.gatewayOrderId);
        return {
          status: order.status === 'paid' ? 'CAPTURED' : 'PENDING',
        };
      }

      throw new PaymentGatewayUnavailableError('Missing Razorpay payment or order ID');
    } catch (err) {
      if (err instanceof PaymentGatewayUnavailableError) throw err;
      throw new PaymentGatewayUnavailableError(
        'Razorpay payment status fetch failed',
        undefined,
        err,
      );
    }
  }
}
