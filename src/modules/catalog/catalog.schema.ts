import { z } from 'zod';
import { objectIdStringSchema, paginationQuerySchema, registry } from '../../core/http';
import { isValidIanaZone } from '../../core/time';
import { TENANT_CURRENCY_REGEX } from '../tenants/tenant.model';
import { publicTenantSlugParamsSchema, tenantIdParamsSchema } from '../tenants/tenants.schema';
import { PROVIDER_SLUG_REGEX } from './provider-profile.model';
import { SERVICE_SLUG_REGEX } from './service.model';

const serviceSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(SERVICE_SLUG_REGEX, 'Slug must be 2-60 lowercase alphanumeric characters or hyphens');

const providerSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(PROVIDER_SLUG_REGEX, 'Slug must be 2-60 lowercase alphanumeric characters or hyphens');

const ianaTimezoneSchema = z
  .string()
  .trim()
  .refine((zone) => isValidIanaZone(zone), 'Must be a valid IANA timezone identifier');

const currencySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(TENANT_CURRENCY_REGEX, 'Currency must be a 3-letter uppercase ISO 4217 code');

const booleanQuerySchema = z.enum(['true', 'false']).transform((value) => value === 'true');

export const serviceIdParamsSchema = z.object({
  tenantId: objectIdStringSchema,
  serviceId: objectIdStringSchema,
});

export const providerIdParamsSchema = z.object({
  tenantId: objectIdStringSchema,
  providerId: objectIdStringSchema,
});

export const publicListServicesQuerySchema = paginationQuerySchema.extend({
  category: z.string().trim().min(1).max(60).optional(),
});

export const listTenantServicesQuerySchema = paginationQuerySchema.extend({
  isActive: booleanQuerySchema.optional(),
});

export const createServiceBodySchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    slug: serviceSlugSchema,
    description: z.string().trim().max(1000).optional(),
    category: z.string().trim().max(60).optional(),
    durationMinutes: z
      .number()
      .int()
      .min(15)
      .max(480)
      .refine((v) => v % 15 === 0, 'durationMinutes must be a multiple of 15'),
    beforeBufferMinutes: z
      .number()
      .int()
      .min(0)
      .max(120)
      .refine((v) => v % 15 === 0, 'beforeBufferMinutes must be a multiple of 15')
      .default(0),
    afterBufferMinutes: z
      .number()
      .int()
      .min(0)
      .max(120)
      .refine((v) => v % 15 === 0, 'afterBufferMinutes must be a multiple of 15')
      .default(0),
    priceMinor: z.number().int().min(100),
    currency: currencySchema,
    minNoticeMinutes: z.number().int().min(0).max(43_200).optional(),
    maxAdvanceBookingDays: z.number().int().min(1).max(365).optional(),
    isActive: z.boolean().default(true),
    displayOrder: z.number().int().default(0),
  })
  .strict();

export const updateServiceBodySchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    slug: serviceSlugSchema.optional(),
    description: z.string().trim().max(1000).optional(),
    category: z.string().trim().max(60).optional(),
    durationMinutes: z
      .number()
      .int()
      .min(15)
      .max(480)
      .refine((v) => v % 15 === 0, 'durationMinutes must be a multiple of 15')
      .optional(),
    beforeBufferMinutes: z
      .number()
      .int()
      .min(0)
      .max(120)
      .refine((v) => v % 15 === 0, 'beforeBufferMinutes must be a multiple of 15')
      .optional(),
    afterBufferMinutes: z
      .number()
      .int()
      .min(0)
      .max(120)
      .refine((v) => v % 15 === 0, 'afterBufferMinutes must be a multiple of 15')
      .optional(),
    priceMinor: z.number().int().min(100).optional(),
    currency: currencySchema.optional(),
    minNoticeMinutes: z.number().int().min(0).max(43_200).optional(),
    maxAdvanceBookingDays: z.number().int().min(1).max(365).optional(),
    isActive: z.boolean().optional(),
    displayOrder: z.number().int().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, 'At least one updatable field is required');

export const publicListProvidersQuerySchema = paginationQuerySchema.extend({
  serviceId: objectIdStringSchema.optional(),
});

export const listTenantProvidersQuerySchema = paginationQuerySchema.extend({
  isActive: booleanQuerySchema.optional(),
});

export const createProviderBodySchema = z
  .object({
    userId: objectIdStringSchema,
    displayName: z.string().trim().min(2).max(100),
    slug: providerSlugSchema,
    bio: z.string().trim().max(1000).optional(),
    specialty: z.string().trim().max(100).optional(),
    timezone: ianaTimezoneSchema.optional(),
    serviceIds: z.array(objectIdStringSchema).max(100).default([]),
    isActive: z.boolean().default(true),
  })
  .strict();

export const updateProviderBodySchema = z
  .object({
    displayName: z.string().trim().min(2).max(100).optional(),
    slug: providerSlugSchema.optional(),
    bio: z.string().trim().max(1000).optional(),
    specialty: z.string().trim().max(100).optional(),
    timezone: ianaTimezoneSchema.optional(),
    serviceIds: z.array(objectIdStringSchema).max(100).optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, 'At least one updatable field is required');

export type PublicListServicesQuery = z.infer<typeof publicListServicesQuerySchema>;
export type ListTenantServicesQuery = z.infer<typeof listTenantServicesQuerySchema>;
export type CreateServiceInput = z.infer<typeof createServiceBodySchema>;
export type UpdateServiceInput = z.infer<typeof updateServiceBodySchema>;
export type PublicListProvidersQuery = z.infer<typeof publicListProvidersQuerySchema>;
export type ListTenantProvidersQuery = z.infer<typeof listTenantProvidersQuerySchema>;
export type CreateProviderInput = z.infer<typeof createProviderBodySchema>;
export type UpdateProviderInput = z.infer<typeof updateProviderBodySchema>;

let openApiRegistered = false;

export function registerCatalogOpenApi(): void {
  if (openApiRegistered) {
    return;
  }
  openApiRegistered = true;

  const ServiceSchema = registry.register(
    'Service',
    z.object({
      _id: z.string(),
      tenantId: z.string(),
      name: z.string(),
      slug: z.string(),
      description: z.string().optional(),
      category: z.string().optional(),
      durationMinutes: z.number(),
      beforeBufferMinutes: z.number(),
      afterBufferMinutes: z.number(),
      priceMinor: z.number(),
      currency: z.string(),
      minNoticeMinutes: z.number().optional(),
      maxAdvanceBookingDays: z.number().optional(),
      isActive: z.boolean(),
      displayOrder: z.number(),
      createdAt: z.string(),
      updatedAt: z.string(),
    }),
  );

  const ProviderProfileSchema = registry.register(
    'ProviderProfile',
    z.object({
      _id: z.string(),
      tenantId: z.string(),
      userId: z.string(),
      displayName: z.string(),
      slug: z.string(),
      bio: z.string().optional(),
      specialty: z.string().optional(),
      timezone: z.string(),
      serviceIds: z.array(z.string()),
      isActive: z.boolean(),
      createdAt: z.string(),
      updatedAt: z.string(),
    }),
  );

  registry.register('CreateServiceInput', createServiceBodySchema);
  registry.register('UpdateServiceInput', updateServiceBodySchema);
  registry.register('CreateProviderInput', createProviderBodySchema);
  registry.register('UpdateProviderInput', updateProviderBodySchema);

  registry.registerPath({
    method: 'get',
    path: '/t/{tenantSlug}/services',
    tags: ['Public Catalog'],
    summary: 'List active services for a public tenant',
    request: {
      params: publicTenantSlugParamsSchema,
      query: publicListServicesQuerySchema,
    },
    responses: {
      200: {
        description: 'Paginated active services',
        content: {
          'application/json': {
            schema: z.object({
              success: z.literal(true),
              data: z.array(ServiceSchema),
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
    method: 'get',
    path: '/tenants/{tenantId}/services',
    tags: ['Catalog - Services'],
    summary: 'List all tenant services (TENANT_ADMIN | PROVIDER)',
    security: [{ bearerAuth: [] }],
    request: {
      params: tenantIdParamsSchema,
      query: listTenantServicesQuerySchema,
    },
    responses: {
      200: { description: 'Paginated tenant services' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/tenants/{tenantId}/services',
    tags: ['Catalog - Services'],
    summary: 'Create a bookable service (TENANT_ADMIN)',
    security: [{ bearerAuth: [] }],
    request: {
      params: tenantIdParamsSchema,
      body: { content: { 'application/json': { schema: createServiceBodySchema } } },
    },
    responses: {
      201: { description: 'Service created' },
      400: { description: 'Validation error or currency mismatch' },
      409: { description: 'Service slug already exists in tenant' },
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/tenants/{tenantId}/services/{serviceId}',
    tags: ['Catalog - Services'],
    summary: 'Update a service (TENANT_ADMIN)',
    security: [{ bearerAuth: [] }],
    request: {
      params: serviceIdParamsSchema,
      body: { content: { 'application/json': { schema: updateServiceBodySchema } } },
    },
    responses: {
      200: { description: 'Service updated' },
      404: { description: 'Service not found' },
      409: { description: 'Service slug already exists in tenant' },
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/tenants/{tenantId}/services/{serviceId}',
    tags: ['Catalog - Services'],
    summary: 'Soft-deactivate a service (TENANT_ADMIN)',
    security: [{ bearerAuth: [] }],
    request: { params: serviceIdParamsSchema },
    responses: {
      200: { description: 'Service soft-deactivated' },
      404: { description: 'Service not found' },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/t/{tenantSlug}/providers',
    tags: ['Public Catalog'],
    summary: 'List active providers for a public tenant',
    request: {
      params: publicTenantSlugParamsSchema,
      query: publicListProvidersQuerySchema,
    },
    responses: {
      200: {
        description: 'Paginated active providers',
        content: {
          'application/json': {
            schema: z.object({
              success: z.literal(true),
              data: z.array(ProviderProfileSchema),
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
    method: 'get',
    path: '/tenants/{tenantId}/providers',
    tags: ['Catalog - Providers'],
    summary: 'List all tenant provider profiles (TENANT_ADMIN | PROVIDER)',
    security: [{ bearerAuth: [] }],
    request: {
      params: tenantIdParamsSchema,
      query: listTenantProvidersQuerySchema,
    },
    responses: {
      200: { description: 'Paginated provider profiles' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/tenants/{tenantId}/providers',
    tags: ['Catalog - Providers'],
    summary: 'Create a provider profile (TENANT_ADMIN)',
    security: [{ bearerAuth: [] }],
    request: {
      params: tenantIdParamsSchema,
      body: { content: { 'application/json': { schema: createProviderBodySchema } } },
    },
    responses: {
      201: { description: 'Provider profile created' },
      400: { description: 'Invalid user membership or serviceIds' },
      409: { description: 'Provider profile already exists for userId or slug' },
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/tenants/{tenantId}/providers/{providerId}',
    tags: ['Catalog - Providers'],
    summary: 'Update a provider profile (TENANT_ADMIN or owning PROVIDER)',
    security: [{ bearerAuth: [] }],
    request: {
      params: providerIdParamsSchema,
      body: { content: { 'application/json': { schema: updateProviderBodySchema } } },
    },
    responses: {
      200: { description: 'Provider profile updated' },
      403: { description: 'Forbidden' },
      404: { description: 'Provider profile not found' },
      409: { description: 'Provider slug already exists in tenant' },
    },
  });
}

registerCatalogOpenApi();
