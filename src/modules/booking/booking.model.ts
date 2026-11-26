import { Schema, model, type HydratedDocument, type Types } from 'mongoose';
import { isAlignedTo15MinUtc, isValidIanaZone } from '../../core/time';

export const BOOKING_STATUSES = [
  'PENDING_PAYMENT',
  'CONFIRMED',
  'CANCELLED',
  'EXPIRED',
  'PAYMENT_FAILED',
  'REFUND_PENDING',
  'REFUNDED',
] as const;

export type BookingStatus = (typeof BOOKING_STATUSES)[number];

export const RECONCILIATION_STATUSES = [
  'NONE',
  'LATE_PAYMENT_DETECTED',
  'AUTO_REFUND_INITIATED',
  'RECONCILED_REFUNDED',
  'MANUAL_ACTION_REQUIRED',
] as const;

export type ReconciliationStatus = (typeof RECONCILIATION_STATUSES)[number];

export interface BookingServiceSnapshot {
  name: string;
  durationMinutes: number;
  beforeBufferMinutes: number;
  afterBufferMinutes: number;
  priceMinor: number;
  currency: string;
}

export interface BookingProviderSnapshot {
  displayName: string;
  userId: Types.ObjectId;
}

export interface BookingCustomerSnapshot {
  fullName: string;
  email: string;
}

export interface BookingPricing {
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  refundedMinor: number;
  currency: string;
}

export interface BookingHold {
  expiresAt: Date;
  expiredAt?: Date;
  releasedAt?: Date;
}

export interface BookingCancellation {
  cancelledAt?: Date;
  cancelledByUserId?: Types.ObjectId;
  cancelledByRole?: string;
  reason?: string;
  refundEligible?: boolean;
}

export interface BookingReconciliation {
  status: ReconciliationStatus;
  detectedAt?: Date;
  resolvedAt?: Date;
  notes?: string;
}

export interface BookingAttrs {
  tenantId: Types.ObjectId;
  bookingCode: string;
  providerId: Types.ObjectId;
  serviceId: Types.ObjectId;
  customerId: Types.ObjectId;
  createdByUserId: Types.ObjectId;
  idempotencyKey: string;
  idempotencyRequestHash: string;
  status: BookingStatus;
  serviceStartUtc: Date;
  serviceEndUtc: Date;
  effectiveStartUtc: Date;
  effectiveEndUtc: Date;
  occupiedSlotsUtc: Date[];
  providerTimezone: string;
  tenantTimezone: string;
  serviceSnapshot: BookingServiceSnapshot;
  providerSnapshot: BookingProviderSnapshot;
  customerSnapshot: BookingCustomerSnapshot;
  pricing: BookingPricing;
  hold: BookingHold;
  cancellation?: BookingCancellation;
  reconciliation: BookingReconciliation;
  confirmedAt?: Date;
  reminderSentAt?: Date | null;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

export type BookingDocument = HydratedDocument<BookingAttrs>;

const ISO_CURRENCY_REGEX = /^[A-Z]{3}$/;
const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/;

const serviceSnapshotSchema = new Schema<BookingServiceSnapshot>(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    durationMinutes: {
      type: Number,
      required: true,
      min: 15,
      max: 480,
      validate: {
        validator: (v: number) => Number.isInteger(v) && v % 15 === 0,
        message: 'durationMinutes must be an integer multiple of 15',
      },
    },
    beforeBufferMinutes: {
      type: Number,
      required: true,
      min: 0,
      max: 120,
      validate: {
        validator: (v: number) => Number.isInteger(v) && v % 15 === 0,
        message: 'beforeBufferMinutes must be an integer multiple of 15',
      },
    },
    afterBufferMinutes: {
      type: Number,
      required: true,
      min: 0,
      max: 120,
      validate: {
        validator: (v: number) => Number.isInteger(v) && v % 15 === 0,
        message: 'afterBufferMinutes must be an integer multiple of 15',
      },
    },
    priceMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'priceMinor must be an integer',
      },
    },
    currency: {
      type: String,
      required: true,
      uppercase: true,
      match: ISO_CURRENCY_REGEX,
    },
  },
  { _id: false },
);

const providerSnapshotSchema = new Schema<BookingProviderSnapshot>(
  {
    displayName: { type: String, required: true, trim: true, maxlength: 100 },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { _id: false },
);

const customerSnapshotSchema = new Schema<BookingCustomerSnapshot>(
  {
    fullName: { type: String, required: true, trim: true, maxlength: 100 },
    email: { type: String, required: true, lowercase: true, trim: true, maxlength: 320 },
  },
  { _id: false },
);

const pricingSchema = new Schema<BookingPricing>(
  {
    subtotalMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: { validator: Number.isInteger, message: 'subtotalMinor must be an integer' },
    },
    taxMinor: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: { validator: Number.isInteger, message: 'taxMinor must be an integer' },
    },
    totalMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: { validator: Number.isInteger, message: 'totalMinor must be an integer' },
    },
    refundedMinor: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: { validator: Number.isInteger, message: 'refundedMinor must be an integer' },
    },
    currency: {
      type: String,
      required: true,
      uppercase: true,
      match: ISO_CURRENCY_REGEX,
    },
  },
  { _id: false },
);

const holdSchema = new Schema<BookingHold>(
  {
    expiresAt: { type: Date, required: true },
    expiredAt: { type: Date },
    releasedAt: { type: Date },
  },
  { _id: false },
);

const cancellationSchema = new Schema<BookingCancellation>(
  {
    cancelledAt: { type: Date },
    cancelledByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    cancelledByRole: { type: String, trim: true, maxlength: 40 },
    reason: { type: String, trim: true, maxlength: 500 },
    refundEligible: { type: Boolean },
  },
  { _id: false },
);

const reconciliationSchema = new Schema<BookingReconciliation>(
  {
    status: {
      type: String,
      enum: RECONCILIATION_STATUSES,
      required: true,
      default: 'NONE',
    },
    detectedAt: { type: Date },
    resolvedAt: { type: Date },
    notes: { type: String, trim: true, maxlength: 1000 },
  },
  { _id: false },
);

const bookingSchema = new Schema<BookingAttrs>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: true,
      immutable: true,
    },
    bookingCode: {
      type: String,
      required: true,
      trim: true,
      maxlength: 32,
    },
    providerId: {
      type: Schema.Types.ObjectId,
      ref: 'ProviderProfile',
      required: true,
    },
    serviceId: {
      type: Schema.Types.ObjectId,
      ref: 'Service',
      required: true,
    },
    customerId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    createdByUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
    idempotencyKey: {
      type: String,
      required: true,
      trim: true,
      minlength: 8,
      maxlength: 128,
    },
    idempotencyRequestHash: {
      type: String,
      required: true,
      match: SHA256_HEX_REGEX,
    },
    status: {
      type: String,
      enum: BOOKING_STATUSES,
      required: true,
      default: 'PENDING_PAYMENT',
    },
    serviceStartUtc: {
      type: Date,
      required: true,
      validate: {
        validator: (v: Date) => v instanceof Date && isAlignedTo15MinUtc(v),
        message: 'serviceStartUtc must be aligned to a 15-minute UTC boundary',
      },
    },
    serviceEndUtc: {
      type: Date,
      required: true,
    },
    effectiveStartUtc: {
      type: Date,
      required: true,
    },
    effectiveEndUtc: {
      type: Date,
      required: true,
    },
    occupiedSlotsUtc: {
      type: [Date],
      required: true,
      validate: {
        validator: (arr: Date[]) => Array.isArray(arr) && arr.length > 0,
        message: 'occupiedSlotsUtc must contain at least one 15-minute UTC slot',
      },
    },
    providerTimezone: {
      type: String,
      required: true,
      validate: {
        validator: isValidIanaZone,
        message: 'providerTimezone must be a valid IANA timezone',
      },
    },
    tenantTimezone: {
      type: String,
      required: true,
      validate: {
        validator: isValidIanaZone,
        message: 'tenantTimezone must be a valid IANA timezone',
      },
    },
    serviceSnapshot: {
      type: serviceSnapshotSchema,
      required: true,
    },
    providerSnapshot: {
      type: providerSnapshotSchema,
      required: true,
    },
    customerSnapshot: {
      type: customerSnapshotSchema,
      required: true,
    },
    pricing: {
      type: pricingSchema,
      required: true,
    },
    hold: {
      type: holdSchema,
      required: true,
    },
    cancellation: {
      type: cancellationSchema,
    },
    reconciliation: {
      type: reconciliationSchema,
      required: true,
      default: () => ({ status: 'NONE' }),
    },
    confirmedAt: {
      type: Date,
    },
    reminderSentAt: {
      type: Date,
      default: null,
    },
    notes: {
      type: String,
      trim: true,
      maxlength: 500,
    },
  },
  {
    collection: 'bookings',
    strict: 'throw',
    timestamps: true,
  },
);

// 1. Client retry idempotency & payload hash conflict check
bookingSchema.index({ tenantId: 1, createdByUserId: 1, idempotencyKey: 1 }, { unique: true });

// 2. Support lookup by bookingCode within tenant
bookingSchema.index({ tenantId: 1, bookingCode: 1 }, { unique: true });

// 3. Conversion-rate & booking-volume analytics over [from, to)
bookingSchema.index({ tenantId: 1, createdAt: -1, status: 1 });

// 4. Tenant admin booking list pagination filtered by status
bookingSchema.index({ tenantId: 1, status: 1, createdAt: -1 });

// 5. Provider calendar schedule view & provider-level analytics
bookingSchema.index({ tenantId: 1, providerId: 1, serviceStartUtc: 1, status: 1 });

// 6. Customer "My Bookings" paginated history (IDOR-scoped to customerId)
bookingSchema.index({ tenantId: 1, customerId: 1, createdAt: -1 });

// 7. Hold expiration sweep (tiny partial index on active unpaid holds only)
bookingSchema.index(
  { status: 1, 'hold.expiresAt': 1 },
  { partialFilterExpression: { status: 'PENDING_PAYMENT' } },
);

// 8. Upcoming appointment reminder sweep
bookingSchema.index(
  { status: 1, reminderSentAt: 1, serviceStartUtc: 1 },
  { partialFilterExpression: { status: 'CONFIRMED' } },
);

// 9. Late-payment reconciliation worker sweep & admin alert dashboard
bookingSchema.index(
  { 'reconciliation.status': 1, updatedAt: 1 },
  {
    partialFilterExpression: {
      'reconciliation.status': {
        $in: ['LATE_PAYMENT_DETECTED', 'AUTO_REFUND_INITIATED', 'MANUAL_ACTION_REQUIRED'],
      },
    },
  },
);

export const BookingModel = model<BookingAttrs>('Booking', bookingSchema);
