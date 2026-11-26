import { Types } from 'mongoose';
import { isDuplicateKeyError, trusted } from '../../core/db';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../core/errors';
import type { AuditActorRole } from '../audit/audit-log.model';
import { recordAudit } from '../audit/audit.service';
import { TenantMembershipModel } from '../tenants/tenant-membership.model';
import type { TenantContext } from '../tenants/tenant.middleware';
import type {
  CreateProviderInput,
  CreateServiceInput,
  ListTenantProvidersQuery,
  ListTenantServicesQuery,
  PublicListProvidersQuery,
  PublicListServicesQuery,
  UpdateProviderInput,
  UpdateServiceInput,
} from './catalog.schema';
import { type ProviderProfileAttrs, ProviderProfileModel } from './provider-profile.model';
import { type ServiceAttrs, ServiceModel } from './service.model';

export interface ServiceDto {
  _id: string;
  tenantId: string;
  name: string;
  slug: string;
  description?: string;
  category?: string;
  durationMinutes: number;
  beforeBufferMinutes: number;
  afterBufferMinutes: number;
  priceMinor: number;
  currency: string;
  minNoticeMinutes?: number;
  maxAdvanceBookingDays?: number;
  isActive: boolean;
  displayOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderProfileDto {
  _id: string;
  tenantId: string;
  userId: string;
  displayName: string;
  slug: string;
  bio?: string;
  specialty?: string;
  timezone: string;
  serviceIds: string[];
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PaginatedCatalogResult<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
}

export interface CatalogActorOptions {
  correlationId?: string;
}

function toServiceDto(doc: ServiceAttrs & { _id: Types.ObjectId }): ServiceDto {
  return {
    _id: doc._id.toString(),
    tenantId: doc.tenantId.toString(),
    name: doc.name,
    slug: doc.slug,
    ...(doc.description !== undefined ? { description: doc.description } : {}),
    ...(doc.category !== undefined ? { category: doc.category } : {}),
    durationMinutes: doc.durationMinutes,
    beforeBufferMinutes: doc.beforeBufferMinutes,
    afterBufferMinutes: doc.afterBufferMinutes,
    priceMinor: doc.priceMinor,
    currency: doc.currency,
    ...(doc.minNoticeMinutes !== undefined ? { minNoticeMinutes: doc.minNoticeMinutes } : {}),
    ...(doc.maxAdvanceBookingDays !== undefined
      ? { maxAdvanceBookingDays: doc.maxAdvanceBookingDays }
      : {}),
    isActive: doc.isActive,
    displayOrder: doc.displayOrder,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

function toProviderProfileDto(
  doc: ProviderProfileAttrs & { _id: Types.ObjectId },
): ProviderProfileDto {
  return {
    _id: doc._id.toString(),
    tenantId: doc.tenantId.toString(),
    userId: doc.userId.toString(),
    displayName: doc.displayName,
    slug: doc.slug,
    ...(doc.bio !== undefined ? { bio: doc.bio } : {}),
    ...(doc.specialty !== undefined ? { specialty: doc.specialty } : {}),
    timezone: doc.timezone,
    serviceIds: doc.serviceIds.map((id) => id.toString()),
    isActive: doc.isActive,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

function assertCurrencyMatchesTenant(currency: string, tenantCurrency: string): void {
  if (currency !== tenantCurrency) {
    throw new ValidationError(
      `Service currency (${currency}) must match tenant currency (${tenantCurrency})`,
      [{ field: 'currency', issue: `Must equal tenant currency ${tenantCurrency}` }],
    );
  }
}

async function assertActiveTenantMembership(
  tenantId: Types.ObjectId,
  userId: Types.ObjectId,
): Promise<void> {
  const membership = await TenantMembershipModel.findOne({
    tenantId,
    userId,
    status: 'ACTIVE',
  }).lean();

  if (!membership) {
    throw new ValidationError('User must have an active membership in this tenant', [
      { field: 'userId', issue: 'Active TenantMembership required' },
    ]);
  }
}

async function validateTenantServiceIds(
  tenantId: Types.ObjectId,
  rawServiceIds: string[],
): Promise<Types.ObjectId[]> {
  const uniqueIds = Array.from(new Set(rawServiceIds)).map((id) => new Types.ObjectId(id));
  if (uniqueIds.length === 0) {
    return [];
  }

  const count = await ServiceModel.countDocuments({
    _id: trusted({ $in: uniqueIds }),
    tenantId,
  });

  if (count !== uniqueIds.length) {
    throw new ValidationError('One or more serviceIds do not belong to this tenant', [
      { field: 'serviceIds', issue: 'All serviceIds must reference services in the same tenant' },
    ]);
  }

  return uniqueIds;
}

export async function listPublicServices(
  tenantId: Types.ObjectId,
  query: PublicListServicesQuery,
): Promise<PaginatedCatalogResult<ServiceDto>> {
  const filter: Record<string, unknown> = {
    tenantId,
    isActive: true,
    ...(query.category ? { category: query.category } : {}),
  };

  const skip = (query.page - 1) * query.limit;
  const [items, total] = await Promise.all([
    ServiceModel.find(filter)
      .sort({ displayOrder: 1, _id: 1 })
      .skip(skip)
      .limit(query.limit)
      .lean(),
    ServiceModel.countDocuments(filter),
  ]);

  return {
    items: items.map(toServiceDto),
    total,
    page: query.page,
    limit: query.limit,
  };
}

export async function listTenantServices(
  tenantId: Types.ObjectId,
  query: ListTenantServicesQuery,
): Promise<PaginatedCatalogResult<ServiceDto>> {
  const filter: Record<string, unknown> = {
    tenantId,
    ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
  };

  const skip = (query.page - 1) * query.limit;
  const [items, total] = await Promise.all([
    ServiceModel.find(filter)
      .sort({ displayOrder: 1, _id: 1 })
      .skip(skip)
      .limit(query.limit)
      .lean(),
    ServiceModel.countDocuments(filter),
  ]);

  return {
    items: items.map(toServiceDto),
    total,
    page: query.page,
    limit: query.limit,
  };
}

export async function createService(
  tenant: TenantContext,
  actorUserId: string,
  actorRole: AuditActorRole,
  input: CreateServiceInput,
  options: CatalogActorOptions = {},
): Promise<ServiceDto> {
  assertCurrencyMatchesTenant(input.currency, tenant.currency);

  let created: ServiceAttrs & { _id: Types.ObjectId };
  try {
    const doc = await ServiceModel.create({
      tenantId: tenant._id,
      name: input.name,
      slug: input.slug,
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.category !== undefined ? { category: input.category } : {}),
      durationMinutes: input.durationMinutes,
      beforeBufferMinutes: input.beforeBufferMinutes,
      afterBufferMinutes: input.afterBufferMinutes,
      priceMinor: input.priceMinor,
      currency: input.currency,
      ...(input.minNoticeMinutes !== undefined ? { minNoticeMinutes: input.minNoticeMinutes } : {}),
      ...(input.maxAdvanceBookingDays !== undefined
        ? { maxAdvanceBookingDays: input.maxAdvanceBookingDays }
        : {}),
      isActive: input.isActive,
      displayOrder: input.displayOrder,
    });
    created = doc.toObject();
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      throw new ConflictError(
        'DUPLICATE_RESOURCE',
        'A service with this slug already exists in this tenant',
        [{ field: 'slug', issue: 'Slug already in use within tenant' }],
        undefined,
        err,
      );
    }
    throw err;
  }

  await recordAudit({
    tenantId: tenant._id,
    actorUserId,
    actorRole,
    action: 'SERVICE_CREATED',
    resourceType: 'Service',
    resourceId: created._id,
    correlationId: options.correlationId,
    metadata: {
      slug: created.slug,
      durationMinutes: created.durationMinutes,
      priceMinor: created.priceMinor,
      currency: created.currency,
    },
  });

  return toServiceDto(created);
}

export async function updateService(
  tenant: TenantContext,
  serviceId: Types.ObjectId,
  actorUserId: string,
  actorRole: AuditActorRole,
  input: UpdateServiceInput,
  options: CatalogActorOptions = {},
): Promise<ServiceDto> {
  if (input.currency !== undefined) {
    assertCurrencyMatchesTenant(input.currency, tenant.currency);
  }

  const updateSet: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) {
      updateSet[key] = value;
    }
  }

  let updated: (ServiceAttrs & { _id: Types.ObjectId }) | null;
  try {
    updated = await ServiceModel.findOneAndUpdate(
      { _id: serviceId, tenantId: tenant._id },
      { $set: updateSet },
      { new: true, runValidators: true },
    ).lean();
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      throw new ConflictError(
        'DUPLICATE_RESOURCE',
        'A service with this slug already exists in this tenant',
        [{ field: 'slug', issue: 'Slug already in use within tenant' }],
        undefined,
        err,
      );
    }
    throw err;
  }

  if (!updated) {
    throw new NotFoundError('RESOURCE_NOT_FOUND', 'Service not found');
  }

  await recordAudit({
    tenantId: tenant._id,
    actorUserId,
    actorRole,
    action: 'SERVICE_UPDATED',
    resourceType: 'Service',
    resourceId: updated._id,
    correlationId: options.correlationId,
    metadata: {
      updatedFields: Object.keys(updateSet),
    },
  });

  return toServiceDto(updated);
}

export async function deactivateService(
  tenant: TenantContext,
  serviceId: Types.ObjectId,
  actorUserId: string,
  actorRole: AuditActorRole,
  options: CatalogActorOptions = {},
): Promise<ServiceDto> {
  const updated = await ServiceModel.findOneAndUpdate(
    { _id: serviceId, tenantId: tenant._id },
    { $set: { isActive: false } },
    { new: true },
  ).lean();

  if (!updated) {
    throw new NotFoundError('RESOURCE_NOT_FOUND', 'Service not found');
  }

  await recordAudit({
    tenantId: tenant._id,
    actorUserId,
    actorRole,
    action: 'SERVICE_DEACTIVATED',
    resourceType: 'Service',
    resourceId: updated._id,
    correlationId: options.correlationId,
    metadata: {
      slug: updated.slug,
      isActive: false,
    },
  });

  return toServiceDto(updated);
}

export async function listPublicProviders(
  tenantId: Types.ObjectId,
  query: PublicListProvidersQuery,
): Promise<PaginatedCatalogResult<ProviderProfileDto>> {
  const filter: Record<string, unknown> = {
    tenantId,
    isActive: true,
    ...(query.serviceId ? { serviceIds: new Types.ObjectId(query.serviceId) } : {}),
  };

  const skip = (query.page - 1) * query.limit;
  const [items, total] = await Promise.all([
    ProviderProfileModel.find(filter)
      .sort({ displayName: 1, _id: 1 })
      .skip(skip)
      .limit(query.limit)
      .lean(),
    ProviderProfileModel.countDocuments(filter),
  ]);

  return {
    items: items.map(toProviderProfileDto),
    total,
    page: query.page,
    limit: query.limit,
  };
}

export async function listTenantProviders(
  tenantId: Types.ObjectId,
  query: ListTenantProvidersQuery,
): Promise<PaginatedCatalogResult<ProviderProfileDto>> {
  const filter: Record<string, unknown> = {
    tenantId,
    ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
  };

  const skip = (query.page - 1) * query.limit;
  const [items, total] = await Promise.all([
    ProviderProfileModel.find(filter)
      .sort({ displayName: 1, _id: 1 })
      .skip(skip)
      .limit(query.limit)
      .lean(),
    ProviderProfileModel.countDocuments(filter),
  ]);

  return {
    items: items.map(toProviderProfileDto),
    total,
    page: query.page,
    limit: query.limit,
  };
}

export async function createProvider(
  tenant: TenantContext,
  actorUserId: string,
  actorRole: AuditActorRole,
  input: CreateProviderInput,
  options: CatalogActorOptions = {},
): Promise<ProviderProfileDto> {
  const targetUserId = new Types.ObjectId(input.userId);
  await assertActiveTenantMembership(tenant._id, targetUserId);
  const serviceIds = await validateTenantServiceIds(tenant._id, input.serviceIds);

  let created: ProviderProfileAttrs & { _id: Types.ObjectId };
  try {
    const doc = await ProviderProfileModel.create({
      tenantId: tenant._id,
      userId: targetUserId,
      displayName: input.displayName,
      slug: input.slug,
      ...(input.bio !== undefined ? { bio: input.bio } : {}),
      ...(input.specialty !== undefined ? { specialty: input.specialty } : {}),
      timezone: input.timezone ?? tenant.timezone,
      serviceIds,
      isActive: input.isActive,
    });
    created = doc.toObject();
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      throw new ConflictError(
        'DUPLICATE_RESOURCE',
        'A provider profile with this userId or slug already exists in this tenant',
        undefined,
        undefined,
        err,
      );
    }
    throw err;
  }

  await recordAudit({
    tenantId: tenant._id,
    actorUserId,
    actorRole,
    action: 'PROVIDER_PROFILE_CREATED',
    resourceType: 'ProviderProfile',
    resourceId: created._id,
    correlationId: options.correlationId,
    metadata: {
      userId: created.userId.toString(),
      slug: created.slug,
      timezone: created.timezone,
      serviceCount: created.serviceIds.length,
    },
  });

  return toProviderProfileDto(created);
}

export async function updateProvider(
  tenant: TenantContext,
  providerId: Types.ObjectId,
  actorUserId: string,
  actorRole: AuditActorRole,
  input: UpdateProviderInput,
  options: CatalogActorOptions = {},
): Promise<ProviderProfileDto> {
  const existing = await ProviderProfileModel.findOne({
    _id: providerId,
    tenantId: tenant._id,
  }).lean();

  if (!existing) {
    throw new NotFoundError('RESOURCE_NOT_FOUND', 'Provider profile not found');
  }

  if (actorRole !== 'TENANT_ADMIN') {
    if (actorRole !== 'PROVIDER' || !existing.userId.equals(actorUserId)) {
      throw new ForbiddenError('FORBIDDEN', 'You can only update your own provider profile');
    }
    if (
      input.slug !== undefined ||
      input.serviceIds !== undefined ||
      input.isActive !== undefined
    ) {
      throw new ForbiddenError(
        'FORBIDDEN',
        'Providers may only update displayName, bio, specialty, and timezone',
      );
    }
  }

  await assertActiveTenantMembership(tenant._id, existing.userId);

  const updateSet: Record<string, unknown> = {};
  if (input.displayName !== undefined) updateSet.displayName = input.displayName;
  if (input.slug !== undefined) updateSet.slug = input.slug;
  if (input.bio !== undefined) updateSet.bio = input.bio;
  if (input.specialty !== undefined) updateSet.specialty = input.specialty;
  if (input.timezone !== undefined) updateSet.timezone = input.timezone;
  if (input.isActive !== undefined) updateSet.isActive = input.isActive;
  if (input.serviceIds !== undefined) {
    updateSet.serviceIds = await validateTenantServiceIds(tenant._id, input.serviceIds);
  }

  let updated: (ProviderProfileAttrs & { _id: Types.ObjectId }) | null;
  try {
    updated = await ProviderProfileModel.findOneAndUpdate(
      { _id: providerId, tenantId: tenant._id },
      { $set: updateSet },
      { new: true, runValidators: true },
    ).lean();
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      throw new ConflictError(
        'DUPLICATE_RESOURCE',
        'A provider profile with this slug already exists in this tenant',
        [{ field: 'slug', issue: 'Slug already in use within tenant' }],
        undefined,
        err,
      );
    }
    throw err;
  }

  if (!updated) {
    throw new NotFoundError('RESOURCE_NOT_FOUND', 'Provider profile not found');
  }

  await recordAudit({
    tenantId: tenant._id,
    actorUserId,
    actorRole,
    action: 'PROVIDER_PROFILE_UPDATED',
    resourceType: 'ProviderProfile',
    resourceId: updated._id,
    correlationId: options.correlationId,
    metadata: {
      updatedFields: Object.keys(updateSet),
    },
  });

  return toProviderProfileDto(updated);
}
