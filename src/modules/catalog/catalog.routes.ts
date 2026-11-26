import { Router } from 'express';
import { Types } from 'mongoose';
import { UnauthorizedError } from '../../core/errors';
import {
  asyncHandler,
  getRequestId,
  sendPaginated,
  sendSuccess,
  validateRequest,
} from '../../core/http';
import { createRateLimitMiddleware } from '../../core/redis';
import { requireAuth } from '../identity/auth.middleware';
import {
  requireTenantRole,
  resolvePublicTenantBySlug,
  resolveTenantFromParamsOrHeader,
} from '../tenants/tenant.middleware';
import { publicTenantSlugParamsSchema, tenantIdParamsSchema } from '../tenants/tenants.schema';
import {
  type CreateProviderInput,
  type CreateServiceInput,
  type ListTenantProvidersQuery,
  type ListTenantServicesQuery,
  type PublicListProvidersQuery,
  type PublicListServicesQuery,
  type UpdateProviderInput,
  type UpdateServiceInput,
  createProviderBodySchema,
  createServiceBodySchema,
  listTenantProvidersQuerySchema,
  listTenantServicesQuerySchema,
  providerIdParamsSchema,
  publicListProvidersQuerySchema,
  publicListServicesQuerySchema,
  registerCatalogOpenApi,
  serviceIdParamsSchema,
  updateProviderBodySchema,
  updateServiceBodySchema,
} from './catalog.schema';
import {
  createProvider,
  createService,
  deactivateService,
  listPublicProviders,
  listPublicServices,
  listTenantProviders,
  listTenantServices,
  updateProvider,
  updateService,
} from './catalog.service';

registerCatalogOpenApi();

export function createPublicCatalogRouter(): Router {
  const router = Router();
  const publicReadLimiter = createRateLimitMiddleware('publicRead', (req) => req.ip || 'unknown');

  router.get(
    '/:tenantSlug/services',
    publicReadLimiter,
    validateRequest({
      params: publicTenantSlugParamsSchema,
      query: publicListServicesQuerySchema,
    }),
    resolvePublicTenantBySlug,
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as PublicListServicesQuery;
      const result = await listPublicServices(req.tenant!._id, query);
      sendPaginated(res, result.items, {
        page: result.page,
        limit: result.limit,
        total: result.total,
      });
    }),
  );

  router.get(
    '/:tenantSlug/providers',
    publicReadLimiter,
    validateRequest({
      params: publicTenantSlugParamsSchema,
      query: publicListProvidersQuerySchema,
    }),
    resolvePublicTenantBySlug,
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as PublicListProvidersQuery;
      const result = await listPublicProviders(req.tenant!._id, query);
      sendPaginated(res, result.items, {
        page: result.page,
        limit: result.limit,
        total: result.total,
      });
    }),
  );

  return router;
}

export function createTenantCatalogRouter(): Router {
  const router = Router();

  router.get(
    '/:tenantId/services',
    requireAuth,
    validateRequest({
      params: tenantIdParamsSchema,
      query: listTenantServicesQuerySchema,
    }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN', 'PROVIDER'),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as ListTenantServicesQuery;
      const result = await listTenantServices(req.tenant!._id, query);
      sendPaginated(res, result.items, {
        page: result.page,
        limit: result.limit,
        total: result.total,
      });
    }),
  );

  router.post(
    '/:tenantId/services',
    requireAuth,
    validateRequest({
      params: tenantIdParamsSchema,
      body: createServiceBodySchema,
    }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN'),
    asyncHandler(async (req, res) => {
      if (!req.auth || !req.tenantMembership) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }
      const body = req.body as CreateServiceInput;
      const created = await createService(
        req.tenant!,
        req.auth.userId,
        req.tenantMembership.role,
        body,
        { correlationId: getRequestId(req, res) },
      );
      sendSuccess(res, created, 201);
    }),
  );

  router.patch(
    '/:tenantId/services/:serviceId',
    requireAuth,
    validateRequest({
      params: serviceIdParamsSchema,
      body: updateServiceBodySchema,
    }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN'),
    asyncHandler(async (req, res) => {
      if (!req.auth || !req.tenantMembership) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }
      const body = req.body as UpdateServiceInput;
      const updated = await updateService(
        req.tenant!,
        new Types.ObjectId(String(req.params.serviceId)),
        req.auth.userId,
        req.tenantMembership.role,
        body,
        { correlationId: getRequestId(req, res) },
      );
      sendSuccess(res, updated);
    }),
  );

  router.delete(
    '/:tenantId/services/:serviceId',
    requireAuth,
    validateRequest({ params: serviceIdParamsSchema }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN'),
    asyncHandler(async (req, res) => {
      if (!req.auth || !req.tenantMembership) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }
      const deactivated = await deactivateService(
        req.tenant!,
        new Types.ObjectId(String(req.params.serviceId)),
        req.auth.userId,
        req.tenantMembership.role,
        { correlationId: getRequestId(req, res) },
      );
      sendSuccess(res, deactivated);
    }),
  );

  router.get(
    '/:tenantId/providers',
    requireAuth,
    validateRequest({
      params: tenantIdParamsSchema,
      query: listTenantProvidersQuerySchema,
    }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN', 'PROVIDER'),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as ListTenantProvidersQuery;
      const result = await listTenantProviders(req.tenant!._id, query);
      sendPaginated(res, result.items, {
        page: result.page,
        limit: result.limit,
        total: result.total,
      });
    }),
  );

  router.post(
    '/:tenantId/providers',
    requireAuth,
    validateRequest({
      params: tenantIdParamsSchema,
      body: createProviderBodySchema,
    }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN'),
    asyncHandler(async (req, res) => {
      if (!req.auth || !req.tenantMembership) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }
      const body = req.body as CreateProviderInput;
      const created = await createProvider(
        req.tenant!,
        req.auth.userId,
        req.tenantMembership.role,
        body,
        { correlationId: getRequestId(req, res) },
      );
      sendSuccess(res, created, 201);
    }),
  );

  router.patch(
    '/:tenantId/providers/:providerId',
    requireAuth,
    validateRequest({
      params: providerIdParamsSchema,
      body: updateProviderBodySchema,
    }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN', 'PROVIDER'),
    asyncHandler(async (req, res) => {
      if (!req.auth || !req.tenantMembership) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }
      const body = req.body as UpdateProviderInput;
      const updated = await updateProvider(
        req.tenant!,
        new Types.ObjectId(String(req.params.providerId)),
        req.auth.userId,
        req.tenantMembership.role,
        body,
        { correlationId: getRequestId(req, res) },
      );
      sendSuccess(res, updated);
    }),
  );

  return router;
}

export const publicCatalogRouter = createPublicCatalogRouter();
export const tenantCatalogRouter = createTenantCatalogRouter();
