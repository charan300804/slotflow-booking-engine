import crypto from 'node:crypto';
import { type ClientSession, Types } from 'mongoose';
import { isDuplicateKeyError, runInTransaction, trusted } from '../../core/db';
import { env } from '../../core/env';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  UnauthorizedError,
  ValidationError,
} from '../../core/errors';
import { postCommitBus } from '../../core/post-commit-bus';
import { recordAudit } from '../audit/audit.service';
import type {
  AcceptInvitedMembershipInput,
  IdentityMembershipSummary,
  IdentityTenantPort,
} from '../identity/identity.ports';
import { signInvitationActionToken } from '../identity/identity.tokens';
import { UserModel, type UserStatus } from '../identity/user.model';
import { enqueueEmail } from '../notifications/notifications.service';
import {
  type MembershipStatus,
  type TenantMembershipAttrs,
  TenantMembershipModel,
  type TenantRole,
} from './tenant-membership.model';
import {
  type PaymentGatewayName,
  TENANT_SLUG_REGEX,
  type TenantAddress,
  type TenantAttrs,
  type TenantBookingSettings,
  type TenantBranding,
  type TenantCategory,
  type TenantContact,
  TenantModel,
  type TenantPaymentConfig,
  type TenantStatus,
  isReservedTenantSlug,
} from './tenant.model';
import type {
  CreateTenantInput,
  InviteMemberInput,
  ListPlatformTenantsQuery,
  ListTenantMembersQuery,
  PublicTenantDiscoveryQuery,
  UpdateMemberInput,
  UpdatePlatformTenantStatusInput,
  UpdateTenantInput,
} from './tenants.schema';

export interface PublicTenantDto {
  _id: string;
  name: string;
  slug: string;
  category: TenantCategory;
  description?: string;
  logoUrl?: string;
  contact?: TenantContact;
  address?: TenantAddress;
  timezone: string;
  currency: string;
  branding?: TenantBranding;
  bookingSettings: TenantBookingSettings;
  enabledGateways: PaymentGatewayName[];
}

export interface AdminTenantDto {
  _id: string;
  name: string;
  slug: string;
  category: TenantCategory;
  description?: string;
  logoUrl?: string;
  contact?: TenantContact;
  address?: TenantAddress;
  status: TenantStatus;
  timezone: string;
  currency: string;
  bookingSettings: TenantBookingSettings;
  paymentConfig: TenantPaymentConfig;
  branding?: TenantBranding;
  ownerUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface TenantMembershipDto {
  _id: string;
  tenantId: string;
  userId: string;
  role: TenantRole;
  status: MembershipStatus;
  invitedByUserId: string | null;
  joinedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TenantMemberUserSummary {
  id: string;
  email: string;
  fullName: string;
  phone?: string;
  status: UserStatus;
}

export interface TenantMemberWithUserDto extends TenantMembershipDto {
  user: TenantMemberUserSummary | null;
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
}

export interface ServiceRequestContext {
  correlationId?: string;
  originBaseUrl?: string;
}

type TenantLean = TenantAttrs & { _id: Types.ObjectId };
type MembershipLean = TenantMembershipAttrs & { _id: Types.ObjectId };

function toObjectId(value: Types.ObjectId | string, fieldName = 'id'): Types.ObjectId {
  if (value instanceof Types.ObjectId) {
    return value;
  }
  if (!Types.ObjectId.isValid(value)) {
    throw new ValidationError(`Invalid ${fieldName}`, [
      { field: fieldName, issue: 'Invalid ObjectId' },
    ]);
  }
  return new Types.ObjectId(value);
}

function escapeRegex(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function resolveFrontendBaseUrl(originBaseUrl?: string): string {
  if (originBaseUrl) {
    try {
      const origin = new URL(originBaseUrl).origin;
      if (env.CORS_ORIGINS.includes(origin)) {
        return origin;
      }
    } catch {
      // Fallback to primary configured CORS origin
    }
  }
  return env.CORS_ORIGINS[0] ?? 'http://localhost:5173';
}

function normalizeContact(contact?: TenantContact): TenantContact | undefined {
  if (!contact) return undefined;
  const normalized: TenantContact = {
    ...(contact.email ? { email: contact.email } : {}),
    ...(contact.phone ? { phone: contact.phone } : {}),
  };
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

function normalizeAddress(address?: TenantAddress): TenantAddress | undefined {
  if (!address) return undefined;
  const normalized: TenantAddress = {
    ...(address.line1 ? { line1: address.line1 } : {}),
    ...(address.city ? { city: address.city } : {}),
    ...(address.state ? { state: address.state } : {}),
    ...(address.country ? { country: address.country } : {}),
    ...(address.postalCode ? { postalCode: address.postalCode } : {}),
  };
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

function normalizeBranding(branding?: TenantBranding): TenantBranding | undefined {
  if (!branding) return undefined;
  const normalized: TenantBranding = {
    ...(branding.supportEmail ? { supportEmail: branding.supportEmail } : {}),
    ...(branding.primaryColor ? { primaryColor: branding.primaryColor } : {}),
  };
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

export function toPublicTenantDto(tenant: TenantLean): PublicTenantDto {
  const contact = normalizeContact(tenant.contact);
  const address = normalizeAddress(tenant.address);
  const branding = normalizeBranding(tenant.branding);

  return {
    _id: tenant._id.toString(),
    name: tenant.name,
    slug: tenant.slug,
    category: tenant.category,
    ...(tenant.description ? { description: tenant.description } : {}),
    ...(tenant.logoUrl ? { logoUrl: tenant.logoUrl } : {}),
    ...(contact ? { contact } : {}),
    ...(address ? { address } : {}),
    timezone: tenant.timezone,
    currency: tenant.currency,
    ...(branding ? { branding } : {}),
    bookingSettings: {
      slotStepMinutes: tenant.bookingSettings.slotStepMinutes,
      defaultHoldMinutes: tenant.bookingSettings.defaultHoldMinutes,
      minNoticeMinutes: tenant.bookingSettings.minNoticeMinutes,
      maxAdvanceBookingDays: tenant.bookingSettings.maxAdvanceBookingDays,
      cancellationWindowMinutes: tenant.bookingSettings.cancellationWindowMinutes,
    },
    enabledGateways: [...tenant.paymentConfig.enabledGateways],
  };
}

export function toAdminTenantDto(tenant: TenantLean): AdminTenantDto {
  const contact = normalizeContact(tenant.contact);
  const address = normalizeAddress(tenant.address);
  const branding = normalizeBranding(tenant.branding);

  return {
    _id: tenant._id.toString(),
    name: tenant.name,
    slug: tenant.slug,
    category: tenant.category,
    ...(tenant.description ? { description: tenant.description } : {}),
    ...(tenant.logoUrl ? { logoUrl: tenant.logoUrl } : {}),
    ...(contact ? { contact } : {}),
    ...(address ? { address } : {}),
    status: tenant.status,
    timezone: tenant.timezone,
    currency: tenant.currency,
    bookingSettings: {
      slotStepMinutes: tenant.bookingSettings.slotStepMinutes,
      defaultHoldMinutes: tenant.bookingSettings.defaultHoldMinutes,
      minNoticeMinutes: tenant.bookingSettings.minNoticeMinutes,
      maxAdvanceBookingDays: tenant.bookingSettings.maxAdvanceBookingDays,
      cancellationWindowMinutes: tenant.bookingSettings.cancellationWindowMinutes,
    },
    paymentConfig: {
      enabledGateways: [...tenant.paymentConfig.enabledGateways],
      defaultGateway: tenant.paymentConfig.defaultGateway,
    },
    ...(branding ? { branding } : {}),
    ownerUserId: tenant.ownerUserId.toString(),
    createdAt: tenant.createdAt.toISOString(),
    updatedAt: tenant.updatedAt.toISOString(),
  };
}

export function toMembershipDto(membership: MembershipLean): TenantMembershipDto {
  return {
    _id: membership._id.toString(),
    tenantId: membership.tenantId.toString(),
    userId: membership.userId.toString(),
    role: membership.role,
    status: membership.status,
    invitedByUserId: membership.invitedByUserId ? membership.invitedByUserId.toString() : null,
    joinedAt: membership.joinedAt ? membership.joinedAt.toISOString() : null,
    createdAt: membership.createdAt.toISOString(),
    updatedAt: membership.updatedAt.toISOString(),
  };
}

function buildTenantSearchFilter(
  base: Record<string, unknown>,
  options: { category?: TenantCategory; q?: string },
): Record<string, unknown> {
  const filter: Record<string, unknown> = { ...base };
  if (options.category) {
    filter.category = options.category;
  }
  if (options.q && options.q.trim().length > 0) {
    const regex = new RegExp(escapeRegex(options.q.trim()), 'i');
    filter.$or = [
      { name: trusted({ $regex: regex }) },
      { slug: trusted({ $regex: regex }) },
      { description: trusted({ $regex: regex }) },
    ];
  }
  return filter;
}

export async function listPublicTenants(
  query: PublicTenantDiscoveryQuery,
): Promise<PaginatedResult<PublicTenantDto>> {
  const page = Math.max(1, Math.floor(query.page));
  const limit = Math.min(100, Math.max(1, Math.floor(query.limit)));
  const skip = (page - 1) * limit;

  const filter = buildTenantSearchFilter(
    { status: 'ACTIVE' },
    { category: query.category, q: query.q },
  );

  const [tenants, total] = await Promise.all([
    TenantModel.find(filter).sort({ name: 1, _id: 1 }).skip(skip).limit(limit).lean(),
    TenantModel.countDocuments(filter),
  ]);

  return {
    items: tenants.map((tenant) => toPublicTenantDto(tenant)),
    total,
    page,
    limit,
  };
}

export async function getPublicTenantBySlug(tenantSlug: string): Promise<PublicTenantDto> {
  const normalizedSlug = tenantSlug.trim().toLowerCase();
  if (!TENANT_SLUG_REGEX.test(normalizedSlug) || isReservedTenantSlug(normalizedSlug)) {
    throw new ValidationError('Invalid or reserved tenant slug', [
      { field: 'tenantSlug', issue: 'Invalid or reserved slug' },
    ]);
  }

  const tenant = await TenantModel.findOne({ slug: normalizedSlug }).lean();
  if (!tenant) {
    throw new NotFoundError('TENANT_NOT_FOUND', 'Tenant workspace not found');
  }
  if (tenant.status !== 'ACTIVE') {
    throw new ForbiddenError('TENANT_SUSPENDED', 'Tenant workspace is currently suspended');
  }

  return toPublicTenantDto(tenant);
}

export async function joinTenantAsCustomer(
  userId: Types.ObjectId | string,
  tenantSlug: string,
  context: ServiceRequestContext = {},
): Promise<{
  membership: TenantMembershipDto;
  tenant: PublicTenantDto;
  created: boolean;
}> {
  const uid = toObjectId(userId, 'userId');
  const normalizedSlug = tenantSlug.trim().toLowerCase();

  if (!TENANT_SLUG_REGEX.test(normalizedSlug) || isReservedTenantSlug(normalizedSlug)) {
    throw new ValidationError('Invalid or reserved tenant slug', [
      { field: 'tenantSlug', issue: 'Invalid or reserved slug' },
    ]);
  }

  const [user, tenant] = await Promise.all([
    UserModel.findById(uid).select('status').lean(),
    TenantModel.findOne({ slug: normalizedSlug }).lean(),
  ]);

  if (!user || user.status !== 'ACTIVE') {
    throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Active user account is required');
  }
  if (!tenant) {
    throw new NotFoundError('TENANT_NOT_FOUND', 'Tenant workspace not found');
  }
  if (tenant.status !== 'ACTIVE') {
    throw new ForbiddenError('TENANT_SUSPENDED', 'Tenant workspace is currently suspended');
  }

  const existing = await TenantMembershipModel.findOne({
    tenantId: tenant._id,
    userId: uid,
  }).lean();

  if (existing) {
    if (existing.status === 'SUSPENDED') {
      throw new ForbiddenError(
        'TENANT_ACCESS_DENIED',
        'Your access to this workspace has been suspended',
      );
    }
    if (existing.status === 'INVITED') {
      throw new ConflictError(
        'INVALID_STATE_TRANSITION',
        'Accept your pending staff invitation instead of joining as a customer',
      );
    }
    return {
      membership: toMembershipDto(existing),
      tenant: toPublicTenantDto(tenant),
      created: false,
    };
  }

  const now = new Date();
  try {
    const createdDocs = await TenantMembershipModel.create([
      {
        tenantId: tenant._id,
        userId: uid,
        role: 'CUSTOMER',
        status: 'ACTIVE',
        invitedByUserId: null,
        joinedAt: now,
      },
    ]);
    const membership = createdDocs[0]!;

    await recordAudit({
      tenantId: tenant._id,
      actorUserId: uid,
      actorRole: 'CUSTOMER',
      action: 'MEMBER_JOINED',
      resourceType: 'TenantMembership',
      resourceId: membership._id.toString(),
      correlationId: context.correlationId,
      metadata: { role: 'CUSTOMER', tenantSlug: tenant.slug },
    });

    return {
      membership: toMembershipDto(membership),
      tenant: toPublicTenantDto(tenant),
      created: true,
    };
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      const raced = await TenantMembershipModel.findOne({
        tenantId: tenant._id,
        userId: uid,
      }).lean();
      if (raced) {
        if (raced.status === 'SUSPENDED') {
          throw new ForbiddenError(
            'TENANT_ACCESS_DENIED',
            'Your access to this workspace has been suspended',
          );
        }
        return {
          membership: toMembershipDto(raced),
          tenant: toPublicTenantDto(tenant),
          created: false,
        };
      }
    }
    throw err;
  }
}

export async function createTenant(
  ownerUserId: Types.ObjectId | string,
  dto: CreateTenantInput,
  context: ServiceRequestContext = {},
): Promise<{ tenant: AdminTenantDto; membership: TenantMembershipDto }> {
  const uid = toObjectId(ownerUserId, 'ownerUserId');
  const owner = await UserModel.findById(uid).select('status').lean();
  if (!owner || owner.status !== 'ACTIVE') {
    throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Active user account is required');
  }

  const slug = dto.slug.trim().toLowerCase();
  const enabledGateways: PaymentGatewayName[] = dto.paymentConfig?.enabledGateways
    ? [...dto.paymentConfig.enabledGateways]
    : ['STRIPE', 'RAZORPAY'];
  const defaultGateway: PaymentGatewayName =
    dto.paymentConfig?.defaultGateway ??
    (enabledGateways.includes('STRIPE') ? 'STRIPE' : enabledGateways[0]!);

  if (!enabledGateways.includes(defaultGateway)) {
    throw new ValidationError('paymentConfig.defaultGateway must be in enabledGateways', [
      { field: 'paymentConfig.defaultGateway', issue: 'Must be an enabled gateway' },
    ]);
  }

  const bookingSettings: TenantBookingSettings = {
    slotStepMinutes: 15,
    defaultHoldMinutes: dto.bookingSettings?.defaultHoldMinutes ?? 10,
    minNoticeMinutes: dto.bookingSettings?.minNoticeMinutes ?? 60,
    maxAdvanceBookingDays: dto.bookingSettings?.maxAdvanceBookingDays ?? 60,
    cancellationWindowMinutes: dto.bookingSettings?.cancellationWindowMinutes ?? 120,
  };

  let createdTenant: TenantLean | undefined;
  let createdMembership: MembershipLean | undefined;

  try {
    await runInTransaction(async (session) => {
      const existing = await TenantModel.findOne({ slug }).session(session).select('_id').lean();
      if (existing) {
        throw new ConflictError('DUPLICATE_RESOURCE', 'A tenant with this slug already exists');
      }

      const now = new Date();
      const tenantDocs = await TenantModel.create(
        [
          {
            name: dto.name.trim(),
            slug,
            category: dto.category,
            ...(dto.description ? { description: dto.description.trim() } : {}),
            ...(dto.logoUrl ? { logoUrl: dto.logoUrl.trim() } : {}),
            ...(dto.contact ? { contact: dto.contact } : {}),
            ...(dto.address ? { address: dto.address } : {}),
            status: 'ACTIVE',
            timezone: dto.timezone,
            currency: dto.currency,
            bookingSettings,
            paymentConfig: {
              enabledGateways,
              defaultGateway,
            },
            ...(dto.branding ? { branding: dto.branding } : {}),
            ownerUserId: uid,
          },
        ],
        { session },
      );
      const tenant = tenantDocs[0]!;

      const membershipDocs = await TenantMembershipModel.create(
        [
          {
            tenantId: tenant._id,
            userId: uid,
            role: 'TENANT_ADMIN',
            status: 'ACTIVE',
            invitedByUserId: null,
            joinedAt: now,
          },
        ],
        { session },
      );
      const membership = membershipDocs[0]!;

      await recordAudit(
        {
          tenantId: tenant._id,
          actorUserId: uid,
          actorRole: 'TENANT_ADMIN',
          action: 'TENANT_CREATED',
          resourceType: 'Tenant',
          resourceId: tenant._id.toString(),
          correlationId: context.correlationId,
          metadata: {
            slug: tenant.slug,
            name: tenant.name,
            category: tenant.category,
            currency: tenant.currency,
            timezone: tenant.timezone,
          },
        },
        session,
      );

      createdTenant = tenant;
      createdMembership = membership;
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      throw new ConflictError('DUPLICATE_RESOURCE', 'A tenant with this slug already exists');
    }
    throw err;
  }

  if (!createdTenant || !createdMembership) {
    throw new ServiceUnavailableError('SERVICE_UNAVAILABLE', 'Tenant creation failed');
  }

  return {
    tenant: toAdminTenantDto(createdTenant),
    membership: toMembershipDto(createdMembership),
  };
}

export async function getTenantAdminView(tenantId: Types.ObjectId): Promise<AdminTenantDto> {
  const tenant = await TenantModel.findById(tenantId).lean();
  if (!tenant) {
    throw new NotFoundError('TENANT_NOT_FOUND', 'Tenant workspace not found');
  }
  return toAdminTenantDto(tenant);
}

export async function updateTenant(
  tenantId: Types.ObjectId,
  actorUserId: Types.ObjectId | string,
  dto: UpdateTenantInput,
  context: ServiceRequestContext = {},
): Promise<AdminTenantDto> {
  const uid = toObjectId(actorUserId, 'actorUserId');
  let updatedTenant: TenantLean | undefined;

  await runInTransaction(async (session) => {
    const tenant = await TenantModel.findById(tenantId).session(session);
    if (!tenant) {
      throw new NotFoundError('TENANT_NOT_FOUND', 'Tenant workspace not found');
    }

    if (dto.name !== undefined) tenant.name = dto.name.trim();
    if (dto.category !== undefined) tenant.category = dto.category;
    if (dto.description !== undefined) tenant.description = dto.description.trim();
    if (dto.logoUrl !== undefined) tenant.logoUrl = dto.logoUrl.trim();
    if (dto.timezone !== undefined) tenant.timezone = dto.timezone;
    if (dto.currency !== undefined) tenant.currency = dto.currency;

    if (dto.contact !== undefined) {
      tenant.contact = {
        email: dto.contact.email ?? tenant.contact?.email,
        phone: dto.contact.phone ?? tenant.contact?.phone,
      };
    }

    if (dto.address !== undefined) {
      tenant.address = {
        line1: dto.address.line1 ?? tenant.address?.line1,
        city: dto.address.city ?? tenant.address?.city,
        state: dto.address.state ?? tenant.address?.state,
        country: dto.address.country ?? tenant.address?.country,
        postalCode: dto.address.postalCode ?? tenant.address?.postalCode,
      };
    }

    if (dto.bookingSettings !== undefined) {
      tenant.bookingSettings = {
        slotStepMinutes: 15,
        defaultHoldMinutes:
          dto.bookingSettings.defaultHoldMinutes ?? tenant.bookingSettings.defaultHoldMinutes,
        minNoticeMinutes:
          dto.bookingSettings.minNoticeMinutes ?? tenant.bookingSettings.minNoticeMinutes,
        maxAdvanceBookingDays:
          dto.bookingSettings.maxAdvanceBookingDays ?? tenant.bookingSettings.maxAdvanceBookingDays,
        cancellationWindowMinutes:
          dto.bookingSettings.cancellationWindowMinutes ??
          tenant.bookingSettings.cancellationWindowMinutes,
      };
    }

    if (dto.paymentConfig !== undefined) {
      const nextGateways = dto.paymentConfig.enabledGateways
        ? [...dto.paymentConfig.enabledGateways]
        : [...tenant.paymentConfig.enabledGateways];
      const nextDefault = dto.paymentConfig.defaultGateway ?? tenant.paymentConfig.defaultGateway;

      if (!nextGateways.includes(nextDefault)) {
        throw new ValidationError(
          'paymentConfig.defaultGateway must be included in enabledGateways',
          [
            {
              field: 'paymentConfig.defaultGateway',
              issue: 'Default gateway must be one of enabledGateways',
            },
          ],
        );
      }

      tenant.paymentConfig = {
        enabledGateways: nextGateways,
        defaultGateway: nextDefault,
      };
    }

    if (dto.branding !== undefined) {
      tenant.branding = {
        supportEmail: dto.branding.supportEmail ?? tenant.branding?.supportEmail,
        primaryColor: dto.branding.primaryColor ?? tenant.branding?.primaryColor,
      };
    }

    await tenant.save({ session });

    await recordAudit(
      {
        tenantId,
        actorUserId: uid,
        actorRole: 'TENANT_ADMIN',
        action: 'TENANT_UPDATED',
        resourceType: 'Tenant',
        resourceId: tenantId.toString(),
        correlationId: context.correlationId,
        metadata: { updatedFields: Object.keys(dto) },
      },
      session,
    );

    updatedTenant = tenant;
  });

  if (!updatedTenant) {
    throw new NotFoundError('TENANT_NOT_FOUND', 'Tenant workspace not found');
  }

  return toAdminTenantDto(updatedTenant);
}

export async function listTenantMembers(
  tenantId: Types.ObjectId,
  query: ListTenantMembersQuery,
): Promise<PaginatedResult<TenantMemberWithUserDto>> {
  const page = Math.max(1, Math.floor(query.page));
  const limit = Math.min(100, Math.max(1, Math.floor(query.limit)));
  const skip = (page - 1) * limit;

  const filter: Record<string, unknown> = { tenantId };
  if (query.role) filter.role = query.role;
  if (query.status) filter.status = query.status;

  const [memberships, total] = await Promise.all([
    TenantMembershipModel.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    TenantMembershipModel.countDocuments(filter),
  ]);

  const userIds = memberships.map((m) => m.userId);
  const users =
    userIds.length > 0
      ? await UserModel.find({ _id: trusted({ $in: userIds }) })
          .select('_id email fullName phone status')
          .lean()
      : [];

  const userMap = new Map(users.map((u) => [u._id.toString(), u]));

  const items: TenantMemberWithUserDto[] = memberships.map((m) => {
    const userDoc = userMap.get(m.userId.toString());
    return {
      ...toMembershipDto(m),
      user: userDoc
        ? {
            id: userDoc._id.toString(),
            email: userDoc.email,
            fullName: userDoc.fullName,
            ...(userDoc.phone ? { phone: userDoc.phone } : {}),
            status: userDoc.status,
          }
        : null,
    };
  });

  return { items, total, page, limit };
}

export async function inviteMember(
  tenantId: Types.ObjectId,
  actorUserId: Types.ObjectId | string,
  dto: InviteMemberInput,
  context: ServiceRequestContext = {},
): Promise<{
  membership: TenantMembershipDto;
  user: TenantMemberUserSummary;
  expiresAt: string;
}> {
  const actorId = toObjectId(actorUserId, 'actorUserId');
  const email = dto.email.trim().toLowerCase();
  const baseUrl = resolveFrontendBaseUrl(context.originBaseUrl);

  let invitedMembership: MembershipLean | undefined;
  let invitedUserSummary: TenantMemberUserSummary | undefined;
  let tokenExpiresAt: Date | undefined;

  await runInTransaction(async (session) => {
    const tenant = await TenantModel.findById(tenantId).session(session).lean();
    if (!tenant) {
      throw new NotFoundError('TENANT_NOT_FOUND', 'Tenant workspace not found');
    }
    if (tenant.status !== 'ACTIVE') {
      throw new ForbiddenError('TENANT_SUSPENDED', 'Tenant workspace is currently suspended');
    }

    let user = await UserModel.findOne({ email }).session(session);
    if (!user) {
      const createdUsers = await UserModel.create(
        [
          {
            email,
            fullName: dto.fullName?.trim() || 'Invited User',
            platformRole: 'STANDARD',
            status: 'PENDING_INVITE',
            emailVerified: false,
          },
        ],
        { session },
      );
      user = createdUsers[0]!;
    } else if (user.status === 'SUSPENDED') {
      throw new ForbiddenError('FORBIDDEN', 'Target user account is suspended');
    }

    let membership = await TenantMembershipModel.findOne({
      tenantId,
      userId: user._id,
    }).session(session);

    if (membership) {
      if (membership.status === 'ACTIVE') {
        throw new ConflictError(
          'DUPLICATE_RESOURCE',
          'User is already an active member of this workspace',
        );
      }
      if (membership.status === 'INVITED') {
        throw new ConflictError(
          'DUPLICATE_RESOURCE',
          'User already has a pending invitation for this workspace',
        );
      }
      // Allow re-inviting a previously suspended member
      membership.role = dto.role;
      membership.status = 'INVITED';
      membership.invitedByUserId = actorId;
      membership.joinedAt = null;
      await membership.save({ session });
    } else {
      const createdMemberships = await TenantMembershipModel.create(
        [
          {
            tenantId,
            userId: user._id,
            role: dto.role,
            status: 'INVITED',
            invitedByUserId: actorId,
            joinedAt: null,
          },
        ],
        { session },
      );
      membership = createdMemberships[0]!;
    }

    const signed = signInvitationActionToken({
      userId: user._id,
      tenantId,
      membershipId: membership._id,
    });
    const inviteUrl = `${baseUrl}/accept-invitation?token=${encodeURIComponent(signed.token)}`;

    await enqueueEmail(
      {
        tenantId,
        userId: user._id,
        idempotencyKey: `invite:${membership._id.toString()}:${crypto.randomUUID()}`,
        toEmail: user.email,
        templateKey: 'USER_INVITATION',
        templatePayload: {
          inviteeName: dto.fullName?.trim() || user.fullName,
          tenantName: tenant.name,
          role: dto.role,
          inviteUrl,
          expiresInHours: signed.expiresInHours,
        },
      },
      session,
    );

    await recordAudit(
      {
        tenantId,
        actorUserId: actorId,
        actorRole: 'TENANT_ADMIN',
        action: 'MEMBER_INVITED',
        resourceType: 'TenantMembership',
        resourceId: membership._id.toString(),
        correlationId: context.correlationId,
        metadata: {
          invitedUserId: user._id.toString(),
          role: dto.role,
          userStatus: user.status,
        },
      },
      session,
    );

    invitedMembership = membership;
    invitedUserSummary = {
      id: user._id.toString(),
      email: user.email,
      fullName: user.fullName,
      ...(user.phone ? { phone: user.phone } : {}),
      status: user.status,
    };
    tokenExpiresAt = signed.expiresAt;
  });

  if (!invitedMembership || !invitedUserSummary || !tokenExpiresAt) {
    throw new ServiceUnavailableError('SERVICE_UNAVAILABLE', 'Member invitation failed');
  }

  postCommitBus.publish('email:wakeup', { reason: 'USER_INVITATION' });

  return {
    membership: toMembershipDto(invitedMembership),
    user: invitedUserSummary,
    expiresAt: tokenExpiresAt.toISOString(),
  };
}

export async function updateMember(
  tenantId: Types.ObjectId,
  memberId: Types.ObjectId,
  actorUserId: Types.ObjectId | string,
  dto: UpdateMemberInput,
  context: ServiceRequestContext = {},
): Promise<TenantMembershipDto> {
  const actorId = toObjectId(actorUserId, 'actorUserId');
  let updatedMembership: MembershipLean | undefined;

  await runInTransaction(async (session) => {
    const membership = await TenantMembershipModel.findOne({
      _id: memberId,
      tenantId,
    }).session(session);

    if (!membership) {
      throw new NotFoundError('RESOURCE_NOT_FOUND', 'Tenant membership not found');
    }

    const previousRole = membership.role;
    const previousStatus = membership.status;
    const nextRole = dto.role ?? previousRole;
    const nextStatus = dto.status ?? previousStatus;

    if (previousStatus === 'INVITED' && nextStatus === 'ACTIVE') {
      throw new ConflictError(
        'INVALID_STATE_TRANSITION',
        'Invited memberships must be activated via the invitation acceptance link',
      );
    }

    const wasActiveAdmin = previousRole === 'TENANT_ADMIN' && previousStatus === 'ACTIVE';
    const remainsActiveAdmin = nextRole === 'TENANT_ADMIN' && nextStatus === 'ACTIVE';

    if (wasActiveAdmin && !remainsActiveAdmin) {
      const remainingActiveAdmins = await TenantMembershipModel.countDocuments({
        tenantId,
        role: 'TENANT_ADMIN',
        status: 'ACTIVE',
        _id: trusted({ $ne: membership._id }),
      }).session(session);

      if (remainingActiveAdmins === 0) {
        throw new ConflictError(
          'INVALID_STATE_TRANSITION',
          'Cannot demote or suspend the last active TENANT_ADMIN',
        );
      }
    }

    membership.role = nextRole;
    membership.status = nextStatus;
    if (nextStatus === 'ACTIVE' && !membership.joinedAt) {
      membership.joinedAt = new Date();
    }

    await membership.save({ session });

    const action =
      nextRole !== previousRole && nextStatus === previousStatus
        ? 'MEMBER_ROLE_CHANGED'
        : 'MEMBER_UPDATED';

    await recordAudit(
      {
        tenantId,
        actorUserId: actorId,
        actorRole: 'TENANT_ADMIN',
        action,
        resourceType: 'TenantMembership',
        resourceId: membership._id.toString(),
        correlationId: context.correlationId,
        metadata: {
          targetUserId: membership.userId.toString(),
          previousRole,
          newRole: nextRole,
          previousStatus,
          newStatus: nextStatus,
        },
      },
      session,
    );

    updatedMembership = membership;
  });

  if (!updatedMembership) {
    throw new NotFoundError('RESOURCE_NOT_FOUND', 'Tenant membership not found');
  }

  return toMembershipDto(updatedMembership);
}

export async function listAllTenants(
  query: ListPlatformTenantsQuery,
): Promise<PaginatedResult<AdminTenantDto>> {
  const page = Math.max(1, Math.floor(query.page));
  const limit = Math.min(100, Math.max(1, Math.floor(query.limit)));
  const skip = (page - 1) * limit;

  const base: Record<string, unknown> = {};
  if (query.status) {
    base.status = query.status;
  }

  const filter = buildTenantSearchFilter(base, {
    category: query.category,
    q: query.q,
  });

  const [tenants, total] = await Promise.all([
    TenantModel.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    TenantModel.countDocuments(filter),
  ]);

  return {
    items: tenants.map((t) => toAdminTenantDto(t)),
    total,
    page,
    limit,
  };
}

export async function updateTenantStatus(
  tenantId: Types.ObjectId,
  actorUserId: Types.ObjectId | string,
  dto: UpdatePlatformTenantStatusInput,
  context: ServiceRequestContext = {},
): Promise<AdminTenantDto> {
  const actorId = toObjectId(actorUserId, 'actorUserId');
  let updatedTenant: TenantLean | undefined;

  await runInTransaction(async (session) => {
    const tenant = await TenantModel.findById(tenantId).session(session);
    if (!tenant) {
      throw new NotFoundError('TENANT_NOT_FOUND', 'Tenant workspace not found');
    }

    const previousStatus = tenant.status;
    tenant.status = dto.status;
    await tenant.save({ session });

    await recordAudit(
      {
        tenantId: tenant._id,
        actorUserId: actorId,
        actorRole: 'PLATFORM_SUPER_ADMIN',
        action: dto.status === 'SUSPENDED' ? 'TENANT_SUSPENDED' : 'TENANT_ACTIVATED',
        resourceType: 'Tenant',
        resourceId: tenant._id.toString(),
        correlationId: context.correlationId,
        metadata: {
          previousStatus,
          newStatus: dto.status,
          reason: dto.reason,
        },
      },
      session,
    );

    updatedTenant = tenant;
  });

  if (!updatedTenant) {
    throw new NotFoundError('TENANT_NOT_FOUND', 'Tenant workspace not found');
  }

  return toAdminTenantDto(updatedTenant);
}

function toIdentityMembershipSummary(
  membership: MembershipLean,
  tenant: { _id: Types.ObjectId; slug: string; name: string },
): IdentityMembershipSummary {
  return {
    membershipId: membership._id.toString(),
    tenantId: tenant._id.toString(),
    tenantSlug: tenant.slug,
    tenantName: tenant.name,
    role: membership.role,
    status: membership.status,
  };
}

export function createIdentityTenantPort(): IdentityTenantPort {
  return {
    async joinActiveTenantBySlug(
      userId: Types.ObjectId | string,
      tenantSlug: string,
      session?: ClientSession,
    ): Promise<IdentityMembershipSummary | null> {
      const normalizedSlug = tenantSlug.trim().toLowerCase();
      if (!TENANT_SLUG_REGEX.test(normalizedSlug) || isReservedTenantSlug(normalizedSlug)) {
        return null;
      }

      const tenant = await TenantModel.findOne({ slug: normalizedSlug })
        .session(session ?? null)
        .select('_id slug name status')
        .lean();

      if (!tenant || tenant.status !== 'ACTIVE') {
        return null;
      }

      const uid = toObjectId(userId, 'userId');
      const existing = await TenantMembershipModel.findOne({
        tenantId: tenant._id,
        userId: uid,
      })
        .session(session ?? null)
        .lean();

      if (existing) {
        if (existing.status === 'SUSPENDED') {
          throw new ForbiddenError(
            'TENANT_ACCESS_DENIED',
            'Your access to this workspace has been suspended',
          );
        }
        return toIdentityMembershipSummary(existing, tenant);
      }

      try {
        const docs = await TenantMembershipModel.create(
          [
            {
              tenantId: tenant._id,
              userId: uid,
              role: 'CUSTOMER',
              status: 'ACTIVE',
              invitedByUserId: null,
              joinedAt: new Date(),
            },
          ],
          session ? { session } : undefined,
        );
        return toIdentityMembershipSummary(docs[0]!, tenant);
      } catch (err) {
        if (isDuplicateKeyError(err) && !session) {
          const raced = await TenantMembershipModel.findOne({
            tenantId: tenant._id,
            userId: uid,
          }).lean();
          if (raced) {
            if (raced.status === 'SUSPENDED') {
              throw new ForbiddenError(
                'TENANT_ACCESS_DENIED',
                'Your access to this workspace has been suspended',
              );
            }
            return toIdentityMembershipSummary(raced, tenant);
          }
        }
        throw err;
      }
    },

    async listUserMemberships(
      userId: Types.ObjectId | string,
    ): Promise<IdentityMembershipSummary[]> {
      const uid = toObjectId(userId, 'userId');
      const memberships = await TenantMembershipModel.find({ userId: uid })
        .sort({ createdAt: 1, _id: 1 })
        .lean();

      if (memberships.length === 0) {
        return [];
      }

      const tenantIds = memberships.map((m) => m.tenantId);
      const tenants = await TenantModel.find({ _id: trusted({ $in: tenantIds }) })
        .select('_id slug name')
        .lean();

      const tenantMap = new Map(tenants.map((t) => [t._id.toString(), t]));
      const summaries: IdentityMembershipSummary[] = [];

      for (const m of memberships) {
        const tenant = tenantMap.get(m.tenantId.toString());
        if (tenant) {
          summaries.push(toIdentityMembershipSummary(m, tenant));
        }
      }

      return summaries;
    },

    async acceptInvitedMembership(
      input: AcceptInvitedMembershipInput,
      session?: ClientSession,
    ): Promise<IdentityMembershipSummary> {
      const uid = toObjectId(input.userId, 'userId');
      const tid = toObjectId(input.tenantId, 'tenantId');
      const mid = toObjectId(input.membershipId, 'membershipId');

      const tenant = await TenantModel.findById(tid)
        .session(session ?? null)
        .select('_id slug name status')
        .lean();

      if (!tenant) {
        throw new NotFoundError('TENANT_NOT_FOUND', 'Tenant workspace not found');
      }
      if (tenant.status !== 'ACTIVE') {
        throw new ForbiddenError('TENANT_SUSPENDED', 'Tenant workspace is currently suspended');
      }

      const updated = await TenantMembershipModel.findOneAndUpdate(
        {
          _id: mid,
          tenantId: tid,
          userId: uid,
          status: 'INVITED',
        },
        {
          $set: {
            status: 'ACTIVE',
            joinedAt: new Date(),
          },
        },
        { session, new: true },
      ).lean();

      if (!updated) {
        const existing = await TenantMembershipModel.findOne({
          _id: mid,
          tenantId: tid,
          userId: uid,
        })
          .session(session ?? null)
          .lean();

        if (!existing) {
          throw new NotFoundError('RESOURCE_NOT_FOUND', 'Invitation membership not found');
        }
        if (existing.status === 'ACTIVE') {
          throw new ConflictError(
            'INVALID_STATE_TRANSITION',
            'Invitation has already been accepted',
          );
        }
        throw new ForbiddenError('TENANT_ACCESS_DENIED', 'Membership has been suspended');
      }

      return toIdentityMembershipSummary(updated, tenant);
    },
  };
}
