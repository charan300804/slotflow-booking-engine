import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import { asyncHandler, csrfOriginAndTokenMiddleware, validateRequest } from '../../core/http';
import { createRateLimitMiddleware } from '../../core/redis';
import { createAuthController } from './auth.controller';
import { optionalAuth, requireAuth } from './auth.middleware';
import { type IdentityTenantPort, getIdentityTenantPort } from './identity.ports';
import {
  acceptInvitationBodySchema,
  changePasswordBodySchema,
  forgotPasswordBodySchema,
  loginBodySchema,
  registerBodySchema,
  resetPasswordBodySchema,
} from './identity.schema';

function extractAuthStrictKey(req: Request): string {
  const ip = req.ip || 'unknown';
  const body = req.body as { email?: unknown } | undefined;
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const emailHash = email
    ? crypto.createHash('sha256').update(email, 'utf8').digest('hex').slice(0, 16)
    : 'noemail';
  return `${ip}:${emailHash}`;
}

export interface CreateAuthRouterOptions {
  tenantPort?: IdentityTenantPort;
}

export function createAuthRouter(options: CreateAuthRouterOptions = {}): Router {
  const router = Router();
  const controller = createAuthController({
    resolveTenantPort: () => options.tenantPort ?? getIdentityTenantPort(),
  });

  const authStrictLimiter = createRateLimitMiddleware('authStrict', extractAuthStrictKey);
  const authSessionLimiter = createRateLimitMiddleware('authSession', (req) => req.ip || 'unknown');

  router.post(
    '/register',
    authStrictLimiter,
    validateRequest({ body: registerBodySchema }),
    asyncHandler(controller.register),
  );

  router.post(
    '/login',
    authStrictLimiter,
    validateRequest({ body: loginBodySchema }),
    asyncHandler(controller.login),
  );

  router.post(
    '/refresh',
    authSessionLimiter,
    csrfOriginAndTokenMiddleware(),
    asyncHandler(controller.refresh),
  );

  router.get('/csrf', csrfOriginAndTokenMiddleware({ requireToken: false }), (req, res) => {
    controller.getCsrf(req, res);
  });

  router.post(
    '/logout',
    authSessionLimiter,
    csrfOriginAndTokenMiddleware(),
    asyncHandler(controller.logout),
  );

  router.post('/logout-all', requireAuth, asyncHandler(controller.logoutAll));

  router.get('/me', requireAuth, asyncHandler(controller.me));

  router.post(
    '/forgot-password',
    authStrictLimiter,
    validateRequest({ body: forgotPasswordBodySchema }),
    asyncHandler(controller.forgotPassword),
  );

  router.post(
    '/reset-password',
    authStrictLimiter,
    validateRequest({ body: resetPasswordBodySchema }),
    asyncHandler(controller.resetPassword),
  );

  router.post(
    '/change-password',
    requireAuth,
    validateRequest({ body: changePasswordBodySchema }),
    asyncHandler(controller.changePassword),
  );

  router.post(
    '/invitations/accept',
    optionalAuth,
    validateRequest({ body: acceptInvitationBodySchema }),
    asyncHandler(controller.acceptInvitation),
  );

  return router;
}

export const authRouter: Router = createAuthRouter();
