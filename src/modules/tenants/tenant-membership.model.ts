import { Schema, model, type HydratedDocument, type Types } from 'mongoose';

export const TENANT_ROLES = ['TENANT_ADMIN', 'PROVIDER', 'CUSTOMER'] as const;
export type TenantRole = (typeof TENANT_ROLES)[number];

export const STAFF_INVITE_ROLES = ['TENANT_ADMIN', 'PROVIDER'] as const;
export type StaffInviteRole = (typeof STAFF_INVITE_ROLES)[number];

export const MEMBERSHIP_STATUSES = ['ACTIVE', 'INVITED', 'SUSPENDED'] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

export interface TenantMembershipAttrs {
  tenantId: Types.ObjectId;
  userId: Types.ObjectId;
  role: TenantRole;
  status: MembershipStatus;
  invitedByUserId: Types.ObjectId | null;
  joinedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type TenantMembershipDocument = HydratedDocument<TenantMembershipAttrs>;

const tenantMembershipSchema = new Schema<TenantMembershipAttrs>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: true,
      immutable: true,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
    role: {
      type: String,
      enum: TENANT_ROLES,
      required: true,
    },
    status: {
      type: String,
      enum: MEMBERSHIP_STATUSES,
      required: true,
      default: 'ACTIVE',
    },
    invitedByUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    joinedAt: {
      type: Date,
      default: null,
    },
  },
  {
    collection: 'tenant_memberships',
    strict: 'throw',
    timestamps: true,
  },
);

tenantMembershipSchema.index({ tenantId: 1, userId: 1 }, { unique: true });
tenantMembershipSchema.index({ userId: 1, status: 1 });
tenantMembershipSchema.index({ tenantId: 1, role: 1, status: 1 });

export const TenantMembershipModel = model<TenantMembershipAttrs>(
  'TenantMembership',
  tenantMembershipSchema,
);
