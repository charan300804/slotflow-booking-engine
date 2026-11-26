import { Schema, model, type HydratedDocument, type Types } from 'mongoose';
import { PAYMENT_GATEWAYS, type PaymentGatewayName } from '../tenants/tenant.model';

export const WEBHOOK_PROCESSING_STATUSES = [
  'RECEIVED',
  'PROCESSED',
  'IGNORED_DUPLICATE_OR_STALE',
  'FAILED',
] as const;

export type WebhookProcessingStatus = (typeof WEBHOOK_PROCESSING_STATUSES)[number];

export interface WebhookEventAttrs {
  gateway: PaymentGatewayName;
  eventId: string;
  eventType: string;
  tenantId: Types.ObjectId | null;
  bookingId: Types.ObjectId | null;
  paymentId: Types.ObjectId | null;
  signatureVerified: boolean;
  payloadHash: string;
  processingStatus: WebhookProcessingStatus;
  sanitizedSummary?: Record<string, unknown>;
  errorMessage?: string;
  attempts: number;
  receivedAt: Date;
  processedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type WebhookEventDocument = HydratedDocument<WebhookEventAttrs>;

const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/;

const webhookEventSchema = new Schema<WebhookEventAttrs>(
  {
    gateway: {
      type: String,
      enum: PAYMENT_GATEWAYS,
      required: true,
    },
    eventId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    eventType: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      default: null,
    },
    bookingId: {
      type: Schema.Types.ObjectId,
      ref: 'Booking',
      default: null,
    },
    paymentId: {
      type: Schema.Types.ObjectId,
      ref: 'Payment',
      default: null,
    },
    signatureVerified: {
      type: Boolean,
      required: true,
    },
    payloadHash: {
      type: String,
      required: true,
      match: SHA256_HEX_REGEX,
    },
    processingStatus: {
      type: String,
      enum: WEBHOOK_PROCESSING_STATUSES,
      required: true,
      default: 'RECEIVED',
    },
    sanitizedSummary: {
      type: Schema.Types.Mixed,
    },
    errorMessage: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    attempts: {
      type: Number,
      required: true,
      default: 1,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: 'attempts must be an integer >= 1',
      },
    },
    receivedAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
    processedAt: {
      type: Date,
    },
  },
  {
    collection: 'webhook_events',
    strict: 'throw',
    timestamps: true,
  },
);

// 1. Webhook idempotency lock (rejects duplicate Stripe/Razorpay deliveries)
webhookEventSchema.index({ gateway: 1, eventId: 1 }, { unique: true });

// 2. Dead-letter / failed webhook monitoring
webhookEventSchema.index({ processingStatus: 1, receivedAt: 1 });

// 3. Prune verified processed event logs after 90 days to bound Atlas M0 storage
webhookEventSchema.index(
  { receivedAt: 1 },
  {
    expireAfterSeconds: 7_776_000,
    partialFilterExpression: {
      processingStatus: { $in: ['PROCESSED', 'IGNORED_DUPLICATE_OR_STALE'] },
    },
  },
);

export const WebhookEventModel = model<WebhookEventAttrs>('WebhookEvent', webhookEventSchema);
