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
import { listTenantAuditLogs } from '../audit/audit.service';
import { requireAuth } from '../identity/auth.middleware';
import {
  requireTenantRole,
  resolvePublicTenantBySlug,
  resolveTenantFromParamsOrHeader,
} from './tenant.middleware';
import {
  type CreateTenantInput,
  type InviteMemberInput,
  type ListTenantAuditLogsQuery,
  type ListTenantMembersQuery,
  type PublicTenantDiscoveryQuery,
  type UpdateMemberInput,
  type UpdateTenantInput,
  createTenantBodySchema,
  inviteMemberBodySchema,
  listTenantAuditLogsQuerySchema,
  listTenantMembersQuerySchema,
  publicTenantDiscoveryQuerySchema,
  publicTenantSlugParamsSchema,
  registerTenantsOpenApi,
  tenantIdParamsSchema,
  updateMemberBodySchema,
  updateMemberParamsSchema,
  updateTenantBodySchema,
} from './tenants.schema';
import {
  createTenant,
  getPublicTenantBySlug,
  getTenantAdminView,
  inviteMember,
  joinTenantAsCustomer,
  listPublicTenants,
  listTenantMembers,
  updateMember,
  updateTenant,
} from './tenants.service';

registerTenantsOpenApi();

export function createPublicTenantsRouter(): Router {
  const router = Router();
  const publicReadLimiter = createRateLimitMiddleware('publicRead', (req) => req.ip || 'unknown');

  router.get(
    '/',
    publicReadLimiter,
    validateRequest({ query: publicTenantDiscoveryQuerySchema }),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as PublicTenantDiscoveryQuery;
      const result = await listPublicTenants(query);
      sendPaginated(res, result.items, {
        page: result.page,
        limit: result.limit,
        total: result.total,
      });
    }),
  );

  router.get(
    '/:tenantSlug',
    publicReadLimiter,
    validateRequest({ params: publicTenantSlugParamsSchema }),
    resolvePublicTenantBySlug,
    asyncHandler(async (req, res) => {
      const tenant = await getPublicTenantBySlug(req.tenant!.slug);
      sendSuccess(res, tenant);
    }),
  );

  router.post(
    '/:tenantSlug/join',
    requireAuth,
    validateRequest({ params: publicTenantSlugParamsSchema }),
    resolvePublicTenantBySlug,
    asyncHandler(async (req, res) => {
      if (!req.auth) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }
      const result = await joinTenantAsCustomer(req.auth.userId, req.tenant!.slug, {
        correlationId: getRequestId(req, res),
      });
      sendSuccess(
        res,
        { membership: result.membership, tenant: result.tenant },
        result.created ? 201 : 200,
      );
    }),
  );

  return router;
}

export function createTenantsRouter(): Router {
  const router = Router();

  router.post(
    '/',
    requireAuth,
    validateRequest({ body: createTenantBodySchema }),
    asyncHandler(async (req, res) => {
      if (!req.auth) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }
      const body = req.body as CreateTenantInput;
      const created = await createTenant(req.auth.userId, body, {
        correlationId: getRequestId(req, res),
      });
      sendSuccess(res, created, 201);
    }),
  );

  router.get(
    '/:tenantId',
    requireAuth,
    validateRequest({ params: tenantIdParamsSchema }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN'),
    asyncHandler(async (req, res) => {
      const tenant = await getTenantAdminView(req.tenant!._id);
      sendSuccess(res, tenant);
    }),
  );

  router.patch(
    '/:tenantId',
    requireAuth,
    validateRequest({ params: tenantIdParamsSchema, body: updateTenantBodySchema }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN'),
    asyncHandler(async (req, res) => {
      if (!req.auth) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }
      const body = req.body as UpdateTenantInput;
      const updated = await updateTenant(req.tenant!._id, req.auth.userId, body, {
        correlationId: getRequestId(req, res),
      });
      sendSuccess(res, updated);
    }),
  );

  router.get(
    '/:tenantId/members',
    requireAuth,
    validateRequest({ params: tenantIdParamsSchema, query: listTenantMembersQuerySchema }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN'),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as ListTenantMembersQuery;
      const result = await listTenantMembers(req.tenant!._id, query);
      sendPaginated(res, result.items, {
        page: result.page,
        limit: result.limit,
        total: result.total,
      });
    }),
  );

  router.post(
    '/:tenantId/members/invite',
    requireAuth,
    validateRequest({ params: tenantIdParamsSchema, body: inviteMemberBodySchema }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN'),
    asyncHandler(async (req, res) => {
      if (!req.auth) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }
      const body = req.body as InviteMemberInput;
      const invited = await inviteMember(req.tenant!._id, req.auth.userId, body, {
        correlationId: getRequestId(req, res),
        originBaseUrl: req.header('origin') ?? req.header('referer') ?? undefined,
      });
      sendSuccess(res, invited, 201);
    }),
  );

  router.patch(
    '/:tenantId/members/:memberId',
    requireAuth,
    validateRequest({ params: updateMemberParamsSchema, body: updateMemberBodySchema }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN'),
    asyncHandler(async (req, res) => {
      if (!req.auth) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }
      const body = req.body as UpdateMemberInput;
      const memberId = String(req.params.memberId);
      const updated = await updateMember(
        req.tenant!._id,
        new Types.ObjectId(memberId),
        req.auth.userId,
        body,
        { correlationId: getRequestId(req, res) },
      );
      sendSuccess(res, updated);
    }),
  );

  router.get(
    '/:tenantId/audit-logs',
    requireAuth,
    validateRequest({ params: tenantIdParamsSchema, query: listTenantAuditLogsQuerySchema }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN'),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as ListTenantAuditLogsQuery;
      const result = await listTenantAuditLogs(
        req.tenant!._id,
        {
          resourceType: query.resourceType,
          resourceId: query.resourceId,
          action: query.action,
          actorUserId: query.actorUserId,
          fromUtc: query.fromUtc,
          toUtc: query.toUtc,
        },
        { page: query.page, limit: query.limit },
      );
      sendPaginated(res, result.items, {
        page: result.page,
        limit: result.limit,
        total: result.total,
      });
    }),
  );

  return router;
}

export const publicTenantsRouter = createPublicTenantsRouter();
export const tenantsRouter = createTenantsRouter();
