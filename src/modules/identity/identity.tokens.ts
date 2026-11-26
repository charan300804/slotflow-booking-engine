import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { Types } from 'mongoose';
import { env } from '../../core/env';
import { UnauthorizedError, ValidationError } from '../../core/errors';
import { getRateLimitStore } from '../../core/redis';
import { PLATFORM_ROLES, type PlatformRole } from './user.model';

export const ACCESS_TOKEN_ALGORITHM = 'HS256' as const;
export const PASSWORD_RESET_TTL_MINUTES = 15;
export const USER_INVITATION_TTL_HOURS = 72;

export interface AccessTokenPayload {
  sub: string;
  pr: PlatformRole;
  jti: string;
  iat: number;
  exp: number;
}

export interface PasswordResetActionPayload {
  sub: string;
  purpose: 'PASSWORD_RESET';
  pwdAt: number;
  jti: string;
  iat: number;
  exp: number;
}

export interface UserInvitationActionPayload {
  sub: string;
  tenantId: string;
  membershipId: string;
  purpose: 'USER_INVITATION';
  jti: string;
  iat: number;
  exp: number;
}

export interface SignedActionToken {
  token: string;
  expiresAt: Date;
}

const DURATION_PATTERN = /^(\d+)\s*(s|m|h|d)$/i;

export function parseDurationSeconds(raw: string, fallbackSeconds = 900): number {
  const match = DURATION_PATTERN.exec(raw.trim());
  if (!match) {
    return fallbackSeconds;
  }
  const value = Number(match[1]);
  const unit = match[2]!.toLowerCase();
  const multiplier = unit === 's' ? 1 : unit === 'm' ? 60 : unit === 'h' ? 3600 : 86_400;
  return Math.max(1, value * multiplier);
}

export function getAccessTokenTtlSeconds(): number {
  return parseDurationSeconds(env.JWT_ACCESS_EXPIRES_IN, 900);
}

const MAX_REVOKED_BEFORE_ENTRIES = 10_000;
const localRevokedBeforeMap = new Map<string, { revokedBeforeMs: number; expiresAtMs: number }>();

function revokedBeforeCacheKey(userId: string): string {
  return `user:revoked_before:${userId}`;
}

export function getMonotonicCutoffMs(
  userId: string,
  previousDates: Array<Date | undefined>,
): number {
  const nowMs = Date.now();
  const localCutoff = localRevokedBeforeMap.get(userId)?.revokedBeforeMs ?? 0;
  const maxExisting = previousDates.reduce(
    (max, dt) => (dt ? Math.max(max, dt.getTime()) : max),
    localCutoff,
  );
  // Any token issued after `maxExisting` may have had its `iat` rounded up to `ceil(maxExisting / 1000)` seconds.
  // Ensure the new cutoff sits strictly past both the current second and any prior rounded-up `iat` second.
  const minAfterPriorToken = maxExisting > 0 ? Math.ceil(maxExisting / 1000) * 1000 + 1 : 0;
  return Math.max(nowMs, minAfterPriorToken, Math.floor(nowMs / 1000) * 1000 + 1);
}

export async function recordUserRevokedBefore(
  userId: string,
  revokedBeforeMs: number,
): Promise<void> {
  const ttlSeconds = getAccessTokenTtlSeconds();
  const expiresAtMs = Date.now() + ttlSeconds * 1000;

  if (
    !localRevokedBeforeMap.has(userId) &&
    localRevokedBeforeMap.size >= MAX_REVOKED_BEFORE_ENTRIES
  ) {
    const now = Date.now();
    for (const [k, entry] of localRevokedBeforeMap) {
      if (entry.expiresAtMs <= now) {
        localRevokedBeforeMap.delete(k);
      }
      if (localRevokedBeforeMap.size < MAX_REVOKED_BEFORE_ENTRIES) {
        break;
      }
    }
    if (localRevokedBeforeMap.size >= MAX_REVOKED_BEFORE_ENTRIES) {
      const oldestKey = localRevokedBeforeMap.keys().next().value;
      if (oldestKey !== undefined) {
        localRevokedBeforeMap.delete(oldestKey);
      }
    }
  }

  localRevokedBeforeMap.delete(userId);
  localRevokedBeforeMap.set(userId, { revokedBeforeMs, expiresAtMs });

  await getRateLimitStore().setCachedJson(
    revokedBeforeCacheKey(userId),
    { revokedBeforeMs },
    ttlSeconds,
  );
}

export async function getUserRevokedBeforeMs(userId: string): Promise<number | null> {
  const now = Date.now();
  let localCutoff: number | null = null;
  const localEntry = localRevokedBeforeMap.get(userId);
  if (localEntry) {
    if (localEntry.expiresAtMs > now) {
      localCutoff = localEntry.revokedBeforeMs;
    } else {
      localRevokedBeforeMap.delete(userId);
    }
  }

  const cached = await getRateLimitStore().getCachedJson<{ revokedBeforeMs?: unknown }>(
    revokedBeforeCacheKey(userId),
  );
  const remoteCutoff =
    cached && typeof cached.revokedBeforeMs === 'number' && Number.isFinite(cached.revokedBeforeMs)
      ? cached.revokedBeforeMs
      : null;

  if (localCutoff === null && remoteCutoff === null) {
    return null;
  }
  return Math.max(localCutoff ?? 0, remoteCutoff ?? 0);
}

export function clearRevokedBeforeCacheForTests(): void {
  localRevokedBeforeMap.clear();
}

export function signAccessToken(input: {
  userId: string;
  platformRole: PlatformRole;
  passwordChangedAt?: Date;
  revokedBeforeMs?: number | null;
}): { token: string; jti: string; iat: number; exp: number } {
  const nowSec = Math.floor(Date.now() / 1000);
  const localRevoked = localRevokedBeforeMap.get(input.userId)?.revokedBeforeMs ?? 0;
  const maxCutoffMs = Math.max(
    input.passwordChangedAt?.getTime() ?? 0,
    input.revokedBeforeMs ?? 0,
    localRevoked,
  );
  const minValidIat = maxCutoffMs > 0 ? Math.ceil(maxCutoffMs / 1000) : nowSec;
  const iat = Math.max(nowSec, minValidIat);
  const exp = iat + getAccessTokenTtlSeconds();
  const jti = crypto.randomUUID();

  const token = jwt.sign(
    {
      sub: input.userId,
      pr: input.platformRole,
      jti,
      iat,
      exp,
    },
    env.JWT_ACCESS_SECRET,
    { algorithm: ACCESS_TOKEN_ALGORITHM },
  );

  return { token, jti, iat, exp };
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  let decoded: string | jwt.JwtPayload;
  try {
    decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      algorithms: [ACCESS_TOKEN_ALGORITHM],
    });
  } catch {
    throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Invalid or expired access token');
  }

  if (typeof decoded !== 'object' || decoded === null) {
    throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Malformed access token');
  }

  const sub = decoded.sub;
  const pr = decoded.pr as unknown;
  const jti = decoded.jti;
  const iat = decoded.iat;
  const exp = decoded.exp;

  if (
    typeof sub !== 'string' ||
    !Types.ObjectId.isValid(sub) ||
    typeof pr !== 'string' ||
    !(PLATFORM_ROLES as readonly string[]).includes(pr) ||
    typeof jti !== 'string' ||
    jti.length === 0 ||
    typeof iat !== 'number' ||
    !Number.isFinite(iat) ||
    typeof exp !== 'number' ||
    !Number.isFinite(exp)
  ) {
    throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Invalid access token claims');
  }

  return {
    sub,
    pr: pr as PlatformRole,
    jti,
    iat,
    exp,
  };
}

export function signPasswordResetActionToken(input: {
  userId: Types.ObjectId | string;
  passwordChangedAt?: Date;
}): SignedActionToken {
  const userId = input.userId instanceof Types.ObjectId ? input.userId.toString() : input.userId;
  if (!Types.ObjectId.isValid(userId)) {
    throw new ValidationError('Invalid userId for password reset token');
  }

  const pwdAt = input.passwordChangedAt?.getTime() ?? 0;
  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + PASSWORD_RESET_TTL_MINUTES * 60;

  const token = jwt.sign(
    {
      sub: userId,
      purpose: 'PASSWORD_RESET',
      pwdAt,
      jti: crypto.randomUUID(),
      iat,
      exp,
    },
    env.JWT_ACTION_SECRET,
    { algorithm: ACCESS_TOKEN_ALGORITHM },
  );

  return { token, expiresAt: new Date(exp * 1000) };
}

export function verifyPasswordResetActionToken(token: string): PasswordResetActionPayload {
  let decoded: string | jwt.JwtPayload;
  try {
    decoded = jwt.verify(token, env.JWT_ACTION_SECRET, {
      algorithms: [ACCESS_TOKEN_ALGORITHM],
    });
  } catch {
    throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Password reset token is invalid or expired');
  }

  if (typeof decoded !== 'object' || decoded === null) {
    throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Invalid password reset token');
  }

  const sub = decoded.sub;
  const purpose = decoded.purpose as unknown;
  const pwdAt = decoded.pwdAt as unknown;
  const jti = decoded.jti;
  const iat = decoded.iat;
  const exp = decoded.exp;

  if (
    purpose !== 'PASSWORD_RESET' ||
    typeof sub !== 'string' ||
    !Types.ObjectId.isValid(sub) ||
    typeof pwdAt !== 'number' ||
    !Number.isFinite(pwdAt) ||
    typeof jti !== 'string' ||
    typeof iat !== 'number' ||
    typeof exp !== 'number'
  ) {
    throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Invalid password reset token claims');
  }

  return {
    sub,
    purpose: 'PASSWORD_RESET',
    pwdAt,
    jti,
    iat,
    exp,
  };
}

export function signInvitationActionToken(input: {
  userId: Types.ObjectId | string;
  tenantId: Types.ObjectId | string;
  membershipId: Types.ObjectId | string;
}): SignedActionToken & { expiresInHours: number } {
  const userId = input.userId instanceof Types.ObjectId ? input.userId.toString() : input.userId;
  const tenantId =
    input.tenantId instanceof Types.ObjectId ? input.tenantId.toString() : input.tenantId;
  const membershipId =
    input.membershipId instanceof Types.ObjectId
      ? input.membershipId.toString()
      : input.membershipId;

  if (
    !Types.ObjectId.isValid(userId) ||
    !Types.ObjectId.isValid(tenantId) ||
    !Types.ObjectId.isValid(membershipId)
  ) {
    throw new ValidationError('Invalid ObjectId for invitation action token');
  }

  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + USER_INVITATION_TTL_HOURS * 3600;

  const token = jwt.sign(
    {
      sub: userId,
      tenantId,
      membershipId,
      purpose: 'USER_INVITATION',
      jti: crypto.randomUUID(),
      iat,
      exp,
    },
    env.JWT_ACTION_SECRET,
    { algorithm: ACCESS_TOKEN_ALGORITHM },
  );

  return {
    token,
    expiresAt: new Date(exp * 1000),
    expiresInHours: USER_INVITATION_TTL_HOURS,
  };
}

export function verifyInvitationActionToken(token: string): UserInvitationActionPayload {
  let decoded: string | jwt.JwtPayload;
  try {
    decoded = jwt.verify(token, env.JWT_ACTION_SECRET, {
      algorithms: [ACCESS_TOKEN_ALGORITHM],
    });
  } catch {
    throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Invitation token is invalid or expired');
  }

  if (typeof decoded !== 'object' || decoded === null) {
    throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Invalid invitation token');
  }

  const sub = decoded.sub;
  const tenantId = decoded.tenantId as unknown;
  const membershipId = decoded.membershipId as unknown;
  const purpose = decoded.purpose as unknown;
  const jti = decoded.jti;
  const iat = decoded.iat;
  const exp = decoded.exp;

  if (
    purpose !== 'USER_INVITATION' ||
    typeof sub !== 'string' ||
    !Types.ObjectId.isValid(sub) ||
    typeof tenantId !== 'string' ||
    !Types.ObjectId.isValid(tenantId) ||
    typeof membershipId !== 'string' ||
    !Types.ObjectId.isValid(membershipId) ||
    typeof jti !== 'string' ||
    typeof iat !== 'number' ||
    typeof exp !== 'number'
  ) {
    throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Invalid invitation token claims');
  }

  return {
    sub,
    tenantId,
    membershipId,
    purpose: 'USER_INVITATION',
    jti,
    iat,
    exp,
  };
}
