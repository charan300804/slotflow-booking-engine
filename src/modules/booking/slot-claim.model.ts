import { Schema, model, type HydratedDocument, type Types } from 'mongoose';
import { isAlignedTo15MinUtc } from '../../core/time';

export const SLOT_SEGMENT_TYPES = ['BEFORE_BUFFER', 'SERVICE', 'AFTER_BUFFER'] as const;
export type SlotSegmentType = (typeof SLOT_SEGMENT_TYPES)[number];

export const SLOT_CLAIM_STATUSES = ['HELD', 'CONFIRMED', 'RELEASED'] as const;
export type SlotClaimStatus = (typeof SLOT_CLAIM_STATUSES)[number];

export const SLOT_RELEASE_REASONS = [
  'HOLD_EXPIRED',
  'CANCELLED',
  'PAYMENT_FAILED',
  'REFUNDED',
] as const;
export type SlotReleaseReason = (typeof SLOT_RELEASE_REASONS)[number];

export interface SlotClaimAttrs {
  tenantId: Types.ObjectId;
  providerId: Types.ObjectId;
  bookingId: Types.ObjectId;
  slotStartUtc: Date;
  segmentType: SlotSegmentType;
  status: SlotClaimStatus;
  isActive: boolean;
  expiresAt?: Date | null;
  releasedAt?: Date | null;
  releaseReason?: SlotReleaseReason | null;
  createdAt: Date;
  updatedAt: Date;
}

export type SlotClaimDocument = HydratedDocument<SlotClaimAttrs>;

const slotClaimSchema = new Schema<SlotClaimAttrs>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: true,
      immutable: true,
    },
    providerId: {
      type: Schema.Types.ObjectId,
      ref: 'ProviderProfile',
      required: true,
      immutable: true,
    },
    bookingId: {
      type: Schema.Types.ObjectId,
      ref: 'Booking',
      required: true,
      immutable: true,
    },
    slotStartUtc: {
      type: Date,
      required: true,
      validate: {
        validator: (value: Date) => value instanceof Date && isAlignedTo15MinUtc(value),
        message: 'slotStartUtc must be aligned to a 15-minute UTC boundary',
      },
    },
    segmentType: {
      type: String,
      enum: SLOT_SEGMENT_TYPES,
      required: true,
    },
    status: {
      type: String,
      enum: SLOT_CLAIM_STATUSES,
      required: true,
      default: 'HELD',
    },
    isActive: {
      type: Boolean,
      required: true,
      default: true,
    },
    expiresAt: {
      type: Date,
      default: null,
    },
    releasedAt: {
      type: Date,
      default: null,
    },
    releaseReason: {
      type: String,
      enum: [...SLOT_RELEASE_REASONS, null],
      default: null,
    },
  },
  {
    collection: 'slot_claims',
    strict: 'throw',
    timestamps: true,
  },
);

slotClaimSchema.pre('validate', function () {
  this.isActive = this.status === 'HELD' || this.status === 'CONFIRMED';
  if (this.status === 'HELD' && !this.expiresAt) {
    this.invalidate('expiresAt', 'expiresAt is required when SlotClaim status is HELD');
  }
  if (this.status === 'CONFIRMED' || this.status === 'RELEASED') {
    this.expiresAt = null;
  }
});

// 1. Critical partial unique concurrency lock + availability range scan index
slotClaimSchema.index(
  { tenantId: 1, providerId: 1, slotStartUtc: 1 },
  {
    unique: true,
    partialFilterExpression: { isActive: true },
  },
);

// 2. Bulk claim confirmation (HELD -> CONFIRMED) and release (isActive -> false)
slotClaimSchema.index({ bookingId: 1, isActive: 1 });

// 3. Diagnostic / reclamation inspection of expired HELD claims
slotClaimSchema.index(
  { status: 1, expiresAt: 1 },
  {
    partialFilterExpression: { status: 'HELD' },
  },
);

// 4. 90-day archival TTL on already-released claims only (never touches HELD or CONFIRMED)
slotClaimSchema.index(
  { releasedAt: 1 },
  {
    expireAfterSeconds: 7_776_000,
    partialFilterExpression: { isActive: false },
  },
);

export const SlotClaimModel = model<SlotClaimAttrs>('SlotClaim', slotClaimSchema);
