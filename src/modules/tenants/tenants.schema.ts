import { z } from 'zod';
import { objectIdStringSchema, paginationQuerySchema, registry } from '../../core/http';
import { isValidIanaZone } from '../../core/time';
import { AUDIT_RESOURCE_TYPES } from '../audit/audit-log.model';
import {
  HEX_COLOR_REGEX,
  PAYMENT_GATEWAYS,
  TENANT_CATEGORIES,
  TENANT_CURRENCY_REGEX,
  TENANT_SLUG_REGEX,
  TENANT_STATUSES,
  isReservedTenantSlug,
  isValidHttpsUrl,
} from './tenant.model';
import { MEMBERSHIP_STATUSES, STAFF_INVITE_ROLES, TENANT_ROLES } from './tenant-membership.model';

export const tenantSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(TENANT_SLUG_REGEX, 'Slug must be 3-50 lowercase alphanumeric characters or hyphens')
  .refine((slug) => !isReservedTenantSlug(slug), 'Slug uses a reserved route keyword');

const ianaTimezoneSchema = z
  .string()
  .trim()
  .refine((zone) => isValidIanaZone(zone), 'Must be a valid IANA timezone identifier');

const currencySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(TENANT_CURRENCY_REGEX, 'Currency must be a 3-letter uppercase ISO 4217 code');

const httpsUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine((val) => isValidHttpsUrl(val), 'Must be a valid https:// URL');

export const tenantContactSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(320).optional(),
    phone: z
      .string()
      .trim()
      .max(25)
      .regex(/^[0-9+\-()\s]{7,25}$/, 'Invalid phone number format')
      .optional(),
  })
  .strict();

export const tenantAddressSchema = z
  .object({
    line1: z.string().trim().min(1).max(200).optional(),
    city: z.string().trim().min(1).max(100).optional(),
    state: z.string().trim().min(1).max(100).optional(),
    country: z.string().trim().min(1).max(100).optional(),
    postalCode: z.string().trim().min(1).max(30).optional(),
  })
  .strict();

export const tenantBookingSettingsPatchSchema = z
  .object({
    slotStepMinutes: z.literal(15).optional(),
    defaultHoldMinutes: z.number().int().min(5).max(30).optional(),
    minNoticeMinutes: z.number().int().min(0).max(43_200).optional(),
    maxAdvanceBookingDays: z.number().int().min(1).max(365).optional(),
    cancellationWindowMinutes: z.number().int().min(0).max(43_200).optional(),
  })
  .strict();

export const tenantPaymentConfigPatchSchema = z
  .object({
    enabledGateways: z
      .array(z.enum(PAYMENT_GATEWAYS))
      .min(1)
      .max(2)
      .refine(
        (arr) => new Set(arr).size === arr.length,
        'enabledGateways cannot contain duplicates',
      )
      .optional(),
    defaultGateway: z.enum(PAYMENT_GATEWAYS).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (
      val.enabledGateways &&
      val.defaultGateway &&
      !val.enabledGateways.includes(val.defaultGateway)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['defaultGateway'],
        message: 'defaultGateway must be included in enabledGateways',
      });
    }
  });

export const tenantBrandingSchema = z
  .object({
    supportEmail: z.string().trim().toLowerCase().email().max(320).optional(),
    primaryColor: z
      .string()
      .trim()
      .regex(HEX_COLOR_REGEX, 'Must be a #RRGGBB hex color')
      .optional(),
  })
  .strict();

export const publicTenantDiscoveryQuerySchema = paginationQuerySchema.extend({
  category: z.enum(TENANT_CATEGORIES).optional(),
  q: z.string().trim().min(1).max(100).optional(),
});

export const publicTenantSlugParamsSchema = z.object({
  tenantSlug: tenantSlugSchema,
});

export const tenantIdParamsSchema = z.object({
  tenantId: objectIdStringSchema,
});

export const createTenantBodySchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    slug: tenantSlugSchema,
    category: z.enum(TENANT_CATEGORIES).default('OTHER'),
    description: z.string().trim().max(1000).optional(),
    logoUrl: httpsUrlSchema.optional(),
    contact: tenantContactSchema.optional(),
    address: tenantAddressSchema.optional(),
    timezone: ianaTimezoneSchema.default('UTC'),
    currency: currencySchema.default('USD'),
    bookingSettings: tenantBookingSettingsPatchSchema.optional(),
    paymentConfig: tenantPaymentConfigPatchSchema.optional(),
    branding: tenantBrandingSchema.optional(),
  })
  .strict();

export const updateTenantBodySchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    category: z.enum(TENANT_CATEGORIES).optional(),
    description: z.string().trim().max(1000).optional(),
    logoUrl: httpsUrlSchema.optional(),
    contact: tenantContactSchema.optional(),
    address: tenantAddressSchema.optional(),
    timezone: ianaTimezoneSchema.optional(),
    currency: currencySchema.optional(),
    bookingSettings: tenantBookingSettingsPatchSchema.optional(),
    paymentConfig: tenantPaymentConfigPatchSchema.optional(),
    branding: tenantBrandingSchema.optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, 'At least one updatable field is required');

export const listTenantMembersQuerySchema = paginationQuerySchema.extend({
  role: z.enum(TENANT_ROLES).optional(),
  status: z.enum(MEMBERSHIP_STATUSES).optional(),
});

export const inviteMemberBodySchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(320),
    role: z.enum(STAFF_INVITE_ROLES),
    fullName: z.string().trim().min(2).max(100).optional(),
  })
  .strict();

export const updateMemberParamsSchema = z.object({
  tenantId: objectIdStringSchema,
  memberId: objectIdStringSchema,
});

export const updateMemberBodySchema = z
  .object({
    role: z.enum(TENANT_ROLES).optional(),
    status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  })
  .strict()
  .refine(
    (data) => data.role !== undefined || data.status !== undefined,
    'At least one of role or status must be provided',
  );

export const listPlatformTenantsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(TENANT_STATUSES).optional(),
  category: z.enum(TENANT_CATEGORIES).optional(),
  q: z.string().trim().min(1).max(100).optional(),
});

export const updatePlatformTenantStatusBodySchema = z
  .object({
    status: z.enum(TENANT_STATUSES),
    reason: z.string().trim().min(3).max(500),
  })
  .strict();

export const listTenantAuditLogsQuerySchema = paginationQuerySchema.extend({
  resourceType: z.enum(AUDIT_RESOURCE_TYPES).optional(),
  resourceId: z.string().trim().min(1).max(128).optional(),
  action: z.string().trim().min(1).max(120).optional(),
  actorUserId: objectIdStringSchema.optional(),
  fromUtc: z.coerce.date().optional(),
  toUtc: z.coerce.date().optional(),
});

export type PublicTenantDiscoveryQuery = z.infer<typeof publicTenantDiscoveryQuerySchema>;
export type CreateTenantInput = z.infer<typeof createTenantBodySchema>;
export type UpdateTenantInput = z.infer<typeof updateTenantBodySchema>;
export type ListTenantMembersQuery = z.infer<typeof listTenantMembersQuerySchema>;
export type InviteMemberInput = z.infer<typeof inviteMemberBodySchema>;
export type UpdateMemberInput = z.infer<typeof updateMemberBodySchema>;
export type ListPlatformTenantsQuery = z.infer<typeof listPlatformTenantsQuerySchema>;
export type UpdatePlatformTenantStatusInput = z.infer<typeof updatePlatformTenantStatusBodySchema>;
export type ListTenantAuditLogsQuery = z.infer<typeof listTenantAuditLogsQuerySchema>;

let openApiRegistered = false;

export function registerTenantsOpenApi(): void {
  if (openApiRegistered) {
    return;
  }
  openApiRegistered = true;

  const PublicTenantSummarySchema = registry.register(
    'PublicTenantSummary',
    z.object({
      _id: z.string(),
      name: z.string(),
      slug: z.string(),
      category: z.enum(TENANT_CATEGORIES),
      description: z.string().optional(),
      logoUrl: z.string().optional(),
      contact: tenantContactSchema.optional(),
      address: tenantAddressSchema.optional(),
      timezone: z.string(),
      currency: z.string(),
      branding: tenantBrandingSchema.optional(),
      bookingSettings: z.object({
        slotStepMinutes: z.literal(15),
        defaultHoldMinutes: z.number(),
        minNoticeMinutes: z.number(),
        maxAdvanceBookingDays: z.number(),
        cancellationWindowMinutes: z.number(),
      }),
      enabledGateways: z.array(z.enum(PAYMENT_GATEWAYS)),
    }),
  );

  registry.register('CreateTenantInput', createTenantBodySchema);
  registry.register('UpdateTenantInput', updateTenantBodySchema);
  registry.register('InviteMemberInput', inviteMemberBodySchema);
  registry.register('UpdateMemberInput', updateMemberBodySchema);
  registry.register('UpdatePlatformTenantStatusInput', updatePlatformTenantStatusBodySchema);

  registry.registerPath({
    method: 'get',
    path: '/t',
    tags: ['Public Tenants'],
    summary: 'List active tenants for public discovery',
    request: { query: publicTenantDiscoveryQuerySchema },
    responses: {
      200: {
        description: 'Paginated list of public active tenants',
        content: {
          'application/json': {
            schema: z.object({
              success: z.literal(true),
              data: z.array(PublicTenantSummarySchema),
              requestId: z.string(),
            }),
          },
        },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/t/{tenantSlug}',
    tags: ['Public Tenants'],
    summary: 'Get public tenant workspace profile by slug',
    request: { params: publicTenantSlugParamsSchema },
    responses: {
      200: {
        description: 'Public tenant profile',
        content: {
          'application/json': {
            schema: z.object({
              success: z.literal(true),
              data: PublicTenantSummarySchema,
              requestId: z.string(),
            }),
          },
        },
      },
      403: { description: 'Tenant is suspended' },
      404: { description: 'Tenant not found' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/t/{tenantSlug}/join',
    tags: ['Public Tenants'],
    summary: 'Join an active tenant idempotently as CUSTOMER',
    security: [{ bearerAuth: [] }],
    request: { params: publicTenantSlugParamsSchema },
    responses: {
      200: { description: 'Existing active membership returned unchanged' },
      201: { description: 'New CUSTOMER membership created' },
      403: { description: 'Tenant suspended or existing membership suspended' },
      404: { description: 'Tenant not found' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/tenants',
    tags: ['Tenants'],
    summary: 'Create a new tenant workspace and become initial TENANT_ADMIN',
    security: [{ bearerAuth: [] }],
    request: {
      body: {
        content: {
          'application/json': { schema: createTenantBodySchema },
        },
      },
    },
    responses: {
      201: { description: 'Tenant created' },
      409: { description: 'Tenant slug already exists' },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/tenants/{tenantId}',
    tags: ['Tenants'],
    summary: 'Get full tenant configuration (TENANT_ADMIN)',
    security: [{ bearerAuth: [] }],
    request: { params: tenantIdParamsSchema },
    responses: {
      200: { description: 'Tenant admin view' },
      403: { description: 'Forbidden' },
      404: { description: 'Tenant not found' },
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/tenants/{tenantId}',
    tags: ['Tenants'],
    summary: 'Update tenant configuration (TENANT_ADMIN)',
    security: [{ bearerAuth: [] }],
    request: {
      params: tenantIdParamsSchema,
      body: { content: { 'application/json': { schema: updateTenantBodySchema } } },
    },
    responses: {
      200: { description: 'Tenant updated' },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/tenants/{tenantId}/members',
    tags: ['Tenants'],
    summary: 'List tenant members with safe user summaries (TENANT_ADMIN)',
    security: [{ bearerAuth: [] }],
    request: {
      params: tenantIdParamsSchema,
      query: listTenantMembersQuerySchema,
    },
    responses: {
      200: { description: 'Paginated tenant members' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/tenants/{tenantId}/members/invite',
    tags: ['Tenants'],
    summary: 'Invite a TENANT_ADMIN or PROVIDER member',
    security: [{ bearerAuth: [] }],
    request: {
      params: tenantIdParamsSchema,
      body: { content: { 'application/json': { schema: inviteMemberBodySchema } } },
    },
    responses: {
      201: { description: 'Member invited and invitation email queued' },
      409: { description: 'User already active or invited in this tenant' },
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/tenants/{tenantId}/members/{memberId}',
    tags: ['Tenants'],
    summary: 'Update tenant member role or status (TENANT_ADMIN)',
    security: [{ bearerAuth: [] }],
    request: {
      params: updateMemberParamsSchema,
      body: { content: { 'application/json': { schema: updateMemberBodySchema } } },
    },
    responses: {
      200: { description: 'Membership updated' },
      409: { description: 'Cannot demote or suspend the last active TENANT_ADMIN' },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/tenants/{tenantId}/audit-logs',
    tags: ['Tenants'],
    summary: 'List tenant audit logs (TENANT_ADMIN)',
    security: [{ bearerAuth: [] }],
    request: {
      params: tenantIdParamsSchema,
      query: listTenantAuditLogsQuerySchema,
    },
    responses: {
      200: { description: 'Paginated audit logs' },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/platform/tenants',
    tags: ['Platform'],
    summary: 'List all tenants across the platform (PLATFORM_SUPER_ADMIN)',
    security: [{ bearerAuth: [] }],
    request: { query: listPlatformTenantsQuerySchema },
    responses: {
      200: { description: 'Paginated platform tenant directory' },
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/platform/tenants/{tenantId}/status',
    tags: ['Platform'],
    summary: 'Suspend or activate a tenant (PLATFORM_SUPER_ADMIN)',
    security: [{ bearerAuth: [] }],
    request: {
      params: tenantIdParamsSchema,
      body: { content: { 'application/json': { schema: updatePlatformTenantStatusBodySchema } } },
    },
    responses: {
      200: { description: 'Tenant status updated' },
    },
  });
}

registerTenantsOpenApi();
