import crypto from 'node:crypto';
import type { CookieOptions, Request, Response } from 'express';
import { env } from '../../core/env';
import { UnauthorizedError } from '../../core/errors';
import { getRequestId, sendSuccess } from '../../core/http';
import type { IdentityTenantPort } from './identity.ports';
import type {
  AcceptInvitationBodyDto,
  ChangePasswordBodyDto,
  ForgotPasswordBodyDto,
  LoginBodyDto,
  RegisterBodyDto,
  ResetPasswordBodyDto,
} from './identity.schema';
import {
  type RequestMetaContext,
  acceptInvitation,
  changeUserPassword,
  getAuthenticatedProfile,
  loginUser,
  logoutAllSessions,
  logoutSession,
  refreshSession,
  registerUser,
  requestPasswordReset,
  resetPasswordWithToken,
} from './identity.service';

export const REFRESH_COOKIE_NAME = 'rt';
export const CSRF_COOKIE_NAME = 'csrf_token';

function buildRefreshCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAME_SITE,
    path: '/api/v1/auth',
    maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
  };
}

function buildCsrfCookieOptions(): CookieOptions {
  return {
    httpOnly: false,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAME_SITE,
    path: '/',
    maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
    ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
  };
}

export function setRefreshCookie(res: Response, rawRefreshToken: string): void {
  res.cookie(REFRESH_COOKIE_NAME, rawRefreshToken, buildRefreshCookieOptions());
}

export function setCsrfCookie(res: Response, csrfToken: string): void {
  res.cookie(CSRF_COOKIE_NAME, csrfToken, buildCsrfCookieOptions());
}

export function clearAuthCookies(res: Response): void {
  const rtOpts = buildRefreshCookieOptions();
  delete rtOpts.maxAge;
  res.clearCookie(REFRESH_COOKIE_NAME, rtOpts);

  const csrfOpts = buildCsrfCookieOptions();
  delete csrfOpts.maxAge;
  res.clearCookie(CSRF_COOKIE_NAME, csrfOpts);
}

function generateCsrfToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

function getCookieString(req: Request, name: string): string | undefined {
  const cookies = req.cookies as Record<string, unknown> | undefined;
  const val = cookies?.[name];
  return typeof val === 'string' && val.length > 0 ? val : undefined;
}

function buildRequestMetaContext(req: Request, res: Response): RequestMetaContext {
  const originHeader = req.header('origin') ?? req.header('referer');
  return {
    userAgent: req.header('user-agent'),
    ipAddress: req.ip,
    correlationId: getRequestId(req, res),
    originBaseUrl: originHeader,
  };
}

export interface AuthControllerOptions {
  resolveTenantPort?: () => IdentityTenantPort | null;
}

export function createAuthController(options: AuthControllerOptions = {}) {
  const getDeps = () =>
    options.resolveTenantPort ? { tenantPort: options.resolveTenantPort() } : undefined;

  return {
    register: async (req: Request, res: Response): Promise<void> => {
      const body = req.body as RegisterBodyDto;
      const result = await registerUser(body, buildRequestMetaContext(req, res), getDeps());

      setRefreshCookie(res, result.refreshToken);
      setCsrfCookie(res, generateCsrfToken());

      sendSuccess(
        res,
        {
          user: result.user,
          accessToken: result.accessToken,
          memberships: result.memberships,
        },
        201,
      );
    },

    login: async (req: Request, res: Response): Promise<void> => {
      const body = req.body as LoginBodyDto;
      const result = await loginUser(body, buildRequestMetaContext(req, res), getDeps());

      setRefreshCookie(res, result.refreshToken);
      setCsrfCookie(res, generateCsrfToken());

      sendSuccess(res, {
        user: result.user,
        accessToken: result.accessToken,
        memberships: result.memberships,
      });
    },

    refresh: async (req: Request, res: Response): Promise<void> => {
      const rawRefreshToken = getCookieString(req, REFRESH_COOKIE_NAME);
      try {
        const result = await refreshSession({
          rawRefreshToken,
          context: buildRequestMetaContext(req, res),
        });

        setRefreshCookie(res, result.refreshToken);
        const existingCsrf = getCookieString(req, CSRF_COOKIE_NAME);
        if (!existingCsrf) {
          setCsrfCookie(res, generateCsrfToken());
        }

        sendSuccess(res, {
          accessToken: result.accessToken,
        });
      } catch (err) {
        clearAuthCookies(res);
        throw err;
      }
    },

    getCsrf: (req: Request, res: Response): void => {
      const existing = getCookieString(req, CSRF_COOKIE_NAME);
      const csrfToken = existing && existing.length >= 16 ? existing : generateCsrfToken();
      setCsrfCookie(res, csrfToken);
      sendSuccess(res, { csrfToken });
    },

    logout: async (req: Request, res: Response): Promise<void> => {
      const rawRefreshToken = getCookieString(req, REFRESH_COOKIE_NAME);
      await logoutSession(rawRefreshToken);
      clearAuthCookies(res);
      res.status(204).send();
    },

    logoutAll: async (req: Request, res: Response): Promise<void> => {
      if (!req.auth) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }
      await logoutAllSessions({
        userId: req.auth.userId,
        correlationId: getRequestId(req, res),
      });
      clearAuthCookies(res);
      res.status(204).send();
    },

    me: async (req: Request, res: Response): Promise<void> => {
      if (!req.auth) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }
      const profile = await getAuthenticatedProfile(req.auth.userId, getDeps());
      sendSuccess(res, profile);
    },

    forgotPassword: async (req: Request, res: Response): Promise<void> => {
      const body = req.body as ForgotPasswordBodyDto;
      const result = await requestPasswordReset(body, buildRequestMetaContext(req, res));
      sendSuccess(res, result, 202);
    },

    resetPassword: async (req: Request, res: Response): Promise<void> => {
      const body = req.body as ResetPasswordBodyDto;
      const result = await resetPasswordWithToken(body, buildRequestMetaContext(req, res));
      clearAuthCookies(res);
      sendSuccess(res, result);
    },

    changePassword: async (req: Request, res: Response): Promise<void> => {
      if (!req.auth) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }
      const body = req.body as ChangePasswordBodyDto;
      const result = await changeUserPassword(
        req.auth.userId,
        body,
        buildRequestMetaContext(req, res),
      );
      clearAuthCookies(res);
      sendSuccess(res, result);
    },

    acceptInvitation: async (req: Request, res: Response): Promise<void> => {
      const body = req.body as AcceptInvitationBodyDto;
      const result = await acceptInvitation(
        {
          ...body,
          callerUserId: req.auth?.userId,
        },
        buildRequestMetaContext(req, res),
        getDeps(),
      );

      if (result.refreshToken) {
        setRefreshCookie(res, result.refreshToken);
        setCsrfCookie(res, generateCsrfToken());
      }

      sendSuccess(res, {
        user: result.user,
        membership: result.membership,
        memberships: result.memberships,
        ...(result.accessToken ? { accessToken: result.accessToken } : {}),
      });
    },
  };
}
