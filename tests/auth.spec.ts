import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { createApp } from '../src/app';
import { env } from '../src/core/env';
import { postCommitBus } from '../src/core/post-commit-bus';
import { InMemorySlidingWindowStore, setRateLimitStore } from '../src/core/redis';
import { AuditLogModel } from '../src/modules/audit/audit-log.model';
import { verifyAccessTokenForSocket } from '../src/modules/identity/auth.middleware';
import {
  clearRevokedBeforeCacheForTests,
  signInvitationActionToken,
} from '../src/modules/identity/identity.service';
import { RefreshSessionModel } from '../src/modules/identity/refresh-session.model';
import { UserModel } from '../src/modules/identity/user.model';
import { EmailOutboxModel } from '../src/modules/notifications/email-outbox.model';
import { TenantMembershipModel } from '../src/modules/tenants/tenant-membership.model';
import { TenantModel } from '../src/modules/tenants/tenant.model';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.helper';

const TEST_ORIGIN = 'http://localhost:5173';
const VALID_PASSWORD = 'StrongPass!2026#Secure';

function parseCookies(setCookieHeaders: string[] | string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!setCookieHeaders) return result;
  const arr = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders];
  for (const header of arr) {
    const firstPart = header.split(';', 1)[0];
    if (!firstPart) continue;
    const eqIndex = firstPart.indexOf('=');
    if (eqIndex <= 0) continue;
    const name = firstPart.slice(0, eqIndex).trim();
    const value = firstPart.slice(eqIndex + 1).trim();
    result[name] = decodeURIComponent(value);
  }
  return result;
}

describe('Suite 1 — Authentication, JWT, Refresh Rotation & Reuse Detection', () => {
  const app = createApp();

  beforeAll(async () => {
    await startTestDb();
  });

  beforeEach(() => {
    setRateLimitStore(new InMemorySlidingWindowStore());
    clearRevokedBeforeCacheForTests();
  });

  afterEach(async () => {
    await clearTestDb();
    postCommitBus.removeAllListeners();
    clearRevokedBeforeCacheForTests();
  });

  afterAll(async () => {
    await stopTestDb();
  });

  describe('Registration, password policy, Argon2id & Credential Hygiene', () => {
    it('enforces strong password rules, rejects mass assignment and NoSQLi, and hashes with Argon2id (19 MiB)', async () => {
      const weakPasswords = [
        'Short1!',
        'alllowercase123!',
        'ALLUPPERCASE123!',
        'NoDigitsHere!!',
        'NoSpecialChar123',
        ' LeadingSpace123!',
        'TrailingSpace123! ',
        'alice.strong99!', // matches email local-part below
        `${'A1!a'.repeat(33)}`, // > 128 chars
      ];

      for (const badPwd of weakPasswords) {
        const res = await request(app).post('/api/v1/auth/register').send({
          email: 'alice.strong99!@example.com',
          password: badPwd,
          fullName: 'Alice Test',
        });
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_ERROR');
      }

      const massAssignRes = await request(app).post('/api/v1/auth/register').send({
        email: 'alice@example.com',
        password: VALID_PASSWORD,
        fullName: 'Alice Test',
        platformRole: 'PLATFORM_SUPER_ADMIN',
      });
      expect(massAssignRes.status).toBe(400);
      expect(massAssignRes.body.error.code).toBe('VALIDATION_ERROR');

      const nosqliRes = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: { $ne: null }, password: VALID_PASSWORD });
      expect(nosqliRes.status).toBe(400);
      expect(nosqliRes.body.error.code).toBe('VALIDATION_ERROR');

      const regRes = await request(app).post('/api/v1/auth/register').send({
        email: 'Alice@Example.com',
        password: VALID_PASSWORD,
        fullName: 'Alice Test',
        phone: '+14155552671',
      });

      expect(regRes.status).toBe(201);
      expect(regRes.body.success).toBe(true);
      expect(regRes.body.data.user.email).toBe('alice@example.com');
      expect(regRes.body.data.user.platformRole).toBe('STANDARD');
      expect(regRes.body.data.user.passwordHash).toBeUndefined();
      expect(JSON.stringify(regRes.body)).not.toContain('passwordHash');
      expect(JSON.stringify(regRes.body)).not.toContain('$argon2id$');
      expect(regRes.body.data.accessToken).toEqual(expect.any(String));
      expect(regRes.body.data.memberships).toEqual([]);

      const setCookies = regRes.headers['set-cookie'] as unknown as string[];
      expect(Array.isArray(setCookies)).toBe(true);
      const rtCookieHeader = setCookies.find((c) => c.startsWith('rt='));
      const csrfCookieHeader = setCookies.find((c) => c.startsWith('csrf_token='));
      expect(rtCookieHeader).toContain('HttpOnly');
      expect(rtCookieHeader).toContain('Path=/api/v1/auth');
      expect(csrfCookieHeader).toBeDefined();
      expect(csrfCookieHeader).not.toContain('HttpOnly');

      const userSafe = await UserModel.findOne({ email: 'alice@example.com' });
      expect(userSafe?.passwordHash).toBeUndefined();
      expect(JSON.stringify(userSafe?.toJSON())).not.toContain('passwordHash');

      const userWithSecret = await UserModel.findOne({ email: 'alice@example.com' }).select(
        '+passwordHash',
      );
      expect(userWithSecret?.passwordHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);

      const outbox = await EmailOutboxModel.findOne({
        userId: userWithSecret!._id,
        templateKey: 'REGISTRATION_CONFIRMATION',
      });
      expect(outbox).not.toBeNull();
      expect(outbox?.toEmail).toBe('alice@example.com');

      const dupRes = await request(app).post('/api/v1/auth/register').send({
        email: 'ALICE@example.com',
        password: VALID_PASSWORD,
        fullName: 'Alice Duplicate',
      });
      expect(dupRes.status).toBe(409);
      expect(dupRes.body.error.code).toBe('DUPLICATE_RESOURCE');
    });

    it('auto-joins an active tenant as CUSTOMER when optional tenantSlug is supplied on register', async () => {
      const ownerId = new Types.ObjectId();
      await TenantModel.create({
        name: 'Zen Clinic',
        slug: 'zen-clinic',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        ownerUserId: ownerId,
      });

      const res = await request(app).post('/api/v1/auth/register').send({
        email: 'patient@example.com',
        password: VALID_PASSWORD,
        fullName: 'Patient Zero',
        tenantSlug: 'zen-clinic',
      });

      expect(res.status).toBe(201);
      expect(res.body.data.memberships).toHaveLength(1);
      expect(res.body.data.memberships[0]).toMatchObject({
        tenantSlug: 'zen-clinic',
        tenantName: 'Zen Clinic',
        role: 'CUSTOMER',
        status: 'ACTIVE',
      });
    });
  });

  describe('Login, Access JWT lifecycle & Socket handshake verification', () => {
    it('returns identical generic 401 errors for bad password, unknown email, and inactive accounts', async () => {
      await request(app).post('/api/v1/auth/register').send({
        email: 'bob@example.com',
        password: VALID_PASSWORD,
        fullName: 'Bob Builder',
      });

      const wrongPwd = await request(app).post('/api/v1/auth/login').send({
        email: 'bob@example.com',
        password: 'WrongPassword123!',
      });
      const unknownEmail = await request(app).post('/api/v1/auth/login').send({
        email: 'nobody@example.com',
        password: VALID_PASSWORD,
      });

      expect(wrongPwd.status).toBe(401);
      expect(unknownEmail.status).toBe(401);
      expect(wrongPwd.body.error.code).toBe('AUTH_INVALID_CREDENTIALS');
      expect(unknownEmail.body.error.code).toBe('AUTH_INVALID_CREDENTIALS');
      expect(wrongPwd.body.error.message).toBe(unknownEmail.body.error.message);

      await UserModel.create({
        email: 'invited-only@example.com',
        fullName: 'Invited Staff',
        status: 'PENDING_INVITE',
        platformRole: 'STANDARD',
      });
      const pendingLogin = await request(app).post('/api/v1/auth/login').send({
        email: 'invited-only@example.com',
        password: VALID_PASSWORD,
      });
      expect(pendingLogin.status).toBe(401);
      expect(pendingLogin.body.error.code).toBe('AUTH_INVALID_CREDENTIALS');
    });

    it('issues 15m JWTs omitting passwordHash/tenant roles, rejects expired/suspended tokens, and verifies socket tokens', async () => {
      const regRes = await request(app).post('/api/v1/auth/register').send({
        email: 'carol@example.com',
        password: VALID_PASSWORD,
        fullName: 'Carol Danvers',
      });
      const userId = regRes.body.data.user.id as string;

      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email: 'carol@example.com',
        password: VALID_PASSWORD,
      });
      expect(loginRes.status).toBe(200);

      const accessToken = loginRes.body.data.accessToken as string;
      const decoded = jwt.verify(accessToken, env.JWT_ACCESS_SECRET) as jwt.JwtPayload;
      expect(decoded.sub).toBe(userId);
      expect(decoded.pr).toBe('STANDARD');
      expect(decoded.jti).toEqual(expect.any(String));
      expect(decoded.exp! - decoded.iat!).toBe(900); // 15m exact
      expect(decoded).not.toHaveProperty('passwordHash');
      expect(decoded).not.toHaveProperty('role');

      const meRes = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${accessToken}`);
      expect(meRes.status).toBe(200);
      expect(meRes.body.data.user.email).toBe('carol@example.com');

      const socketAuth = await verifyAccessTokenForSocket(accessToken);
      expect(socketAuth.userId).toBe(userId);
      expect(socketAuth.platformRole).toBe('STANDARD');

      // requirePlatformSuperAdmin rejects STANDARD and allows PLATFORM_SUPER_ADMIN
      const stdPlatformRes = await request(app)
        .get('/api/v1/platform/tenants')
        .set('Authorization', `Bearer ${accessToken}`);
      expect(stdPlatformRes.status).toBe(403);
      expect(stdPlatformRes.body.error.code).toBe('FORBIDDEN');

      await UserModel.updateOne(
        { _id: userId },
        { $set: { platformRole: 'PLATFORM_SUPER_ADMIN' } },
      );
      const adminPlatformRes = await request(app)
        .get('/api/v1/platform/tenants')
        .set('Authorization', `Bearer ${accessToken}`);
      expect(adminPlatformRes.status).toBe(200);

      // Expired Access JWT
      const nowSec = Math.floor(Date.now() / 1000);
      const expiredToken = jwt.sign(
        {
          sub: userId,
          pr: 'STANDARD',
          jti: crypto.randomUUID(),
          iat: nowSec - 1200,
          exp: nowSec - 60,
        },
        env.JWT_ACCESS_SECRET,
        { algorithm: 'HS256' },
      );

      const expiredMe = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${expiredToken}`);
      expect(expiredMe.status).toBe(401);
      expect(expiredMe.body.error.code).toBe('AUTH_TOKEN_EXPIRED');

      await expect(verifyAccessTokenForSocket(expiredToken)).rejects.toMatchObject({
        code: 'AUTH_TOKEN_EXPIRED',
        statusCode: 401,
      });

      // Suspended user rejected immediately on existing valid JWT
      await UserModel.updateOne({ _id: userId }, { $set: { status: 'SUSPENDED' } });
      const suspendedMe = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${accessToken}`);
      expect(suspendedMe.status).toBe(401);
    });
  });

  describe('CSRF checks, Refresh Token Rotation & Family Reuse Detection', () => {
    it('enforces Origin + X-CSRF-Token on /csrf, /refresh, and /logout', async () => {
      const badCsrfGet = await request(app).get('/api/v1/auth/csrf');
      expect(badCsrfGet.status).toBe(403);
      expect(badCsrfGet.body.error.code).toBe('CSRF_ORIGIN_MISMATCH');

      const goodCsrfGet = await request(app).get('/api/v1/auth/csrf').set('Origin', TEST_ORIGIN);
      expect(goodCsrfGet.status).toBe(200);
      expect(goodCsrfGet.body.data.csrfToken).toEqual(expect.any(String));

      const badOriginRefresh = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', 'https://evil.example.com');
      expect(badOriginRefresh.status).toBe(403);
      expect(badOriginRefresh.body.error.code).toBe('FORBIDDEN');

      const badRefererRefresh = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Referer', 'https://evil.example.com/attack');
      expect(badRefererRefresh.status).toBe(403);
      expect(badRefererRefresh.body.error.code).toBe('CSRF_ORIGIN_MISMATCH');

      const missingOriginLogout = await request(app).post('/api/v1/auth/logout');
      expect(missingOriginLogout.status).toBe(403);
      expect(missingOriginLogout.body.error.code).toBe('CSRF_ORIGIN_MISMATCH');

      const missingTokenRefresh = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', ['csrf_token=token-123'])
        .set('X-CSRF-Token', 'wrong-token');
      expect(missingTokenRefresh.status).toBe(403);
      expect(missingTokenRefresh.body.error.code).toBe('CSRF_TOKEN_INVALID');

      const missingTokenLogout = await request(app)
        .post('/api/v1/auth/logout')
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', ['csrf_token=token-123'])
        .set('X-CSRF-Token', 'wrong-token');
      expect(missingTokenLogout.status).toBe(403);
      expect(missingTokenLogout.body.error.code).toBe('CSRF_TOKEN_INVALID');
    });

    it('rotates refresh tokens atomically and revokes entire family + writes AuditLog on reuse', async () => {
      await request(app).post('/api/v1/auth/register').send({
        email: 'dave@example.com',
        password: VALID_PASSWORD,
        fullName: 'Dave Security',
      });

      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email: 'dave@example.com',
        password: VALID_PASSWORD,
      });
      const loginCookies = parseCookies(loginRes.headers['set-cookie']);
      const rt1 = loginCookies.rt!;
      const csrf1 = loginCookies.csrf_token!;
      expect(rt1).toBeDefined();
      expect(csrf1).toBeDefined();

      const rt1Hash = crypto.createHash('sha256').update(rt1, 'utf8').digest('hex');
      const rt1DocBefore = await RefreshSessionModel.findOne({ tokenHash: rt1Hash });
      expect(rt1DocBefore).not.toBeNull();
      expect(rt1DocBefore?.revokedAt).toBeNull();
      expect(rt1DocBefore!.ttlCleanupAt.getTime()).toBeGreaterThan(
        rt1DocBefore!.expiresAt.getTime(),
      );
      const familyId = rt1DocBefore!.familyId;

      // Rotate RT1 -> RT2
      const refresh1 = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', [`rt=${rt1}`, `csrf_token=${csrf1}`])
        .set('X-CSRF-Token', csrf1);

      expect(refresh1.status).toBe(200);
      expect(refresh1.body.data.accessToken).toEqual(expect.any(String));
      const refreshCookies = parseCookies(refresh1.headers['set-cookie']);
      const rt2 = refreshCookies.rt!;
      expect(rt2).toBeDefined();
      expect(rt2).not.toBe(rt1);

      const rt1DocAfter = await RefreshSessionModel.findOne({ tokenHash: rt1Hash });
      const rt2Hash = crypto.createHash('sha256').update(rt2, 'utf8').digest('hex');
      const rt2Doc = await RefreshSessionModel.findOne({ tokenHash: rt2Hash });

      expect(rt1DocAfter).not.toBeNull();
      expect(rt1DocAfter?.revokedReason).toBe('ROTATED');
      expect(rt1DocAfter?.replacedBySessionId?.toString()).toBe(rt2Doc?._id.toString());
      expect(rt2Doc?.parentSessionId?.toString()).toBe(rt1DocAfter?._id.toString());
      expect(rt2Doc?.familyId).toBe(familyId);

      // Replay RT1 -> triggers family reuse detection
      const replayRes = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', [`rt=${rt1}`, `csrf_token=${csrf1}`])
        .set('X-CSRF-Token', csrf1);

      expect(replayRes.status).toBe(401);
      expect(replayRes.body.error.code).toBe('AUTH_TOKEN_REUSE_DETECTED');

      const rt2AfterReuse = await RefreshSessionModel.findOne({ tokenHash: rt2Hash });
      expect(rt2AfterReuse?.revokedAt).not.toBeNull();
      expect(rt2AfterReuse?.revokedReason).toBe('REUSE_DETECTED');

      const reuseAudit = await AuditLogModel.findOne({
        action: 'REFRESH_TOKEN_REUSE_DETECTED',
        resourceType: 'RefreshSession',
        resourceId: familyId,
      });
      expect(reuseAudit).not.toBeNull();
      expect(reuseAudit?.actorRole).toBe('USER');

      // Victim's RT2 is now permanently rejected
      const rt2Attempt = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', [`rt=${rt2}`, `csrf_token=${csrf1}`])
        .set('X-CSRF-Token', csrf1);
      expect(rt2Attempt.status).toBe(401);
      expect(rt2Attempt.body.error.code).toBe('AUTH_TOKEN_REUSE_DETECTED');
    });

    it('rejects expired refresh tokens and session families past 30-day max lifetime', async () => {
      await request(app).post('/api/v1/auth/register').send({
        email: 'expiry@example.com',
        password: VALID_PASSWORD,
        fullName: 'Expiry Check',
      });

      const login1 = await request(app).post('/api/v1/auth/login').send({
        email: 'expiry@example.com',
        password: VALID_PASSWORD,
      });
      const c1 = parseCookies(login1.headers['set-cookie']);
      const hash1 = crypto.createHash('sha256').update(c1.rt!, 'utf8').digest('hex');

      await RefreshSessionModel.updateOne(
        { tokenHash: hash1 },
        { $set: { expiresAt: new Date(Date.now() - 1000) } },
      );

      const expiredRes = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', [`rt=${c1.rt}`, `csrf_token=${c1.csrf_token}`])
        .set('X-CSRF-Token', c1.csrf_token!);
      expect(expiredRes.status).toBe(401);
      expect(expiredRes.body.error.code).toBe('AUTH_REFRESH_EXPIRED');

      const login2 = await request(app).post('/api/v1/auth/login').send({
        email: 'expiry@example.com',
        password: VALID_PASSWORD,
      });
      const c2 = parseCookies(login2.headers['set-cookie']);
      const hash2 = crypto.createHash('sha256').update(c2.rt!, 'utf8').digest('hex');

      await RefreshSessionModel.updateOne(
        { tokenHash: hash2 },
        { $set: { ttlCleanupAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000) } },
      );

      const maxLifeRes = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', [`rt=${c2.rt}`, `csrf_token=${c2.csrf_token}`])
        .set('X-CSRF-Token', c2.csrf_token!);
      expect(maxLifeRes.status).toBe(401);
      expect(maxLifeRes.body.error.code).toBe('AUTH_REFRESH_EXPIRED');
    });
  });

  describe('Logout, Logout-All, Password Change & Password Reset', () => {
    it('revokes single family on /logout and revokes all families + active JWTs on /logout-all', async () => {
      const regRes = await request(app).post('/api/v1/auth/register').send({
        email: 'eve@example.com',
        password: VALID_PASSWORD,
        fullName: 'Eve MultiDevice',
      });
      const userId = regRes.body.data.user.id as string;
      const c1 = parseCookies(regRes.headers['set-cookie']);

      const login2 = await request(app).post('/api/v1/auth/login').send({
        email: 'eve@example.com',
        password: VALID_PASSWORD,
      });
      const at2 = login2.body.data.accessToken as string;
      const c2 = parseCookies(login2.headers['set-cookie']);

      // Single logout on device 1 does not revoke device 2
      const logout1 = await request(app)
        .post('/api/v1/auth/logout')
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', [`rt=${c1.rt}`, `csrf_token=${c1.csrf_token}`])
        .set('X-CSRF-Token', c1.csrf_token!);
      expect(logout1.status).toBe(204);

      const meDevice2 = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${at2}`);
      expect(meDevice2.status).toBe(200);

      // Login device 3 then trigger logout-all
      const login3 = await request(app).post('/api/v1/auth/login').send({
        email: 'eve@example.com',
        password: VALID_PASSWORD,
      });
      const at3 = login3.body.data.accessToken as string;
      const c3 = parseCookies(login3.headers['set-cookie']);

      const logoutAllRes = await request(app)
        .post('/api/v1/auth/logout-all')
        .set('Authorization', `Bearer ${at3}`);
      expect(logoutAllRes.status).toBe(204);

      const activeSessions = await RefreshSessionModel.countDocuments({
        userId: new Types.ObjectId(userId),
        revokedAt: null,
      });
      expect(activeSessions).toBe(0);

      // Existing 15m JWTs are rejected immediately
      const rejectedMe2 = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${at2}`);
      const rejectedMe3 = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${at3}`);
      expect(rejectedMe2.status).toBe(401);
      expect(rejectedMe3.status).toBe(401);

      const refreshAfterAll = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', [`rt=${c2.rt}`, `csrf_token=${c2.csrf_token}`])
        .set('X-CSRF-Token', c2.csrf_token!);
      expect(refreshAfterAll.status).toBe(401);

      const refreshAfterAll3 = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', [`rt=${c3.rt}`, `csrf_token=${c3.csrf_token}`])
        .set('X-CSRF-Token', c3.csrf_token!);
      expect(refreshAfterAll3.status).toBe(401);

      // Re-login immediately works with fresh JWT
      const relogin = await request(app).post('/api/v1/auth/login').send({
        email: 'eve@example.com',
        password: VALID_PASSWORD,
      });
      expect(relogin.status).toBe(200);
      const freshMe = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${relogin.body.data.accessToken}`);
      expect(freshMe.status).toBe(200);
    });

    it('invalidates prior JWTs and refresh sessions on /change-password and /reset-password (single-use)', async () => {
      const regRes = await request(app).post('/api/v1/auth/register').send({
        email: 'frank@example.com',
        password: VALID_PASSWORD,
        fullName: 'Frank Reset',
      });
      const at1 = regRes.body.data.accessToken as string;
      const c1 = parseCookies(regRes.headers['set-cookie']);

      const badChange = await request(app)
        .post('/api/v1/auth/change-password')
        .set('Authorization', `Bearer ${at1}`)
        .send({
          currentPassword: 'WrongCurrentPassword1!',
          newPassword: 'BrandNewPass!2026#99',
        });
      expect(badChange.status).toBe(401);

      const newPassword1 = 'ChangedPass!2026#One';
      const changeRes = await request(app)
        .post('/api/v1/auth/change-password')
        .set('Authorization', `Bearer ${at1}`)
        .send({
          currentPassword: VALID_PASSWORD,
          newPassword: newPassword1,
        });
      expect(changeRes.status).toBe(200);

      // Old JWT immediately invalidated by passwordChangedAt
      const oldJwtRes = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${at1}`);
      expect(oldJwtRes.status).toBe(401);
      expect(oldJwtRes.body.error.code).toBe('AUTH_TOKEN_EXPIRED');

      // Old refresh cookie revoked
      const oldRtRes = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', [`rt=${c1.rt}`, `csrf_token=${c1.csrf_token}`])
        .set('X-CSRF-Token', c1.csrf_token!);
      expect(oldRtRes.status).toBe(401);

      // Forgot password uniform response on unknown email
      const unknownForgot = await request(app)
        .post('/api/v1/auth/forgot-password')
        .send({ email: 'doesnotexist@example.com' });
      expect(unknownForgot.status).toBe(202);

      // Forgot password on Frank enqueues PASSWORD_RESET
      const knownForgot = await request(app)
        .post('/api/v1/auth/forgot-password')
        .set('Origin', TEST_ORIGIN)
        .send({ email: 'frank@example.com' });
      expect(knownForgot.status).toBe(202);
      expect(knownForgot.body.data.message).toBe(unknownForgot.body.data.message);

      const resetOutbox = await EmailOutboxModel.findOne({
        toEmail: 'frank@example.com',
        templateKey: 'PASSWORD_RESET',
      });
      expect(resetOutbox).not.toBeNull();
      const resetUrl = new URL(String(resetOutbox!.templatePayload.resetUrl));
      const resetToken = resetUrl.searchParams.get('token')!;
      expect(resetToken).toBeTruthy();

      // Login with changed password to create active session/JWT before reset
      const loginBeforeReset = await request(app).post('/api/v1/auth/login').send({
        email: 'frank@example.com',
        password: newPassword1,
      });
      expect(loginBeforeReset.status).toBe(200);
      const at2 = loginBeforeReset.body.data.accessToken as string;

      const newPassword2 = 'FinalResetPass!2026#Two';
      const resetRes = await request(app).post('/api/v1/auth/reset-password').send({
        token: resetToken,
        newPassword: newPassword2,
      });
      expect(resetRes.status).toBe(200);

      // Token replay MUST fail (single-use pwdAt guard)
      const replayReset = await request(app).post('/api/v1/auth/reset-password').send({
        token: resetToken,
        newPassword: 'AnotherResetPass!2026#3',
      });
      expect(replayReset.status).toBe(401);
      expect(replayReset.body.error.code).toBe('AUTH_TOKEN_EXPIRED');

      // AT2 issued before reset is now rejected
      const staleJwtAfterReset = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${at2}`);
      expect(staleJwtAfterReset.status).toBe(401);

      // New password logs in cleanly
      const finalLogin = await request(app).post('/api/v1/auth/login').send({
        email: 'frank@example.com',
        password: newPassword2,
      });
      expect(finalLogin.status).toBe(200);
    });
  });

  describe('Invitation acceptance (PENDING_INVITE vs ACTIVE) & Rate Limiting', () => {
    it('activates PENDING_INVITE user with password, and never overwrites passwordHash of existing ACTIVE user', async () => {
      const ownerId = new Types.ObjectId();
      const tenant = await TenantModel.create({
        name: 'Studio Alpha',
        slug: 'studio-alpha',
        timezone: 'UTC',
        currency: 'USD',
        ownerUserId: ownerId,
      });

      // 1. Brand-new PENDING_INVITE user
      const pendingUser = await UserModel.create({
        email: 'new-provider@example.com',
        fullName: 'Invited Provider',
        status: 'PENDING_INVITE',
        platformRole: 'STANDARD',
      });
      const pendingMembership = await TenantMembershipModel.create({
        tenantId: tenant._id,
        userId: pendingUser._id,
        role: 'PROVIDER',
        status: 'INVITED',
        invitedByUserId: ownerId,
      });

      const pendingInviteToken = signInvitationActionToken({
        userId: pendingUser._id,
        tenantId: tenant._id,
        membershipId: pendingMembership._id,
      }).token;

      const missingPwdAccept = await request(app)
        .post('/api/v1/auth/invitations/accept')
        .send({ token: pendingInviteToken });
      expect(missingPwdAccept.status).toBe(400);

      const acceptPendingRes = await request(app).post('/api/v1/auth/invitations/accept').send({
        token: pendingInviteToken,
        fullName: 'Dr. Nina Provider',
        password: VALID_PASSWORD,
      });
      expect(acceptPendingRes.status).toBe(200);
      expect(acceptPendingRes.body.data.user.status).toBe('ACTIVE');
      expect(acceptPendingRes.body.data.user.fullName).toBe('Dr. Nina Provider');
      expect(acceptPendingRes.body.data.membership.status).toBe('ACTIVE');
      expect(acceptPendingRes.body.data.accessToken).toEqual(expect.any(String));

      // Replay fails because membership is no longer INVITED
      const replayPending = await request(app).post('/api/v1/auth/invitations/accept').send({
        token: pendingInviteToken,
        password: 'DifferentPassword!2026',
      });
      expect(replayPending.status).toBe(409);

      // 2. Already-ACTIVE user invited to another tenant
      const regExisting = await request(app).post('/api/v1/auth/register').send({
        email: 'existing-active@example.com',
        password: VALID_PASSWORD,
        fullName: 'Existing Active',
      });
      const existingUserId = regExisting.body.data.user.id as string;
      const existingAt = regExisting.body.data.accessToken as string;
      const beforeHashDoc = await UserModel.findById(existingUserId).select('+passwordHash');

      const invitedMembership2 = await TenantMembershipModel.create({
        tenantId: tenant._id,
        userId: new Types.ObjectId(existingUserId),
        role: 'TENANT_ADMIN',
        status: 'INVITED',
        invitedByUserId: ownerId,
      });

      const activeInviteToken = signInvitationActionToken({
        userId: existingUserId,
        tenantId: tenant._id,
        membershipId: invitedMembership2._id,
      }).token;

      const acceptActiveRes = await request(app)
        .post('/api/v1/auth/invitations/accept')
        .set('Authorization', `Bearer ${existingAt}`)
        .send({
          token: activeInviteToken,
          fullName: 'Should Be Ignored',
          password: 'IgnoredOverwritePass!2026',
        });

      expect(acceptActiveRes.status).toBe(200);
      expect(acceptActiveRes.body.data.membership.status).toBe('ACTIVE');
      expect(acceptActiveRes.body.data.user.fullName).toBe('Existing Active');

      const afterHashDoc = await UserModel.findById(existingUserId).select('+passwordHash');
      expect(afterHashDoc?.passwordHash).toBe(beforeHashDoc?.passwordHash);

      // Original password still logs in; ignored password fails
      const origLogin = await request(app).post('/api/v1/auth/login').send({
        email: 'existing-active@example.com',
        password: VALID_PASSWORD,
      });
      expect(origLogin.status).toBe(200);

      const ignoredLogin = await request(app).post('/api/v1/auth/login').send({
        email: 'existing-active@example.com',
        password: 'IgnoredOverwritePass!2026',
      });
      expect(ignoredLogin.status).toBe(401);
    });

    it('enforces authStrict rate limit (10/15m) and returns 429 + Retry-After', async () => {
      const targetEmail = `burst-${mongoose.Types.ObjectId.createFromTime(Date.now()).toString()}@example.com`;
      for (let i = 0; i < 10; i += 1) {
        const res = await request(app).post('/api/v1/auth/login').send({
          email: targetEmail,
          password: 'WrongPassword123!',
        });
        expect(res.status).toBe(401);
      }

      const limited = await request(app).post('/api/v1/auth/login').send({
        email: targetEmail,
        password: 'WrongPassword123!',
      });
      expect(limited.status).toBe(429);
      expect(limited.body.error.code).toBe('RATE_LIMITED');
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    });
  });
});
