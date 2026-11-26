import type { ClientSession, Types } from 'mongoose';

export type IdentityTenantRole = 'TENANT_ADMIN' | 'PROVIDER' | 'CUSTOMER';
export type IdentityMembershipStatus = 'ACTIVE' | 'INVITED' | 'SUSPENDED';

export interface IdentityMembershipSummary {
  membershipId?: string;
  tenantId: string;
  tenantSlug: string;
  tenantName: string;
  role: IdentityTenantRole;
  status: IdentityMembershipStatus;
}

export interface AcceptInvitedMembershipInput {
  userId: Types.ObjectId | string;
  tenantId: Types.ObjectId | string;
  membershipId: Types.ObjectId | string;
}

export interface IdentityTenantPort {
  joinActiveTenantBySlug(
    userId: Types.ObjectId | string,
    tenantSlug: string,
    session?: ClientSession,
  ): Promise<IdentityMembershipSummary | null>;

  listUserMemberships(userId: Types.ObjectId | string): Promise<IdentityMembershipSummary[]>;

  acceptInvitedMembership(
    input: AcceptInvitedMembershipInput,
    session?: ClientSession,
  ): Promise<IdentityMembershipSummary>;
}

let registeredTenantPort: IdentityTenantPort | null = null;

export function setIdentityTenantPort(port: IdentityTenantPort | null): void {
  registeredTenantPort = port;
}

export function getIdentityTenantPort(): IdentityTenantPort | null {
  return registeredTenantPort;
}
