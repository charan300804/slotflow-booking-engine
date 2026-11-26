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
import { requireAuth, requirePlatformSuperAdmin } from '../identity/auth.middleware';
import {
  type ListPlatformTenantsQuery,
  type UpdatePlatformTenantStatusInput,
  listPlatformTenantsQuerySchema,
  registerTenantsOpenApi,
  tenantIdParamsSchema,
  updatePlatformTenantStatusBodySchema,
} from './tenants.schema';
import { listAllTenants, updateTenantStatus } from './tenants.service';

registerTenantsOpenApi();

export function createPlatformRouter(): Router {
  const router = Router();

  router.use(requireAuth, requirePlatformSuperAdmin);

  router.get(
    '/tenants',
    validateRequest({ query: listPlatformTenantsQuerySchema }),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as ListPlatformTenantsQuery;
      const result = await listAllTenants(query);
      sendPaginated(res, result.items, {
        page: result.page,
        limit: result.limit,
        total: result.total,
      });
    }),
  );

  router.patch(
    '/tenants/:tenantId/status',
    validateRequest({ params: tenantIdParamsSchema, body: updatePlatformTenantStatusBodySchema }),
    asyncHandler(async (req, res) => {
      if (!req.auth) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }
      const body = req.body as UpdatePlatformTenantStatusInput;
      const tenantId = String(req.params.tenantId);
      const updated = await updateTenantStatus(
        new Types.ObjectId(tenantId),
        req.auth.userId,
        body,
        { correlationId: getRequestId(req, res) },
      );
      sendSuccess(res, updated);
    }),
  );

  return router;
}

export const platformRouter = createPlatformRouter();
