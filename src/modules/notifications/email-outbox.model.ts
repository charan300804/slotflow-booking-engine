import { Schema, model, type HydratedDocument, type Types } from 'mongoose';

export const EMAIL_TEMPLATE_KEYS = [
  'REGISTRATION_CONFIRMATION',
  'BOOKING_HOLD_CREATED',
  'BOOKING_CONFIRMED',
  'BOOKING_CANCELLED',
  'BOOKING_EXPIRED',
  'PAYMENT_FAILED',
  'PROVIDER_BOOKING_NOTIFICATION',
  'BOOKING_REMINDER',
  'REFUND_PROCESSED',
  'LATE_PAYMENT_REFUND_NOTICE',
  'ADMIN_RECONCILIATION_ALERT',
  'USER_INVITATION',
  'PASSWORD_RESET',
] as const;

export type EmailTemplateKey = (typeof EMAIL_TEMPLATE_KEYS)[number];

export const EMAIL_OUTBOX_STATUSES = [
  'PENDING',
  'PROCESSING',
  'SENT',
  'FAILED_DEAD_LETTER',
] as const;

export type EmailOutboxStatus = (typeof EMAIL_OUTBOX_STATUSES)[number];

export const EMAIL_PROVIDERS = ['RESEND', 'BREVO', 'MOCK'] as const;
export type EmailProviderName = (typeof EMAIL_PROVIDERS)[number];

export interface EmailOutboxAttrs {
  tenantId: Types.ObjectId | null;
  bookingId: Types.ObjectId | null;
  userId: Types.ObjectId | null;
  idempotencyKey: string;
  toEmail: string;
  templateKey: EmailTemplateKey;
  subject: string;
  templatePayload: Record<string, unknown>;
  status: EmailOutboxStatus;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: Date;
  lockedUntil: Date | null;
  lockOwner: string | null;
  provider?: EmailProviderName;
  providerMessageId?: string;
  lastError?: string | null;
  sentAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type EmailOutboxDocument = HydratedDocument<EmailOutboxAttrs>;

const emailOutboxSchema = new Schema<EmailOutboxAttrs>(
  {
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
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    idempotencyKey: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    toEmail: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      maxlength: 320,
      match: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
    },
    templateKey: {
      type: String,
      enum: EMAIL_TEMPLATE_KEYS,
      required: true,
    },
    subject: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    templatePayload: {
      type: Schema.Types.Mixed,
      required: true,
      default: {},
    },
    status: {
      type: String,
      enum: EMAIL_OUTBOX_STATUSES,
      required: true,
      default: 'PENDING',
    },
    attempts: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      max: 10,
    },
    maxAttempts: {
      type: Number,
      required: true,
      default: 5,
      min: 1,
      max: 10,
    },
    nextAttemptAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
    lockedUntil: {
      type: Date,
      default: null,
    },
    lockOwner: {
      type: String,
      default: null,
      maxlength: 120,
    },
    provider: {
      type: String,
      enum: EMAIL_PROVIDERS,
    },
    providerMessageId: {
      type: String,
      maxlength: 200,
    },
    lastError: {
      type: String,
      default: null,
      maxlength: 500,
    },
    sentAt: {
      type: Date,
      default: null,
    },
  },
  {
    collection: 'email_outbox',
    strict: 'throw',
    timestamps: true,
  },
);

emailOutboxSchema.index({ idempotencyKey: 1 }, { unique: true });
emailOutboxSchema.index(
  { status: 1, nextAttemptAt: 1 },
  { partialFilterExpression: { status: { $in: ['PENDING', 'PROCESSING'] } } },
);
emailOutboxSchema.index(
  { status: 1, lockedUntil: 1 },
  { partialFilterExpression: { status: 'PROCESSING' } },
);
emailOutboxSchema.index({ tenantId: 1, createdAt: -1 });
// Prune SENT emails after 90 days to bound Atlas M0 storage (retain FAILED_DEAD_LETTER for inspection)
emailOutboxSchema.index(
  { sentAt: 1 },
  { expireAfterSeconds: 7_776_000, partialFilterExpression: { status: 'SENT' } },
);

export const EmailOutboxModel = model<EmailOutboxAttrs>('EmailOutbox', emailOutboxSchema);
