import { Schema, model, type HydratedDocument, type Types } from 'mongoose';

export const REFRESH_REVOKED_REASONS = [
  'ROTATED',
  'REUSE_DETECTED',
  'LOGOUT',
  'LOGOUT_ALL',
  'PASSWORD_CHANGED',
  'ADMIN_REVOKED',
] as const;

export type RefreshRevokedReason = (typeof REFRESH_REVOKED_REASONS)[number];

export interface RefreshSessionAttrs {
  userId: Types.ObjectId;
  familyId: string;
  tokenHash: string;
  parentSessionId: Types.ObjectId | null;
  replacedBySessionId: Types.ObjectId | null;
  activeTenantId: Types.ObjectId | null;
  userAgent?: string;
  ipAddress?: string;
  expiresAt: Date;
  ttlCleanupAt: Date;
  revokedAt: Date | null;
  revokedReason: RefreshRevokedReason | null;
  lastUsedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type RefreshSessionDocument = HydratedDocument<RefreshSessionAttrs>;

const refreshSessionSchema = new Schema<RefreshSessionAttrs>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
    familyId: {
      type: String,
      required: true,
      trim: true,
      immutable: true,
      maxlength: 64,
    },
    tokenHash: {
      type: String,
      required: true,
      trim: true,
      match: /^[a-f0-9]{64}$/,
    },
    parentSessionId: {
      type: Schema.Types.ObjectId,
      ref: 'RefreshSession',
      default: null,
    },
    replacedBySessionId: {
      type: Schema.Types.ObjectId,
      ref: 'RefreshSession',
      default: null,
    },
    activeTenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      default: null,
    },
    userAgent: {
      type: String,
      trim: true,
      maxlength: 256,
    },
    ipAddress: {
      type: String,
      trim: true,
      maxlength: 45,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    ttlCleanupAt: {
      type: Date,
      required: true,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
    revokedReason: {
      type: String,
      enum: [...REFRESH_REVOKED_REASONS, null],
      default: null,
    },
    lastUsedAt: {
      type: Date,
      default: null,
    },
  },
  {
    collection: 'refresh_sessions',
    strict: 'throw',
    timestamps: true,
    toJSON: {
      transform(_doc, ret: Record<string, unknown>) {
        delete ret.tokenHash;
        delete ret.__v;
        return ret;
      },
    },
  },
);

refreshSessionSchema.index({ tokenHash: 1 }, { unique: true });
refreshSessionSchema.index({ familyId: 1, revokedAt: 1 });
refreshSessionSchema.index({ userId: 1, revokedAt: 1 });
refreshSessionSchema.index({ ttlCleanupAt: 1 }, { expireAfterSeconds: 0 });

export const RefreshSessionModel = model<RefreshSessionAttrs>(
  'RefreshSession',
  refreshSessionSchema,
);
