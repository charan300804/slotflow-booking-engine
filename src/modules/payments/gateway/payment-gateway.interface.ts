import type { PaymentGatewayName } from '../../tenants/tenant.model';

export interface CreatePaymentSessionInput {
  tenantId: string;
  providerId: string;
  bookingId: string;
  paymentId: string;
  amountMinor: number;
  currency: string;
  idempotencyKey: string;
  customerEmail: string;
  description: string;
}

export interface CreatePaymentSessionResult {
  gateway: PaymentGatewayName;
  gatewayOrderId?: string;
  gatewayPaymentIntentId?: string;
  clientPayload: Record<string, string | number>;
}

export type NormalizedWebhookKind =
  | 'PAYMENT_AUTHORIZED'
  | 'PAYMENT_CAPTURED'
  | 'PAYMENT_FAILED'
  | 'REFUND_PENDING'
  | 'REFUND_SUCCEEDED'
  | 'REFUND_FAILED'
  | 'UNHANDLED';

export interface VerifiedWebhookPayload {
  gateway: PaymentGatewayName;
  eventId: string;
  eventType: string;
  payloadHash: string;
  occurredAt: Date;
  normalizedKind: NormalizedWebhookKind;
  lookup: {
    tenantId?: string;
    bookingId?: string;
    paymentId?: string;
    gatewayOrderId?: string;
    gatewayPaymentIntentId?: string;
    gatewayPaymentId?: string;
    gatewayRefundId?: string;
  };
  amountMinor?: number;
  refundedAmountMinor?: number;
  currency?: string;
  failureCode?: string;
  failureReason?: string;
  sanitizedSummary: Record<string, unknown>;
}

export interface RefundPaymentInput {
  paymentId: string;
  gatewayPaymentId?: string;
  gatewayPaymentIntentId?: string;
  amountMinor: number;
  reason: string;
  idempotencyKey: string;
}

export interface RefundPaymentResult {
  gatewayRefundId: string;
  status: 'PENDING' | 'SUCCEEDED';
  amountMinor: number;
}

export interface FetchPaymentStatusInput {
  gatewayOrderId?: string;
  gatewayPaymentIntentId?: string;
  gatewayPaymentId?: string;
}

export interface FetchPaymentStatusResult {
  status: 'PENDING' | 'AUTHORIZED' | 'CAPTURED' | 'FAILED' | 'REFUNDED';
  gatewayPaymentId?: string;
}

export interface RetrievePaymentSessionInput {
  gatewayOrderId?: string;
  gatewayPaymentIntentId?: string;
  amountMinor: number;
  currency: string;
}

export interface PaymentGateway {
  readonly gateway: PaymentGatewayName;
  createOrderOrIntent(input: CreatePaymentSessionInput): Promise<CreatePaymentSessionResult>;
  retrievePaymentSession?(input: RetrievePaymentSessionInput): Promise<CreatePaymentSessionResult>;
  verifyWebhook(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): VerifiedWebhookPayload;
  refundPayment(input: RefundPaymentInput): Promise<RefundPaymentResult>;
  fetchPaymentStatus(lookup: FetchPaymentStatusInput): Promise<FetchPaymentStatusResult>;
}
