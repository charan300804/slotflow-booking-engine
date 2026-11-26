import type { RequestHandler } from 'express';
import { Types } from 'mongoose';
import {
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from '../../core/errors';
import { TenantMembershipModel, type TenantRole } from './tenant-membership.model';
import {
  TENANT_SLUG_REGEX,
  type TenantAttrs,
  type TenantBookingSettings,
  type TenantBranding,
  type TenantCategory,
  TenantModel,
  type TenantPaymentConfig,
  type TenantStatus,
  isReservedTenantSlug,
} from './tenant.model';

export interface TenantContext {
  _id: Types.ObjectId;
  slug: string;
  name: string;
  category: TenantCategory;
  status: TenantStatus;
  timezone: string;
  currency: string;
  bookingSettings: TenantBookingSettings;
  paymentConfig: TenantPaymentConfig;
  branding?: TenantBranding;
}

export interface TenantMembershipContext {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  userId: Types.ObjectId;
  role: TenantRole;
  status: 'ACTIVE';
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      tenant?: TenantContext;
      tenantMembership?: TenantMembershipContext;
    }
  }
}

function toTenantContext(tenant: TenantAttrs & { _id: Types.ObjectId }): TenantContext {
  return {
    _id: tenant._id,
    slug: tenant.slug,
    name: tenant.name,
    category: tenant.category,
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
    ...(tenant.branding ? { branding: tenant.branding } : {}),
  };
}

function singleStringParam(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function validateTenantSlug(rawSlug: string | undefined, field: string): string {
  const normalized = typeof rawSlug === 'string' ? rawSlug.trim().toLowerCase() : '';
  if (!TENANT_SLUG_REGEX.test(normalized) || isReservedTenantSlug(normalized)) {
    throw new ValidationError('Invalid or reserved tenant slug', [
      { field, issue: 'Must be 3-50 lowercase alphanumeric/hyphen chars and not reserved' },
    ]);
  }
  return normalized;
}

export const resolvePublicTenantBySlug: RequestHandler = (req, _res, next) => {
  void (async () => {
    const slug = validateTenantSlug(singleStringParam(req.params.tenantSlug), 'params.tenantSlug');
    const tenant = await TenantModel.findOne({ slug }).lean();

    if (!tenant) {
      throw new NotFoundError('TENANT_NOT_FOUND', 'Tenant workspace not found');
    }
    if (tenant.status !== 'ACTIVE') {
      throw new ForbiddenError('TENANT_SUSPENDED', 'Tenant workspace is currently suspended');
    }

    req.tenant = toTenantContext(tenant);
    next();
  })().catch(next);
};

export const resolveTenantFromParamsOrHeader: RequestHandler = (req, _res, next) => {
  void (async () => {
    const paramTenantId = singleStringParam(req.params.tenantId);
    let tenant: (TenantAttrs & { _id: Types.ObjectId }) | null = null;

    if (req.params.tenantId !== undefined) {
      if (!paramTenantId || !Types.ObjectId.isValid(paramTenantId)) {
        throw new ValidationError('Invalid tenantId path parameter', [
          { field: 'params.tenantId', issue: 'Must be a valid 24-character hex ObjectId' },
        ]);
      }
      tenant = await TenantModel.findById(new Types.ObjectId(paramTenantId)).lean();
    } else {
      const headerTenantId = req.header('x-tenant-id')?.trim();
      const headerTenantSlug = req.header('x-tenant-slug')?.trim();

      if (!headerTenantId && !headerTenantSlug) {
        throw new ValidationError(
          'Tenant identifier is required via X-Tenant-Id or X-Tenant-Slug header',
          [{ field: 'headers', issue: 'Missing X-Tenant-Id or X-Tenant-Slug' }],
        );
      }

      if (headerTenantId && !Types.ObjectId.isValid(headerTenantId)) {
        throw new ValidationError('Invalid X-Tenant-Id header', [
          { field: 'headers.x-tenant-id', issue: 'Must be a valid 24-character hex ObjectId' },
        ]);
      }

      const normalizedHeaderSlug = headerTenantSlug
        ? validateTenantSlug(headerTenantSlug, 'headers.x-tenant-slug')
        : undefined;

      if (headerTenantId) {
        tenant = await TenantModel.findById(new Types.ObjectId(headerTenantId)).lean();
        if (tenant && normalizedHeaderSlug && tenant.slug !== normalizedHeaderSlug) {
          throw new ValidationError('X-Tenant-Id and X-Tenant-Slug refer to different tenants', [
            { field: 'headers.x-tenant-slug', issue: 'Does not match X-Tenant-Id' },
          ]);
        }
      } else if (normalizedHeaderSlug) {
        tenant = await TenantModel.findOne({ slug: normalizedHeaderSlug }).lean();
      }
    }

    if (!tenant) {
      throw new NotFoundError('TENANT_NOT_FOUND', 'Tenant workspace not found');
    }
    if (tenant.status !== 'ACTIVE') {
      throw new ForbiddenError('TENANT_SUSPENDED', 'Tenant workspace is currently suspended');
    }

    req.tenant = toTenantContext(tenant);
    next();
  })().catch(next);
};

export function requireTenantRole(...allowedRoles: TenantRole[]): RequestHandler {
  return (req, _res, next) => {
    void (async () => {
      if (!req.auth) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }
      if (!req.tenant) {
        throw new ValidationError('Tenant context must be resolved before RBAC enforcement');
      }
      if (!Types.ObjectId.isValid(req.auth.userId)) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Invalid authenticated user identifier');
      }

      const userId = new Types.ObjectId(req.auth.userId);
      const membership = await TenantMembershipModel.findOne({
        tenantId: req.tenant._id,
        userId,
        status: 'ACTIVE',
      }).lean();

      if (!membership) {
        throw new ForbiddenError('TENANT_ACCESS_DENIED', 'Active workspace membership is required');
      }

      if (allowedRoles.length > 0 && !allowedRoles.includes(membership.role)) {
        throw new ForbiddenError(
          'FORBIDDEN',
          'You do not have permission to perform this action in this workspace',
        );
      }

      req.tenantMembership = {
        _id: membership._id,
        tenantId: membership.tenantId,
        userId: membership.userId,
        role: membership.role,
        status: 'ACTIVE',
      };
      next();
    })().catch(next);
  };
}
