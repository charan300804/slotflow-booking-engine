import { Schema, model, type HydratedDocument, type Types } from 'mongoose';
import { PAYMENT_GATEWAYS, type PaymentGatewayName } from '../tenants/tenant.model';

export { PAYMENT_GATEWAYS, type PaymentGatewayName };

export const PAYMENT_STATUSES = [
  'CREATED',
  'PENDING',
  'AUTHORIZED',
  'CAPTURED',
  'FAILED',
  'REFUND_PENDING',
  'REFUNDED',
] as const;

export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const PAYMENT_RECONCILIATION_STATUSES = [
  'NONE',
  'LATE_CAPTURE_REFUND_PENDING',
  'LATE_CAPTURE_REFUNDED',
  'MANUAL_REVIEW_REQUIRED',
] as const;

export type PaymentReconciliationStatus = (typeof PAYMENT_RECONCILIATION_STATUSES)[number];

export interface PaymentAttrs {
  tenantId: Types.ObjectId;
  bookingId: Types.ObjectId;
  providerId: Types.ObjectId;
  customerId: Types.ObjectId;
  gateway: PaymentGatewayName;
  attemptNumber: number;
  idempotencyKey: string;
  amountMinor: number;
  refundedAmountMinor: number;
  currency: string;
  status: PaymentStatus;
  reconciliationStatus: PaymentReconciliationStatus;
  gatewayOrderId?: string;
  gatewayPaymentIntentId?: string;
  gatewayPaymentId?: string;
  gatewayRefundId?: string;
  failureCode?: string;
  failureReason?: string;
  authorizedAt?: Date;
  capturedAt?: Date;
  refundInitiatedAt?: Date;
  refundedAt?: Date;
  refundRetryCount: number;
  metadata?: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

export type PaymentDocument = HydratedDocument<PaymentAttrs>;

const ISO_CURRENCY_REGEX = /^[A-Z]{3}$/;

const paymentSchema = new Schema<PaymentAttrs>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: true,
      immutable: true,
    },
    bookingId: {
      type: Schema.Types.ObjectId,
      ref: 'Booking',
      required: true,
      immutable: true,
    },
    providerId: {
      type: Schema.Types.ObjectId,
      ref: 'ProviderProfile',
      required: true,
      immutable: true,
    },
    customerId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
    gateway: {
      type: String,
      enum: PAYMENT_GATEWAYS,
      required: true,
    },
    attemptNumber: {
      type: Number,
      required: true,
      default: 1,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: 'attemptNumber must be an integer >= 1',
      },
    },
    idempotencyKey: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
    },
    amountMinor: {
      type: Number,
      required: true,
      min: 100,
      validate: {
        validator: Number.isInteger,
        message: 'amountMinor must be an integer >= 100',
      },
    },
    refundedAmountMinor: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'refundedAmountMinor must be a non-negative integer',
      },
    },
    currency: {
      type: String,
      required: true,
      uppercase: true,
      match: ISO_CURRENCY_REGEX,
    },
    status: {
      type: String,
      enum: PAYMENT_STATUSES,
      required: true,
      default: 'CREATED',
    },
    reconciliationStatus: {
      type: String,
      enum: PAYMENT_RECONCILIATION_STATUSES,
      required: true,
      default: 'NONE',
    },
    gatewayOrderId: {
      type: String,
      trim: true,
      maxlength: 120,
    },
    gatewayPaymentIntentId: {
      type: String,
      trim: true,
      maxlength: 120,
    },
    gatewayPaymentId: {
      type: String,
      trim: true,
      maxlength: 120,
    },
    gatewayRefundId: {
      type: String,
      trim: true,
      maxlength: 120,
    },
    failureCode: {
      type: String,
      trim: true,
      maxlength: 80,
    },
    failureReason: {
      type: String,
      trim: true,
      maxlength: 300,
    },
    authorizedAt: {
      type: Date,
    },
    capturedAt: {
      type: Date,
    },
    refundInitiatedAt: {
      type: Date,
    },
    refundedAt: {
      type: Date,
    },
    refundRetryCount: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'refundRetryCount must be a non-negative integer',
      },
    },
    metadata: {
      type: Schema.Types.Mixed,
    },
  },
  {
    collection: 'payments',
    strict: 'throw',
    timestamps: true,
  },
);

// 1. Lookup payment attempts for a booking & prevent duplicate attempt numbers
paymentSchema.index({ bookingId: 1, attemptNumber: 1 }, { unique: true });

// 2. Prevent duplicate gateway order creation
paymentSchema.index({ idempotencyKey: 1 }, { unique: true });

// 3. Razorpay webhook & status sync lookup (order_xxx)
paymentSchema.index(
  { gateway: 1, gatewayOrderId: 1 },
  { unique: true, partialFilterExpression: { gatewayOrderId: { $type: 'string' } } },
);

// 4. Stripe webhook & status sync lookup (pi_xxx)
paymentSchema.index(
  { gateway: 1, gatewayPaymentIntentId: 1 },
  { unique: true, partialFilterExpression: { gatewayPaymentIntentId: { $type: 'string' } } },
);

// 5. Failed-payment & status-filtered payment ledger queries
paymentSchema.index({ tenantId: 1, status: 1, createdAt: -1 });

// 6. Tenant-wide captured revenue analytics aggregations by capture date range
paymentSchema.index({ tenantId: 1, status: 1, capturedAt: -1 });

// 7. Provider-scoped & per-provider captured revenue analytics without $lookup
paymentSchema.index({ tenantId: 1, providerId: 1, status: 1, capturedAt: -1 });

// 8. Tenant-wide refund analytics aggregations by refund date range
paymentSchema.index(
  { tenantId: 1, refundedAt: -1 },
  { partialFilterExpression: { status: 'REFUNDED' } },
);

// 9. Provider-scoped refund analytics aggregations without $lookup
paymentSchema.index(
  { tenantId: 1, providerId: 1, refundedAt: -1 },
  { partialFilterExpression: { status: 'REFUNDED' } },
);

// 10. Sweep #5 stuck cancellation-refund recovery (gatewayRefundId: null, refundInitiatedAt <= now - 15s)
paymentSchema.index(
  { status: 1, refundInitiatedAt: 1 },
  { partialFilterExpression: { status: 'REFUND_PENDING' } },
);

// 11. Sweep #5 late-capture automated refund retry
paymentSchema.index(
  { reconciliationStatus: 1, updatedAt: 1 },
  { partialFilterExpression: { reconciliationStatus: 'LATE_CAPTURE_REFUND_PENDING' } },
);

export const PaymentModel = model<PaymentAttrs>('Payment', paymentSchema);
