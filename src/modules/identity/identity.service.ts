import crypto from 'node:crypto';
import argon2 from 'argon2';
import { type ClientSession, Types } from 'mongoose';
import { isDuplicateKeyError, runInTransaction, trusted } from '../../core/db';
import { env } from '../../core/env';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  UnauthorizedError,
  ValidationError,
} from '../../core/errors';
import { postCommitBus } from '../../core/post-commit-bus';
import { recordAudit } from '../audit/audit.service';
import { enqueueEmail } from '../notifications/notifications.service';
import {
  type IdentityMembershipSummary,
  type IdentityTenantPort,
  getIdentityTenantPort,
} from './identity.ports';
import {
  type AcceptInvitationBodyDto,
  type ChangePasswordBodyDto,
  type ForgotPasswordBodyDto,
  type LoginBodyDto,
  type RegisterBodyDto,
  type ResetPasswordBodyDto,
  assertPasswordNotMatchingEmail,
  fullNameSchema,
  strongPasswordSchema,
} from './identity.schema';
import {
  PASSWORD_RESET_TTL_MINUTES,
  getMonotonicCutoffMs,
  getUserRevokedBeforeMs,
  recordUserRevokedBefore,
  signAccessToken,
  signPasswordResetActionToken,
  verifyInvitationActionToken,
  verifyPasswordResetActionToken,
} from './identity.tokens';
import { RefreshSessionModel } from './refresh-session.model';
import { type PlatformRole, type UserDocument, UserModel, type UserStatus } from './user.model';

export {
  clearRevokedBeforeCacheForTests,
  signAccessToken,
  signInvitationActionToken,
  signPasswordResetActionToken,
  verifyAccessToken,
  verifyInvitationActionToken,
  verifyPasswordResetActionToken,
} from './identity.tokens';

const ARGON2_OPTIONS: argon2.Options & { raw?: false } = {
  type: argon2.argon2id,
  memoryCost: 19_456, // 19 MiB OWASP minimum, tuned for 512 MB Render containers
  timeCost: 2,
  parallelism: 1,
  hashLength: 32,
};

// Precomputed Argon2id hash with identical parameters (m=19456, t=2, p=1) for constant-time unknown-email login defense
const DUMMY_ARGON2_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$ilQcJ0fGhug3Gl3MBvtxnw$vT7QwlIjAX6Q++Wo4OEp0GCFj9uVtib96lnqsA1b40Q';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface UserSummaryDto {
  id: string;
  email: string;
  fullName: string;
  phone?: string;
  platformRole: PlatformRole;
  status: UserStatus;
  emailVerified: boolean;
  lastLoginAt?: string;
  createdAt: string;
}

export interface AuthSessionResult {
  user: UserSummaryDto;
  accessToken: string;
  refreshToken: string;
  memberships: IdentityMembershipSummary[];
}

export interface RefreshTokenResult {
  accessToken: string;
  refreshToken: string;
  user: UserSummaryDto;
}

export interface AcceptInvitationResult {
  user: UserSummaryDto;
  membership: IdentityMembershipSummary;
  memberships: IdentityMembershipSummary[];
  accessToken?: string;
  refreshToken?: string;
}

export interface RequestMetaContext {
  userAgent?: string;
  ipAddress?: string;
  correlationId?: string;
  originBaseUrl?: string;
}

export interface IdentityServiceDeps {
  tenantPort?: IdentityTenantPort | null;
}

export function toUserSummaryDto(user: UserDocument): UserSummaryDto {
  return {
    id: user._id.toString(),
    email: user.email,
    fullName: user.fullName,
    ...(user.phone ? { phone: user.phone } : {}),
    platformRole: user.platformRole,
    status: user.status,
    emailVerified: user.emailVerified,
    ...(user.lastLoginAt ? { lastLoginAt: user.lastLoginAt.toISOString() } : {}),
    createdAt: user.createdAt.toISOString(),
  };
}

export async function hashPassword(plainPassword: string): Promise<string> {
  return argon2.hash(plainPassword, ARGON2_OPTIONS);
}

export async function verifyPassword(hash: string, plainPassword: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plainPassword);
  } catch {
    return false;
  }
}

export function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function generateOpaqueRefreshToken(): { rawToken: string; tokenHash: string } {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  return { rawToken, tokenHash: sha256Hex(rawToken) };
}

function sanitizeMetadataString(val: string | undefined, maxLen: number): string | undefined {
  if (!val) return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed.slice(0, maxLen) : undefined;
}

function resolveFrontendBaseUrl(originBaseUrl?: string): string {
  if (originBaseUrl) {
    try {
      const origin = new URL(originBaseUrl).origin;
      if (env.CORS_ORIGINS.includes(origin)) {
        return origin;
      }
    } catch {
      // Fall back to configured primary CORS origin
    }
  }
  return env.CORS_ORIGINS[0] ?? 'http://localhost:5173';
}

function resolveTenantPort(deps?: IdentityServiceDeps): IdentityTenantPort | null {
  if (deps && 'tenantPort' in deps) {
    return deps.tenantPort ?? null;
  }
  return getIdentityTenantPort();
}

async function createRefreshSessionRecord(
  params: {
    userId: Types.ObjectId;
    activeTenantId: Types.ObjectId | null;
    context?: RequestMetaContext;
    now: Date;
  },
  session?: ClientSession,
): Promise<{ rawToken: string; sessionId: Types.ObjectId }> {
  const { rawToken, tokenHash } = generateOpaqueRefreshToken();
  const tokenTtlMs = env.REFRESH_TOKEN_TTL_DAYS * DAY_MS;
  const familyTtlMs = env.REFRESH_FAMILY_MAX_DAYS * DAY_MS;
  const familyMaxExpiryMs = params.now.getTime() + familyTtlMs;
  const expiresAt = new Date(Math.min(params.now.getTime() + tokenTtlMs, familyMaxExpiryMs));
  const ttlCleanupAt = new Date(familyMaxExpiryMs + tokenTtlMs);

  const docs = await RefreshSessionModel.create(
    [
      {
        userId: params.userId,
        familyId: crypto.randomUUID(),
        tokenHash,
        parentSessionId: null,
        replacedBySessionId: null,
        activeTenantId: params.activeTenantId,
        userAgent: sanitizeMetadataString(params.context?.userAgent, 256),
        ipAddress: sanitizeMetadataString(params.context?.ipAddress, 45),
        expiresAt,
        ttlCleanupAt,
        revokedAt: null,
        revokedReason: null,
        lastUsedAt: params.now,
      },
    ],
    session ? { session } : undefined,
  );

  return { rawToken, sessionId: docs[0]!._id };
}

export async function registerUser(
  input: RegisterBodyDto,
  context: RequestMetaContext = {},
  deps?: IdentityServiceDeps,
): Promise<AuthSessionResult> {
  const email = input.email.trim().toLowerCase();
  assertPasswordNotMatchingEmail(input.password, email, 'password');

  const passwordHash = await hashPassword(input.password);
  const tenantPort = resolveTenantPort(deps);
  const now = new Date();

  let createdUser: UserDocument | undefined;
  let joinedMembership: IdentityMembershipSummary | null = null;
  let rawRefreshToken = '';

  try {
    await runInTransaction(async (session) => {
      const existing = await UserModel.findOne({ email }).session(session).select('_id').lean();
      if (existing) {
        throw new ConflictError('DUPLICATE_RESOURCE', 'An account with this email already exists');
      }

      const createdDocs = await UserModel.create(
        [
          {
            email,
            passwordHash,
            fullName: input.fullName.trim(),
            ...(input.phone ? { phone: input.phone.trim() } : {}),
            platformRole: 'STANDARD',
            status: 'ACTIVE',
            emailVerified: false,
            lastLoginAt: now,
          },
        ],
        { session },
      );

      createdUser = createdDocs[0]!;

      if (input.tenantSlug && tenantPort) {
        joinedMembership = await tenantPort.joinActiveTenantBySlug(
          createdUser._id,
          input.tenantSlug,
          session,
        );
      }

      const activeTenantId = joinedMembership
        ? new Types.ObjectId(joinedMembership.tenantId)
        : null;

      const sessionRes = await createRefreshSessionRecord(
        {
          userId: createdUser._id,
          activeTenantId,
          context,
          now,
        },
        session,
      );
      rawRefreshToken = sessionRes.rawToken;

      await enqueueEmail(
        {
          tenantId: activeTenantId,
          userId: createdUser._id,
          idempotencyKey: `user:${createdUser._id.toString()}:registration`,
          toEmail: createdUser.email,
          templateKey: 'REGISTRATION_CONFIRMATION',
          templatePayload: {
            fullName: createdUser.fullName,
            ...(joinedMembership?.tenantName ? { tenantName: joinedMembership.tenantName } : {}),
          },
        },
        session,
      );

      await recordAudit(
        {
          tenantId: activeTenantId,
          actorUserId: createdUser._id,
          actorRole: 'USER',
          action: 'USER_REGISTERED',
          resourceType: 'User',
          resourceId: createdUser._id.toString(),
          correlationId: context.correlationId,
          metadata: {
            ...(joinedMembership ? { joinedTenantSlug: joinedMembership.tenantSlug } : {}),
          },
        },
        session,
      );
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      throw new ConflictError('DUPLICATE_RESOURCE', 'An account with this email already exists');
    }
    throw err;
  }

  if (!createdUser) {
    throw new ServiceUnavailableError('SERVICE_UNAVAILABLE', 'User creation did not complete');
  }

  postCommitBus.publish('email:wakeup', { reason: 'REGISTRATION_CONFIRMATION' });

  const memberships = tenantPort ? await tenantPort.listUserMemberships(createdUser._id) : [];
  const access = signAccessToken({
    userId: createdUser._id.toString(),
    platformRole: createdUser.platformRole,
    passwordChangedAt: createdUser.passwordChangedAt,
  });

  return {
    user: toUserSummaryDto(createdUser),
    accessToken: access.token,
    refreshToken: rawRefreshToken,
    memberships,
  };
}

export async function loginUser(
  input: LoginBodyDto,
  context: RequestMetaContext = {},
  deps?: IdentityServiceDeps,
): Promise<AuthSessionResult> {
  const email = input.email.trim().toLowerCase();
  const user = await UserModel.findOne({ email }).select('+passwordHash');

  if (!user || !user.passwordHash) {
    await verifyPassword(DUMMY_ARGON2_HASH, input.password);
    throw new UnauthorizedError('AUTH_INVALID_CREDENTIALS', 'Invalid email or password');
  }

  const passwordValid = await verifyPassword(user.passwordHash, input.password);
  if (!passwordValid || user.status !== 'ACTIVE') {
    throw new UnauthorizedError('AUTH_INVALID_CREDENTIALS', 'Invalid email or password');
  }

  const tenantPort = resolveTenantPort(deps);
  const now = new Date();
  let joinedMembership: IdentityMembershipSummary | null = null;

  if (input.tenantSlug && tenantPort) {
    joinedMembership = await tenantPort.joinActiveTenantBySlug(user._id, input.tenantSlug);
  }

  const activeTenantId = joinedMembership ? new Types.ObjectId(joinedMembership.tenantId) : null;

  await UserModel.updateOne({ _id: user._id }, { $set: { lastLoginAt: now } });
  user.lastLoginAt = now;

  const { rawToken } = await createRefreshSessionRecord({
    userId: user._id,
    activeTenantId,
    context,
    now,
  });

  const [memberships, revokedBeforeMs] = await Promise.all([
    tenantPort ? tenantPort.listUserMemberships(user._id) : Promise.resolve([]),
    getUserRevokedBeforeMs(user._id.toString()),
  ]);

  const access = signAccessToken({
    userId: user._id.toString(),
    platformRole: user.platformRole,
    passwordChangedAt: user.passwordChangedAt,
    revokedBeforeMs,
  });

  return {
    user: toUserSummaryDto(user),
    accessToken: access.token,
    refreshToken: rawToken,
    memberships,
  };
}

export async function refreshSession(input: {
  rawRefreshToken?: string;
  context?: RequestMetaContext;
}): Promise<RefreshTokenResult> {
  if (!input.rawRefreshToken || input.rawRefreshToken.trim().length === 0) {
    throw new UnauthorizedError('AUTH_REFRESH_INVALID', 'Missing refresh token');
  }

  const tokenHash = sha256Hex(input.rawRefreshToken);
  const existing = await RefreshSessionModel.findOne({ tokenHash });

  if (!existing) {
    throw new UnauthorizedError('AUTH_REFRESH_INVALID', 'Invalid refresh token');
  }

  const now = new Date();

  if (existing.revokedAt !== null) {
    await RefreshSessionModel.updateMany(
      { familyId: existing.familyId, revokedAt: null },
      { $set: { revokedAt: now, revokedReason: 'REUSE_DETECTED' } },
    );
    await recordAudit({
      tenantId: existing.activeTenantId ?? null,
      actorUserId: existing.userId,
      actorRole: 'USER',
      action: 'REFRESH_TOKEN_REUSE_DETECTED',
      resourceType: 'RefreshSession',
      resourceId: existing.familyId,
      correlationId: input.context?.correlationId,
      metadata: {
        reusedSessionId: existing._id.toString(),
        priorRevokedReason: existing.revokedReason,
      },
    });
    throw new UnauthorizedError(
      'AUTH_TOKEN_REUSE_DETECTED',
      'Refresh token reuse detected; session family revoked',
    );
  }

  if (existing.expiresAt.getTime() <= now.getTime()) {
    throw new UnauthorizedError('AUTH_REFRESH_EXPIRED', 'Refresh token has expired');
  }

  const tokenTtlMs = env.REFRESH_TOKEN_TTL_DAYS * DAY_MS;
  const familyMaxExpiryMs = existing.ttlCleanupAt.getTime() - tokenTtlMs;
  if (now.getTime() >= familyMaxExpiryMs) {
    throw new UnauthorizedError('AUTH_REFRESH_EXPIRED', 'Session family maximum lifetime reached');
  }

  const rotated = await RefreshSessionModel.findOneAndUpdate(
    {
      _id: existing._id,
      revokedAt: null,
      expiresAt: trusted({ $gt: now }),
    },
    {
      $set: {
        revokedAt: now,
        revokedReason: 'ROTATED',
        lastUsedAt: now,
      },
    },
    { new: true },
  );

  if (!rotated) {
    await RefreshSessionModel.updateMany(
      { familyId: existing.familyId, revokedAt: null },
      { $set: { revokedAt: now, revokedReason: 'REUSE_DETECTED' } },
    );
    await recordAudit({
      tenantId: existing.activeTenantId ?? null,
      actorUserId: existing.userId,
      actorRole: 'USER',
      action: 'REFRESH_TOKEN_REUSE_DETECTED',
      resourceType: 'RefreshSession',
      resourceId: existing.familyId,
      correlationId: input.context?.correlationId,
      metadata: {
        reusedSessionId: existing._id.toString(),
        reason: 'CONCURRENT_ROTATION_RACE',
      },
    });
    throw new UnauthorizedError(
      'AUTH_TOKEN_REUSE_DETECTED',
      'Refresh token reuse detected; session family revoked',
    );
  }

  const user = await UserModel.findById(existing.userId);
  if (!user || user.status !== 'ACTIVE') {
    await RefreshSessionModel.updateMany(
      { familyId: existing.familyId, revokedAt: null },
      { $set: { revokedAt: now, revokedReason: 'ADMIN_REVOKED' } },
    );
    throw new UnauthorizedError('AUTH_REFRESH_INVALID', 'Account is inactive or unavailable');
  }

  const { rawToken: nextRawToken, tokenHash: nextTokenHash } = generateOpaqueRefreshToken();
  const nextExpiresAt = new Date(Math.min(now.getTime() + tokenTtlMs, familyMaxExpiryMs));

  const nextDocs = await RefreshSessionModel.create([
    {
      userId: existing.userId,
      familyId: existing.familyId,
      tokenHash: nextTokenHash,
      parentSessionId: existing._id,
      replacedBySessionId: null,
      activeTenantId: existing.activeTenantId ?? null,
      userAgent: sanitizeMetadataString(input.context?.userAgent, 256) ?? existing.userAgent,
      ipAddress: sanitizeMetadataString(input.context?.ipAddress, 45) ?? existing.ipAddress,
      expiresAt: nextExpiresAt,
      ttlCleanupAt: existing.ttlCleanupAt,
      revokedAt: null,
      revokedReason: null,
      lastUsedAt: now,
    },
  ]);

  const nextSession = nextDocs[0]!;
  await RefreshSessionModel.updateOne(
    { _id: rotated._id },
    { $set: { replacedBySessionId: nextSession._id } },
  );

  const revokedBeforeMs = await getUserRevokedBeforeMs(user._id.toString());
  const access = signAccessToken({
    userId: user._id.toString(),
    platformRole: user.platformRole,
    passwordChangedAt: user.passwordChangedAt,
    revokedBeforeMs,
  });

  return {
    accessToken: access.token,
    refreshToken: nextRawToken,
    user: toUserSummaryDto(user),
  };
}

export async function logoutSession(rawRefreshToken?: string): Promise<void> {
  if (!rawRefreshToken || rawRefreshToken.trim().length === 0) {
    return;
  }

  const tokenHash = sha256Hex(rawRefreshToken);
  const existing = await RefreshSessionModel.findOne({ tokenHash }).select('familyId').lean();
  if (!existing) {
    return;
  }

  await RefreshSessionModel.updateMany(
    { familyId: existing.familyId, revokedAt: null },
    { $set: { revokedAt: new Date(), revokedReason: 'LOGOUT' } },
  );
}

export async function logoutAllSessions(input: {
  userId: string;
  correlationId?: string;
}): Promise<void> {
  if (!Types.ObjectId.isValid(input.userId)) {
    throw new ValidationError('Invalid userId');
  }

  const userObjectId = new Types.ObjectId(input.userId);
  const now = new Date();
  const user = await UserModel.findById(userObjectId).select('passwordChangedAt').lean();
  const cutoffMs = getMonotonicCutoffMs(input.userId, [user?.passwordChangedAt]);

  await RefreshSessionModel.updateMany(
    { userId: userObjectId, revokedAt: null },
    { $set: { revokedAt: now, revokedReason: 'LOGOUT_ALL' } },
  );

  await recordUserRevokedBefore(input.userId, cutoffMs);

  await recordAudit({
    tenantId: null,
    actorUserId: userObjectId,
    actorRole: 'USER',
    action: 'USER_LOGOUT_ALL',
    resourceType: 'RefreshSession',
    resourceId: input.userId,
    correlationId: input.correlationId,
  });
}

export async function getAuthenticatedProfile(
  userId: string,
  deps?: IdentityServiceDeps,
): Promise<{ user: UserSummaryDto; memberships: IdentityMembershipSummary[] }> {
  const user = await UserModel.findById(userId);
  if (!user || user.status !== 'ACTIVE') {
    throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Account is inactive or unavailable');
  }

  const tenantPort = resolveTenantPort(deps);
  const memberships = tenantPort ? await tenantPort.listUserMemberships(user._id) : [];

  return {
    user: toUserSummaryDto(user),
    memberships,
  };
}

export async function requestPasswordReset(
  input: ForgotPasswordBodyDto,
  context: RequestMetaContext = {},
): Promise<{ message: string }> {
  const email = input.email.trim().toLowerCase();
  const user = await UserModel.findOne({ email });

  if (user && user.status === 'ACTIVE') {
    const { token } = signPasswordResetActionToken({
      userId: user._id,
      passwordChangedAt: user.passwordChangedAt,
    });
    const baseUrl = resolveFrontendBaseUrl(context.originBaseUrl);
    const resetUrl = `${baseUrl}/reset-password?token=${encodeURIComponent(token)}`;

    await enqueueEmail({
      tenantId: null,
      userId: user._id,
      idempotencyKey: `pwd_reset:${user._id.toString()}:${crypto.randomUUID()}`,
      toEmail: user.email,
      templateKey: 'PASSWORD_RESET',
      templatePayload: {
        fullName: user.fullName,
        resetUrl,
        expiresInMinutes: PASSWORD_RESET_TTL_MINUTES,
      },
    });

    await recordAudit({
      tenantId: null,
      actorUserId: user._id,
      actorRole: 'USER',
      action: 'PASSWORD_RESET_REQUESTED',
      resourceType: 'User',
      resourceId: user._id.toString(),
      correlationId: context.correlationId,
    });
  }

  return {
    message: 'If an active account exists for that email, a password reset link has been sent.',
  };
}

export async function resetPasswordWithToken(
  input: ResetPasswordBodyDto,
  context: RequestMetaContext = {},
): Promise<{ message: string }> {
  const payload = verifyPasswordResetActionToken(input.token);
  const user = await UserModel.findById(payload.sub);

  if (!user || user.status !== 'ACTIVE') {
    throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Password reset token is invalid or expired');
  }

  const currentPwdAt = user.passwordChangedAt?.getTime() ?? 0;
  if (payload.pwdAt !== currentPwdAt) {
    throw new UnauthorizedError(
      'AUTH_TOKEN_EXPIRED',
      'Password reset token has already been used or invalidated',
    );
  }

  assertPasswordNotMatchingEmail(input.newPassword, user.email, 'newPassword');
  const newPasswordHash = await hashPassword(input.newPassword);
  const now = new Date();
  const nextPwdChangedAt = new Date(
    getMonotonicCutoffMs(user._id.toString(), [user.passwordChangedAt]),
  );

  await runInTransaction(async (session) => {
    const expectedPwdChangedAt = user.passwordChangedAt ?? null;
    const updated = await UserModel.findOneAndUpdate(
      {
        _id: user._id,
        status: 'ACTIVE',
        passwordChangedAt: expectedPwdChangedAt,
      },
      {
        $set: {
          passwordHash: newPasswordHash,
          passwordChangedAt: nextPwdChangedAt,
        },
      },
      { session, new: true },
    );

    if (!updated) {
      throw new UnauthorizedError(
        'AUTH_TOKEN_EXPIRED',
        'Password reset token has already been used or invalidated',
      );
    }

    await RefreshSessionModel.updateMany(
      { userId: user._id, revokedAt: null },
      { $set: { revokedAt: now, revokedReason: 'PASSWORD_CHANGED' } },
      { session },
    );

    await recordAudit(
      {
        tenantId: null,
        actorUserId: user._id,
        actorRole: 'USER',
        action: 'PASSWORD_RESET_COMPLETED',
        resourceType: 'User',
        resourceId: user._id.toString(),
        correlationId: context.correlationId,
      },
      session,
    );
  });

  return { message: 'Password has been reset successfully. Please sign in again.' };
}

export async function changeUserPassword(
  userId: string,
  input: ChangePasswordBodyDto,
  context: RequestMetaContext = {},
): Promise<{ message: string }> {
  const user = await UserModel.findById(userId).select('+passwordHash');
  if (!user || user.status !== 'ACTIVE' || !user.passwordHash) {
    throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Account is inactive or unavailable');
  }

  const currentValid = await verifyPassword(user.passwordHash, input.currentPassword);
  if (!currentValid) {
    throw new UnauthorizedError('AUTH_INVALID_CREDENTIALS', 'Current password is incorrect');
  }

  assertPasswordNotMatchingEmail(input.newPassword, user.email, 'newPassword');
  const newPasswordHash = await hashPassword(input.newPassword);
  const now = new Date();
  const nextPwdChangedAt = new Date(
    getMonotonicCutoffMs(user._id.toString(), [user.passwordChangedAt]),
  );

  await runInTransaction(async (session) => {
    await UserModel.updateOne(
      { _id: user._id },
      {
        $set: {
          passwordHash: newPasswordHash,
          passwordChangedAt: nextPwdChangedAt,
        },
      },
      { session },
    );

    await RefreshSessionModel.updateMany(
      { userId: user._id, revokedAt: null },
      { $set: { revokedAt: now, revokedReason: 'PASSWORD_CHANGED' } },
      { session },
    );

    await recordAudit(
      {
        tenantId: null,
        actorUserId: user._id,
        actorRole: 'USER',
        action: 'PASSWORD_CHANGED',
        resourceType: 'User',
        resourceId: user._id.toString(),
        correlationId: context.correlationId,
      },
      session,
    );
  });

  return { message: 'Password updated successfully. Please sign in again.' };
}

export async function acceptInvitation(
  input: AcceptInvitationBodyDto & { callerUserId?: string },
  context: RequestMetaContext = {},
  deps?: IdentityServiceDeps,
): Promise<AcceptInvitationResult> {
  const payload = verifyInvitationActionToken(input.token);
  const tenantPort = resolveTenantPort(deps);

  if (!tenantPort) {
    throw new ServiceUnavailableError(
      'SERVICE_UNAVAILABLE',
      'Tenant integration port is not wired',
    );
  }

  if (input.callerUserId && input.callerUserId !== payload.sub) {
    throw new ForbiddenError('FORBIDDEN', 'Invitation token does not belong to the signed-in user');
  }

  const user = await UserModel.findById(payload.sub);
  if (!user) {
    throw new NotFoundError('RESOURCE_NOT_FOUND', 'Invited user account not found');
  }
  if (user.status === 'SUSPENDED') {
    throw new ForbiddenError('FORBIDDEN', 'Account is suspended');
  }

  const wasPendingInvite = user.status === 'PENDING_INVITE';
  let newPasswordHash: string | undefined;
  let validatedFullName: string | undefined;

  if (wasPendingInvite) {
    if (typeof input.password !== 'string' || input.password.length === 0) {
      throw new ValidationError('Password is required to activate an invited account', [
        { field: 'body.password', issue: 'Password is required' },
      ]);
    }

    const parsedPwd = strongPasswordSchema.safeParse(input.password);
    if (!parsedPwd.success) {
      throw new ValidationError(
        'Invalid password',
        parsedPwd.error.issues.map((issue) => ({
          field: 'body.password',
          issue: issue.message,
        })),
      );
    }
    assertPasswordNotMatchingEmail(parsedPwd.data, user.email, 'password');

    if (input.fullName !== undefined) {
      const parsedName = fullNameSchema.safeParse(input.fullName);
      if (!parsedName.success) {
        throw new ValidationError(
          'Invalid fullName',
          parsedName.error.issues.map((issue) => ({
            field: 'body.fullName',
            issue: issue.message,
          })),
        );
      }
      validatedFullName = parsedName.data;
    }

    newPasswordHash = await hashPassword(parsedPwd.data);
  }

  const tenantId = new Types.ObjectId(payload.tenantId);
  const membershipId = new Types.ObjectId(payload.membershipId);
  const now = new Date();

  let activatedMembership: IdentityMembershipSummary | undefined;
  let finalUser: UserDocument | undefined;
  let rawRefreshToken: string | undefined;

  await runInTransaction(async (session) => {
    activatedMembership = await tenantPort.acceptInvitedMembership(
      {
        userId: user._id,
        tenantId,
        membershipId,
      },
      session,
    );

    if (wasPendingInvite && newPasswordHash) {
      const updated = await UserModel.findOneAndUpdate(
        { _id: user._id, status: 'PENDING_INVITE' },
        {
          $set: {
            status: 'ACTIVE',
            passwordHash: newPasswordHash,
            emailVerified: true,
            lastLoginAt: now,
            ...(validatedFullName ? { fullName: validatedFullName } : {}),
          },
        },
        { session, new: true },
      );

      if (!updated) {
        // Concurrent activation completed first; do not overwrite the already-set passwordHash
        const reloaded = await UserModel.findById(user._id).session(session);
        if (!reloaded || reloaded.status !== 'ACTIVE') {
          throw new ConflictError(
            'INVALID_STATE_TRANSITION',
            'Unable to activate invited account in current state',
          );
        }
        finalUser = reloaded;
      } else {
        finalUser = updated;
        const sessionRes = await createRefreshSessionRecord(
          {
            userId: updated._id,
            activeTenantId: tenantId,
            context,
            now,
          },
          session,
        );
        rawRefreshToken = sessionRes.rawToken;
      }
    } else {
      finalUser = user;
    }

    await recordAudit(
      {
        tenantId,
        actorUserId: user._id,
        actorRole: 'USER',
        action: 'INVITATION_ACCEPTED',
        resourceType: 'TenantMembership',
        resourceId: membershipId.toString(),
        correlationId: context.correlationId,
        metadata: {
          wasPendingInvite,
          role: activatedMembership.role,
        },
      },
      session,
    );
  });

  if (!finalUser || !activatedMembership) {
    throw new ServiceUnavailableError('SERVICE_UNAVAILABLE', 'Invitation acceptance failed');
  }

  const memberships = await tenantPort.listUserMemberships(finalUser._id);
  let accessToken: string | undefined;

  if (wasPendingInvite && rawRefreshToken) {
    const access = signAccessToken({
      userId: finalUser._id.toString(),
      platformRole: finalUser.platformRole,
      passwordChangedAt: finalUser.passwordChangedAt,
    });
    accessToken = access.token;
  }

  return {
    user: toUserSummaryDto(finalUser),
    membership: activatedMembership,
    memberships,
    ...(accessToken ? { accessToken } : {}),
    ...(rawRefreshToken ? { refreshToken: rawRefreshToken } : {}),
  };
}
