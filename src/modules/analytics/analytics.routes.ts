import { Router } from 'express';
import { UnauthorizedError } from '../../core/errors';
import { asyncHandler, sendSuccess, validateRequest } from '../../core/http';
import { requireAuth, requirePlatformSuperAdmin } from '../identity/auth.middleware';
import { requireTenantRole, resolveTenantFromParamsOrHeader } from '../tenants/tenant.middleware';
import {
  type PlatformAnalyticsQuery,
  type TenantAnalyticsQuery,
  platformAnalyticsQuerySchema,
  registerAnalyticsOpenApi,
  tenantAnalyticsQuerySchema,
  tenantIdParamsSchema,
} from './analytics.schema';
import { getPlatformAnalytics, getTenantAnalyticsOverview } from './analytics.service';

registerAnalyticsOpenApi();

export function createTenantAnalyticsRouter(): Router {
  const router = Router();

  router.get(
    '/:tenantId/analytics/overview',
    requireAuth,
    validateRequest({ params: tenantIdParamsSchema, query: tenantAnalyticsQuerySchema }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN'),
    asyncHandler(async (req, res) => {
      if (!req.tenant) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Tenant context required');
      }

      const query = req.query as unknown as TenantAnalyticsQuery;
      const result = await getTenantAnalyticsOverview(req.tenant._id, query);
      sendSuccess(res, result);
    }),
  );

  return router;
}

export function createPlatformAnalyticsRouter(): Router {
  const router = Router();

  router.get(
    '/analytics',
    requireAuth,
    requirePlatformSuperAdmin,
    validateRequest({ query: platformAnalyticsQuerySchema }),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as PlatformAnalyticsQuery;
      const result = await getPlatformAnalytics(query);
      sendSuccess(res, result);
    }),
  );

  return router;
}

export const tenantAnalyticsRouter = createTenantAnalyticsRouter();
export const platformAnalyticsRouter = createPlatformAnalyticsRouter();
