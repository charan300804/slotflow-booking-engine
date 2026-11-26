import { Router } from 'express';
import { Types } from 'mongoose';
import { UnauthorizedError } from '../../core/errors';
import { asyncHandler, getRequestId, sendSuccess, validateRequest } from '../../core/http';
import { createRateLimitMiddleware } from '../../core/redis';
import { requireAuth } from '../identity/auth.middleware';
import {
  requireTenantRole,
  resolvePublicTenantBySlug,
  resolveTenantFromParamsOrHeader,
} from '../tenants/tenant.middleware';
import {
  assertProviderOwnershipOrAdmin,
  createAvailabilityException,
  deleteAvailabilityException,
  getAvailableSlots,
  listAvailabilityExceptions,
  listAvailabilityRules,
  replaceAvailabilityRules,
} from './availability.engine';
import {
  type CreateAvailabilityExceptionInput,
  type GetAvailabilityExceptionsQuery,
  type GetAvailabilityRulesQuery,
  type PublicAvailabilityQuery,
  type PutAvailabilityRulesInput,
  availabilityExceptionParamsSchema,
  createAvailabilityExceptionBodySchema,
  getAvailabilityExceptionsQuerySchema,
  getAvailabilityRulesQuerySchema,
  providerAvailabilityParamsSchema,
  publicAvailabilityQuerySchema,
  publicAvailabilitySlugParamsSchema,
  putAvailabilityRulesBodySchema,
  registerAvailabilityOpenApi,
} from './availability.schema';

registerAvailabilityOpenApi();

export function createPublicAvailabilityRouter(): Router {
  const router = Router();
  const publicReadLimiter = createRateLimitMiddleware('publicRead', (req) => req.ip || 'unknown');

  router.get(
    '/:tenantSlug/availability',
    publicReadLimiter,
    validateRequest({
      params: publicAvailabilitySlugParamsSchema,
      query: publicAvailabilityQuerySchema,
    }),
    resolvePublicTenantBySlug,
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as PublicAvailabilityQuery;
      const result = await getAvailableSlots({
        tenantId: req.tenant!._id,
        providerId: new Types.ObjectId(query.providerId),
        serviceId: new Types.ObjectId(query.serviceId),
        fromUtc: new Date(query.fromUtc),
        toUtc: new Date(query.toUtc),
      });
      sendSuccess(res, result);
    }),
  );

  return router;
}

export function createTenantAvailabilityRouter(): Router {
  const router = Router();

  router.get(
    '/:tenantId/providers/:providerId/availability-rules',
    requireAuth,
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN', 'PROVIDER'),
    validateRequest({
      params: providerAvailabilityParamsSchema,
      query: getAvailabilityRulesQuerySchema,
    }),
    asyncHandler(async (req, res) => {
      if (!req.auth || !req.tenantMembership) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }
      const tenantId = req.tenant!._id;
      const providerId = new Types.ObjectId(String(req.params.providerId));
      await assertProviderOwnershipOrAdmin(
        tenantId,
        providerId,
        req.auth.userId,
        req.tenantMembership.role,
      );
      const query = req.query as unknown as GetAvailabilityRulesQuery;
      const rules = await listAvailabilityRules(tenantId, providerId, query.serviceId);
      sendSuccess(res, rules);
    }),
  );

  router.put(
    '/:tenantId/providers/:providerId/availability-rules',
    requireAuth,
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN', 'PROVIDER'),
    validateRequest({
      params: providerAvailabilityParamsSchema,
      body: putAvailabilityRulesBodySchema,
    }),
    asyncHandler(async (req, res) => {
      if (!req.auth || !req.tenantMembership) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }
      const tenantId = req.tenant!._id;
      const providerId = new Types.ObjectId(String(req.params.providerId));
      await assertProviderOwnershipOrAdmin(
        tenantId,
        providerId,
        req.auth.userId,
        req.tenantMembership.role,
      );
      const body = req.body as PutAvailabilityRulesInput;
      const rules = await replaceAvailabilityRules(tenantId, providerId, body, {
        actorUserId: new Types.ObjectId(req.auth.userId),
        actorRole: req.tenantMembership.role,
        correlationId: getRequestId(req, res),
      });
      sendSuccess(res, rules);
    }),
  );

  router.get(
    '/:tenantId/providers/:providerId/availability-exceptions',
    requireAuth,
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN', 'PROVIDER'),
    validateRequest({
      params: providerAvailabilityParamsSchema,
      query: getAvailabilityExceptionsQuerySchema,
    }),
    asyncHandler(async (req, res) => {
      if (!req.auth || !req.tenantMembership) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }
      const tenantId = req.tenant!._id;
      const providerId = new Types.ObjectId(String(req.params.providerId));
      await assertProviderOwnershipOrAdmin(
        tenantId,
        providerId,
        req.auth.userId,
        req.tenantMembership.role,
      );
      const query = req.query as unknown as GetAvailabilityExceptionsQuery;
      const exceptions = await listAvailabilityExceptions(tenantId, providerId, query);
      sendSuccess(res, exceptions);
    }),
  );

  router.post(
    '/:tenantId/providers/:providerId/availability-exceptions',
    requireAuth,
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN', 'PROVIDER'),
    validateRequest({
      params: providerAvailabilityParamsSchema,
      body: createAvailabilityExceptionBodySchema,
    }),
    asyncHandler(async (req, res) => {
      if (!req.auth || !req.tenantMembership) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }
      const tenantId = req.tenant!._id;
      const providerId = new Types.ObjectId(String(req.params.providerId));
      await assertProviderOwnershipOrAdmin(
        tenantId,
        providerId,
        req.auth.userId,
        req.tenantMembership.role,
      );
      const body = req.body as CreateAvailabilityExceptionInput;
      const created = await createAvailabilityException(tenantId, providerId, body, {
        actorUserId: new Types.ObjectId(req.auth.userId),
        actorRole: req.tenantMembership.role,
        correlationId: getRequestId(req, res),
      });
      sendSuccess(res, created, 201);
    }),
  );

  router.delete(
    '/:tenantId/providers/:providerId/availability-exceptions/:exceptionId',
    requireAuth,
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN', 'PROVIDER'),
    validateRequest({
      params: availabilityExceptionParamsSchema,
    }),
    asyncHandler(async (req, res) => {
      if (!req.auth || !req.tenantMembership) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }
      const tenantId = req.tenant!._id;
      const providerId = new Types.ObjectId(String(req.params.providerId));
      const exceptionId = new Types.ObjectId(String(req.params.exceptionId));
      await assertProviderOwnershipOrAdmin(
        tenantId,
        providerId,
        req.auth.userId,
        req.tenantMembership.role,
      );
      await deleteAvailabilityException(tenantId, providerId, exceptionId, {
        actorUserId: new Types.ObjectId(req.auth.userId),
        actorRole: req.tenantMembership.role,
        correlationId: getRequestId(req, res),
      });
      res.status(204).send();
    }),
  );

  return router;
}

export const publicAvailabilityRouter = createPublicAvailabilityRouter();
export const tenantAvailabilityRouter = createTenantAvailabilityRouter();
