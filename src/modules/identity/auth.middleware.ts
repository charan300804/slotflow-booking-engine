import type { Request, RequestHandler } from 'express';
import { ForbiddenError, UnauthorizedError } from '../../core/errors';
import { getUserRevokedBeforeMs, verifyAccessToken } from './identity.tokens';
import { type PlatformRole, UserModel } from './user.model';

export interface AuthContext {
  userId: string;
  platformRole: PlatformRole;
  jti: string;
  iat: number;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

function extractBearerToken(req: Request): string | null {
  const header = req.header('authorization');
  if (!header) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1]! : null;
}

export async function verifyAccessTokenAndUser(token: string): Promise<AuthContext> {
  if (!token || token.trim().length === 0) {
    throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Missing access token');
  }

  const decoded = verifyAccessToken(token.trim());
  const [user, revokedBeforeMs] = await Promise.all([
    UserModel.findById(decoded.sub).select('status platformRole passwordChangedAt').lean(),
    getUserRevokedBeforeMs(decoded.sub),
  ]);

  if (!user || user.status !== 'ACTIVE') {
    throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Account is inactive or unavailable');
  }

  const issuedAtMs = decoded.iat * 1000;

  if (user.passwordChangedAt && issuedAtMs < user.passwordChangedAt.getTime()) {
    throw new UnauthorizedError(
      'AUTH_TOKEN_EXPIRED',
      'Access token invalidated by password change',
    );
  }

  if (revokedBeforeMs !== null && issuedAtMs < revokedBeforeMs) {
    throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Access token has been revoked');
  }

  return {
    userId: decoded.sub,
    platformRole: user.platformRole,
    jti: decoded.jti,
    iat: decoded.iat,
  };
}

export async function verifyAccessTokenForSocket(token: string): Promise<AuthContext> {
  return verifyAccessTokenAndUser(token);
}

export const requireAuth: RequestHandler = (req, _res, next) => {
  const token = extractBearerToken(req);
  if (!token) {
    next(new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Missing Bearer access token'));
    return;
  }

  verifyAccessTokenAndUser(token)
    .then((auth) => {
      req.auth = auth;
      next();
    })
    .catch(next);
};

export const optionalAuth: RequestHandler = (req, _res, next) => {
  const header = req.header('authorization');
  if (!header || header.trim().length === 0) {
    next();
    return;
  }

  const token = extractBearerToken(req);
  if (!token) {
    next(new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Malformed Authorization header'));
    return;
  }

  verifyAccessTokenAndUser(token)
    .then((auth) => {
      req.auth = auth;
      next();
    })
    .catch(next);
};

export const requirePlatformSuperAdmin: RequestHandler = (req, _res, next) => {
  if (!req.auth) {
    next(new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required'));
    return;
  }
  if (req.auth.platformRole !== 'PLATFORM_SUPER_ADMIN') {
    next(new ForbiddenError('FORBIDDEN', 'Platform super admin privileges required'));
    return;
  }
  next();
};
