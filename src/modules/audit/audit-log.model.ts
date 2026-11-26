import { Schema, model, type HydratedDocument, type Types } from 'mongoose';

export const AUDIT_ACTOR_ROLES = [
  'PLATFORM_SUPER_ADMIN',
  'TENANT_ADMIN',
  'PROVIDER',
  'CUSTOMER',
  'USER',
  'SYSTEM_WORKER',
  'WEBHOOK',
] as const;

export type AuditActorRole = (typeof AUDIT_ACTOR_ROLES)[number];

export const AUDIT_RESOURCE_TYPES = [
  'Tenant',
  'User',
  'TenantMembership',
  'Service',
  'ProviderProfile',
  'AvailabilityRule',
  'AvailabilityException',
  'SlotClaim',
  'Booking',
  'Payment',
  'WebhookEvent',
  'RefreshSession',
] as const;

export type AuditResourceType = (typeof AUDIT_RESOURCE_TYPES)[number];

export interface AuditLogAttrs {
  tenantId: Types.ObjectId | null;
  actorUserId: Types.ObjectId | null;
  actorRole: AuditActorRole;
  action: string;
  resourceType: AuditResourceType;
  resourceId: string;
  correlationId?: string;
  metadata?: Record<string, unknown>;
  createdAt: Date;
}

export type AuditLogDocument = HydratedDocument<AuditLogAttrs>;

const auditLogSchema = new Schema<AuditLogAttrs>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      default: null,
    },
    actorUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    actorRole: {
      type: String,
      enum: AUDIT_ACTOR_ROLES,
      required: true,
    },
    action: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      maxlength: 120,
    },
    resourceType: {
      type: String,
      enum: AUDIT_RESOURCE_TYPES,
      required: true,
    },
    resourceId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 128,
    },
    correlationId: {
      type: String,
      trim: true,
      maxlength: 128,
    },
    metadata: {
      type: Schema.Types.Mixed,
    },
  },
  {
    collection: 'audit_logs',
    strict: 'throw',
    timestamps: { createdAt: true, updatedAt: false },
  },
);

auditLogSchema.index({ tenantId: 1, createdAt: -1 });
auditLogSchema.index({ tenantId: 1, resourceType: 1, resourceId: 1, createdAt: -1 });
auditLogSchema.index({ actorUserId: 1, createdAt: -1 });
// 180-day archival TTL to respect MongoDB Atlas M0 512 MB cap
auditLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 15_552_000 });

export const AuditLogModel = model<AuditLogAttrs>('AuditLog', auditLogSchema);
