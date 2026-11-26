import type { Express } from 'express';
import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { createApp } from '../src/app';
import { sendSuccess } from '../src/core/http';
import { AuditLogModel } from '../src/modules/audit/audit-log.model';
import { requireAuth } from '../src/modules/identity/auth.middleware';
import { UserModel } from '../src/modules/identity/user.model';
import { EmailOutboxModel } from '../src/modules/notifications/email-outbox.model';
import {
  requireTenantRole,
  resolveTenantFromParamsOrHeader,
} from '../src/modules/tenants/tenant.middleware';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.helper';

const STRONG_PASSWORD_1 = 'StrongPass!2026A';
const STRONG_PASSWORD_2 = 'AnotherStrong!2026B';

interface AuthPayload {
  user: { id: string; email: string; fullName: string; platformRole: string; status: string };
  accessToken: string;
  memberships: Array<{
    membershipId?: string;
    tenantId: string;
    tenantSlug: string;
    tenantName: string;
    role: string;
    status: string;
  }>;
}

async function registerAccount(
  app: Express,
  input: { email: string; password?: string; fullName: string; tenantSlug?: string },
): Promise<AuthPayload> {
  const res = await request(app)
    .post('/api/v1/auth/register')
    .send({
      email: input.email,
      password: input.password ?? STRONG_PASSWORD_1,
      fullName: input.fullName,
      ...(input.tenantSlug ? { tenantSlug: input.tenantSlug } : {}),
    })
    .expect(201);

  return res.body.data as AuthPayload;
}

async function loginAccount(
  app: Express,
  email: string,
  password: string = STRONG_PASSWORD_1,
): Promise<AuthPayload> {
  const res = await request(app).post('/api/v1/auth/login').send({ email, password }).expect(200);
  return res.body.data as AuthPayload;
}

function extractInviteToken(outbox: { templatePayload?: Record<string, unknown> } | null): string {
  const inviteUrl = outbox?.templatePayload?.inviteUrl;
  if (typeof inviteUrl !== 'string') {
    throw new Error('Expected string inviteUrl in EmailOutbox templatePayload');
  }
  const token = new URL(inviteUrl).searchParams.get('token');
  if (!token) {
    throw new Error('Expected token query param in inviteUrl');
  }
  return token;
}

describe('Suite 2 — Multi-Tenant Isolation, Discovery & 4-Role RBAC Foundation', () => {
  let app: Express;

  beforeAll(async () => {
    await startTestDb();
    app = createApp({
      mountExtraRoutes(expressApp) {
        expressApp.get(
          '/api/v1/test-probe/tenant-context',
          requireAuth,
          resolveTenantFromParamsOrHeader,
          requireTenantRole('TENANT_ADMIN', 'PROVIDER', 'CUSTOMER'),
          (req, res) => {
            sendSuccess(res, {
              tenantId: req.tenant!._id.toString(),
              tenantSlug: req.tenant!.slug,
              role: req.tenantMembership!.role,
              userId: req.tenantMembership!.userId.toString(),
            });
          },
        );
      },
    });
  });

  afterEach(async () => {
    await clearTestDb();
  });

  afterAll(async () => {
    await stopTestDb();
  });

  it('supports tenant onboarding, reserved slug rejection, and public discovery', async () => {
    const owner = await registerAccount(app, {
      email: 'owner.alpha@example.com',
      fullName: 'Alpha Owner',
    });

    // Reserved slug rejected
    const reservedRes = await request(app)
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({
        name: 'Reserved Platform',
        slug: 'admin',
        timezone: 'UTC',
        currency: 'USD',
      })
      .expect(400);
    expect(reservedRes.body.error.code).toBe('VALIDATION_ERROR');

    // Invalid IANA offset timezone rejected
    await request(app)
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({
        name: 'Bad TZ Clinic',
        slug: 'bad-tz-clinic',
        timezone: 'UTC+05:30',
        currency: 'INR',
      })
      .expect(400);

    // Non-HTTPS logoUrl rejected
    await request(app)
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({
        name: 'Insecure Logo Clinic',
        slug: 'insecure-logo',
        logoUrl: 'http://example.com/logo.png',
        timezone: 'UTC',
        currency: 'USD',
      })
      .expect(400);

    // Valid creation creates Tenant + TENANT_ADMIN membership + AuditLog atomically
    const createAlpha = await request(app)
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({
        name: 'Alpha Health Clinic',
        slug: 'alpha-clinic',
        category: 'CLINIC',
        description: 'Multi-specialty health & wellness clinic',
        logoUrl: 'https://cdn.example.com/alpha.png',
        contact: { email: 'care@alpha.example.com', phone: '+14155550101' },
        address: { city: 'San Francisco', country: 'US' },
        timezone: 'America/New_York',
        currency: 'USD',
        bookingSettings: {
          defaultHoldMinutes: 15,
          minNoticeMinutes: 30,
          maxAdvanceBookingDays: 90,
          cancellationWindowMinutes: 180,
        },
        paymentConfig: {
          enabledGateways: ['STRIPE'],
          defaultGateway: 'STRIPE',
        },
        branding: {
          supportEmail: 'support@alpha.example.com',
          primaryColor: '#0F172A',
        },
      })
      .expect(201);

    expect(createAlpha.body.data.tenant.slug).toBe('alpha-clinic');
    expect(createAlpha.body.data.tenant.status).toBe('ACTIVE');
    expect(createAlpha.body.data.tenant.bookingSettings.slotStepMinutes).toBe(15);
    expect(createAlpha.body.data.membership.role).toBe('TENANT_ADMIN');
    expect(createAlpha.body.data.membership.status).toBe('ACTIVE');

    // Duplicate slug rejected 409
    await request(app)
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({
        name: 'Duplicate Alpha',
        slug: 'alpha-clinic',
        timezone: 'UTC',
        currency: 'USD',
      })
      .expect(409);

    // Create second tenant in different category
    await request(app)
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({
        name: 'Zen Fitness Studio',
        slug: 'zen-fitness',
        category: 'FITNESS',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
      })
      .expect(201);

    // Public discovery filters by category & safe search query q (including regex metacharacters)
    const allPublic = await request(app).get('/api/v1/t').expect(200);
    expect(allPublic.body.data).toHaveLength(2);
    expect(allPublic.body.meta.total).toBe(2);

    const clinicFiltered = await request(app).get('/api/v1/t?category=CLINIC').expect(200);
    expect(clinicFiltered.body.data).toHaveLength(1);
    expect(clinicFiltered.body.data[0].slug).toBe('alpha-clinic');

    const queryFiltered = await request(app).get('/api/v1/t?q=Fitness').expect(200);
    expect(queryFiltered.body.data).toHaveLength(1);
    expect(queryFiltered.body.data[0].slug).toBe('zen-fitness');

    const regexCharsSafe = await request(app)
      .get('/api/v1/t?q=' + encodeURIComponent('health &'))
      .expect(200);
    expect(regexCharsSafe.body.data).toHaveLength(1);

    // Public profile
    const publicProfile = await request(app).get('/api/v1/t/alpha-clinic').expect(200);
    expect(publicProfile.body.data.name).toBe('Alpha Health Clinic');
    expect(publicProfile.body.data.enabledGateways).toEqual(['STRIPE']);
    expect(publicProfile.body.data.ownerUserId).toBeUndefined();

    // Missing slug -> 404 TENANT_NOT_FOUND
    const missingProfile = await request(app).get('/api/v1/t/does-not-exist').expect(404);
    expect(missingProfile.body.error.code).toBe('TENANT_NOT_FOUND');
  });

  it('handles idempotent customer join, preserves higher roles, and blocks suspended members', async () => {
    const adminA = await registerAccount(app, {
      email: 'admin.a@example.com',
      fullName: 'Admin A',
    });
    const tenantBRes = await request(app)
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${adminA.accessToken}`)
      .send({
        name: 'Beta Coaching',
        slug: 'beta-coaching',
        category: 'COACHING',
        timezone: 'UTC',
        currency: 'USD',
      })
      .expect(201);
    const tenantBId = tenantBRes.body.data.tenant._id as string;

    // Admin calling join on own tenant preserves TENANT_ADMIN role (200)
    const adminSelfJoin = await request(app)
      .post('/api/v1/t/beta-coaching/join')
      .set('Authorization', `Bearer ${adminA.accessToken}`)
      .expect(200);
    expect(adminSelfJoin.body.data.membership.role).toBe('TENANT_ADMIN');

    // Separate user joins Beta as CUSTOMER
    const customer = await registerAccount(app, {
      email: 'cust.join@example.com',
      fullName: 'Joining Customer',
    });

    const firstJoin = await request(app)
      .post('/api/v1/t/beta-coaching/join')
      .set('Authorization', `Bearer ${customer.accessToken}`)
      .expect(201);
    expect(firstJoin.body.data.membership.role).toBe('CUSTOMER');
    expect(firstJoin.body.data.membership.status).toBe('ACTIVE');
    const customerMembershipId = firstJoin.body.data.membership._id as string;

    // Second join is idempotent (200)
    const secondJoin = await request(app)
      .post('/api/v1/t/beta-coaching/join')
      .set('Authorization', `Bearer ${customer.accessToken}`)
      .expect(200);
    expect(secondJoin.body.data.membership._id).toBe(customerMembershipId);

    // Suspend the customer membership
    await request(app)
      .patch(`/api/v1/tenants/${tenantBId}/members/${customerMembershipId}`)
      .set('Authorization', `Bearer ${adminA.accessToken}`)
      .send({ status: 'SUSPENDED' })
      .expect(200);

    // Suspended member cannot rejoin (403)
    const suspendedJoin = await request(app)
      .post('/api/v1/t/beta-coaching/join')
      .set('Authorization', `Bearer ${customer.accessToken}`)
      .expect(403);
    expect(suspendedJoin.body.error.code).toBe('TENANT_ACCESS_DENIED');
  });

  it('handles staff invitations for new PENDING_INVITE users vs existing ACTIVE users without overwriting passwordHash', async () => {
    const admin = await registerAccount(app, {
      email: 'invite.admin@example.com',
      fullName: 'Invite Admin',
    });
    const tenantRes = await request(app)
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({
        name: 'Care Clinic',
        slug: 'care-clinic',
        timezone: 'UTC',
        currency: 'USD',
      })
      .expect(201);
    const tenantId = tenantRes.body.data.tenant._id as string;

    // 1. Invite brand-new user (PENDING_INVITE)
    const inviteNewRes = await request(app)
      .post(`/api/v1/tenants/${tenantId}/members/invite`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({
        email: 'new.staff@example.com',
        role: 'PROVIDER',
        fullName: 'Dr. New Staff',
      })
      .expect(201);

    expect(inviteNewRes.body.data.membership.status).toBe('INVITED');
    expect(inviteNewRes.body.data.membership.role).toBe('PROVIDER');
    expect(inviteNewRes.body.data.user.status).toBe('PENDING_INVITE');
    expect(JSON.stringify(inviteNewRes.body)).not.toContain('passwordHash');

    // Duplicate invite while INVITED rejected 409
    await request(app)
      .post(`/api/v1/tenants/${tenantId}/members/invite`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({ email: 'new.staff@example.com', role: 'PROVIDER' })
      .expect(409);

    // Extract invitation token from EmailOutbox
    const newInviteOutbox = await EmailOutboxModel.findOne({
      toEmail: 'new.staff@example.com',
      templateKey: 'USER_INVITATION',
    }).lean();
    expect(newInviteOutbox).toBeTruthy();
    const newInviteToken = extractInviteToken(newInviteOutbox);
    expect(newInviteToken).toBeTruthy();

    // Admin cannot directly flip INVITED -> ACTIVE bypassing invitation token
    await request(app)
      .patch(`/api/v1/tenants/${tenantId}/members/${inviteNewRes.body.data.membership._id}`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({ status: 'ACTIVE' })
      .expect(409);

    // Pending invite user cannot login before accepting
    await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'new.staff@example.com', password: STRONG_PASSWORD_2 })
      .expect(401);

    // Pending invite acceptance requires password
    await request(app)
      .post('/api/v1/auth/invitations/accept')
      .send({ token: newInviteToken })
      .expect(400);

    // Accept invitation with password
    const acceptNewRes = await request(app)
      .post('/api/v1/auth/invitations/accept')
      .send({
        token: newInviteToken,
        fullName: 'Dr. Activated Staff',
        password: STRONG_PASSWORD_2,
      })
      .expect(200);
    expect(acceptNewRes.body.data.user.status).toBe('ACTIVE');
    expect(acceptNewRes.body.data.membership.status).toBe('ACTIVE');
    expect(acceptNewRes.body.data.accessToken).toBeTruthy();

    // Replay of already-accepted invitation token fails
    await request(app)
      .post('/api/v1/auth/invitations/accept')
      .send({
        token: newInviteToken,
        password: STRONG_PASSWORD_2,
      })
      .expect(409);

    // Newly activated staff can now log in
    await loginAccount(app, 'new.staff@example.com', STRONG_PASSWORD_2);

    // 2. Invite an already-ACTIVE user
    const existingActive = await registerAccount(app, {
      email: 'existing.active@example.com',
      password: STRONG_PASSWORD_1,
      fullName: 'Existing Active',
    });

    const inviteExistingRes = await request(app)
      .post(`/api/v1/tenants/${tenantId}/members/invite`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({
        email: 'existing.active@example.com',
        role: 'TENANT_ADMIN',
      })
      .expect(201);
    expect(inviteExistingRes.body.data.user.status).toBe('ACTIVE');
    expect(inviteExistingRes.body.data.membership.status).toBe('INVITED');

    const existingOutbox = await EmailOutboxModel.findOne({
      toEmail: 'existing.active@example.com',
      templateKey: 'USER_INVITATION',
    }).lean();
    const existingToken = extractInviteToken(existingOutbox);

    // Different signed-in caller cannot accept someone else's invitation
    await request(app)
      .post('/api/v1/auth/invitations/accept')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({ token: existingToken })
      .expect(403);

    // Even if a password payload is sent for an already-ACTIVE user, passwordHash MUST NOT be overwritten
    const acceptExistingRes = await request(app)
      .post('/api/v1/auth/invitations/accept')
      .set('Authorization', `Bearer ${existingActive.accessToken}`)
      .send({
        token: existingToken,
        password: STRONG_PASSWORD_2,
      })
      .expect(200);
    expect(acceptExistingRes.body.data.membership.status).toBe('ACTIVE');
    expect(acceptExistingRes.body.data.membership.role).toBe('TENANT_ADMIN');

    // Original password still works; attempted overwrite password MUST fail
    await loginAccount(app, 'existing.active@example.com', STRONG_PASSWORD_1);
    await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'existing.active@example.com', password: STRONG_PASSWORD_2 })
      .expect(401);
  });

  it('enforces 4-role RBAC matrix, cross-tenant isolation, IDOR protection, header resolution & last-admin guard', async () => {
    // Seed Tenant A and Tenant B
    const adminA = await registerAccount(app, {
      email: 'admin.alpha@example.com',
      fullName: 'Admin Alpha',
    });
    const adminB = await registerAccount(app, {
      email: 'admin.beta@example.com',
      fullName: 'Admin Beta',
    });
    const superAdmin = await registerAccount(app, {
      email: 'super.admin@example.com',
      fullName: 'Platform Super Admin',
    });
    await UserModel.updateOne(
      { _id: new Types.ObjectId(superAdmin.user.id) },
      { $set: { platformRole: 'PLATFORM_SUPER_ADMIN' } },
    );

    const tenantARes = await request(app)
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${adminA.accessToken}`)
      .send({ name: 'Alpha Clinic', slug: 'alpha-clinic', timezone: 'UTC', currency: 'USD' })
      .expect(201);
    const tenantAId = tenantARes.body.data.tenant._id as string;
    const adminAMembershipId = tenantARes.body.data.membership._id as string;

    const tenantBRes = await request(app)
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${adminB.accessToken}`)
      .send({ name: 'Beta Clinic', slug: 'beta-clinic', timezone: 'UTC', currency: 'USD' })
      .expect(201);
    const tenantBId = tenantBRes.body.data.tenant._id as string;
    const adminBMembershipId = tenantBRes.body.data.membership._id as string;

    // Provider A (via invite + accept)
    const providerUser = await registerAccount(app, {
      email: 'provider.alpha@example.com',
      fullName: 'Provider Alpha',
    });
    await request(app)
      .post(`/api/v1/tenants/${tenantAId}/members/invite`)
      .set('Authorization', `Bearer ${adminA.accessToken}`)
      .send({ email: 'provider.alpha@example.com', role: 'PROVIDER' })
      .expect(201);
    const providerOutbox = await EmailOutboxModel.findOne({
      toEmail: 'provider.alpha@example.com',
      templateKey: 'USER_INVITATION',
    }).lean();
    const providerToken = extractInviteToken(providerOutbox);
    const acceptProv = await request(app)
      .post('/api/v1/auth/invitations/accept')
      .set('Authorization', `Bearer ${providerUser.accessToken}`)
      .send({ token: providerToken })
      .expect(200);
    const providerMembershipId = acceptProv.body.data.membership.membershipId as string;

    // Customer A (via /t/:slug/join)
    const customerA = await registerAccount(app, {
      email: 'cust.alpha@example.com',
      fullName: 'Customer Alpha',
      tenantSlug: 'alpha-clinic',
    });

    // 1. TENANT_ADMIN A can access Tenant A endpoints
    const getAlpha = await request(app)
      .get(`/api/v1/tenants/${tenantAId}`)
      .set('Authorization', `Bearer ${adminA.accessToken}`)
      .expect(200);
    expect(getAlpha.body.data.slug).toBe('alpha-clinic');

    const patchAlpha = await request(app)
      .patch(`/api/v1/tenants/${tenantAId}`)
      .set('Authorization', `Bearer ${adminA.accessToken}`)
      .send({
        name: 'Alpha Clinic Updated',
        branding: { primaryColor: '#1E293B' },
      })
      .expect(200);
    expect(patchAlpha.body.data.name).toBe('Alpha Clinic Updated');

    // Mass-assignment of slug/status on PATCH /tenants/:id is rejected 400
    await request(app)
      .patch(`/api/v1/tenants/${tenantAId}`)
      .set('Authorization', `Bearer ${adminA.accessToken}`)
      .send({ status: 'SUSPENDED' })
      .expect(400);

    const membersRes = await request(app)
      .get(`/api/v1/tenants/${tenantAId}/members`)
      .set('Authorization', `Bearer ${adminA.accessToken}`)
      .expect(200);
    expect(membersRes.body.data).toHaveLength(3);
    expect(JSON.stringify(membersRes.body.data)).not.toContain('passwordHash');

    const auditRes = await request(app)
      .get(`/api/v1/tenants/${tenantAId}/audit-logs`)
      .set('Authorization', `Bearer ${adminA.accessToken}`)
      .expect(200);
    expect(auditRes.body.data.length).toBeGreaterThanOrEqual(3);
    for (const log of auditRes.body.data as Array<{ tenantId: string }>) {
      expect(log.tenantId).toBe(tenantAId);
    }

    // 2. Cross-tenant isolation: Admin A cannot access Tenant B
    await request(app)
      .get(`/api/v1/tenants/${tenantBId}`)
      .set('Authorization', `Bearer ${adminA.accessToken}`)
      .expect(403);
    await request(app)
      .patch(`/api/v1/tenants/${tenantBId}`)
      .set('Authorization', `Bearer ${adminA.accessToken}`)
      .send({ name: 'Hijacked' })
      .expect(403);
    await request(app)
      .get(`/api/v1/tenants/${tenantBId}/members`)
      .set('Authorization', `Bearer ${adminA.accessToken}`)
      .expect(403);
    await request(app)
      .get(`/api/v1/tenants/${tenantBId}/audit-logs`)
      .set('Authorization', `Bearer ${adminA.accessToken}`)
      .expect(403);

    // IDOR: Admin A attempting to modify Tenant B's member under Tenant A's path -> 404 RESOURCE_NOT_FOUND
    await request(app)
      .patch(`/api/v1/tenants/${tenantAId}/members/${adminBMembershipId}`)
      .set('Authorization', `Bearer ${adminA.accessToken}`)
      .send({ role: 'CUSTOMER' })
      .expect(404);

    // 3. PROVIDER and CUSTOMER blocked from TENANT_ADMIN endpoints
    for (const token of [providerUser.accessToken, customerA.accessToken]) {
      await request(app)
        .get(`/api/v1/tenants/${tenantAId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
      await request(app)
        .patch(`/api/v1/tenants/${tenantAId}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Forbidden Edit' })
        .expect(403);
      await request(app)
        .get(`/api/v1/tenants/${tenantAId}/members`)
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
      await request(app)
        .post(`/api/v1/tenants/${tenantAId}/members/invite`)
        .set('Authorization', `Bearer ${token}`)
        .send({ email: 'x@example.com', role: 'PROVIDER' })
        .expect(403);
      await request(app)
        .get(`/api/v1/tenants/${tenantAId}/audit-logs`)
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
    }

    // 4. PLATFORM_SUPER_ADMIN isolated from tenant-scoped endpoints unless holding active membership
    await request(app)
      .get(`/api/v1/tenants/${tenantAId}`)
      .set('Authorization', `Bearer ${superAdmin.accessToken}`)
      .expect(403);
    await request(app)
      .get('/api/v1/test-probe/tenant-context')
      .set('Authorization', `Bearer ${superAdmin.accessToken}`)
      .set('X-Tenant-Id', tenantAId)
      .expect(403);

    // Non-super-admins blocked from /platform/*
    for (const token of [adminA.accessToken, providerUser.accessToken, customerA.accessToken]) {
      await request(app)
        .get('/api/v1/platform/tenants')
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
      await request(app)
        .patch(`/api/v1/platform/tenants/${tenantAId}/status`)
        .set('Authorization', `Bearer ${token}`)
        .send({ status: 'SUSPENDED', reason: 'Unauthorized attempt' })
        .expect(403);
    }

    // 5. Header-based tenant resolution & live MongoDB membership enforcement
    await request(app)
      .get('/api/v1/test-probe/tenant-context')
      .set('Authorization', `Bearer ${customerA.accessToken}`)
      .expect(400); // Missing header

    await request(app)
      .get('/api/v1/test-probe/tenant-context')
      .set('Authorization', `Bearer ${customerA.accessToken}`)
      .set('X-Tenant-Id', 'not-an-object-id')
      .expect(400);

    await request(app)
      .get('/api/v1/test-probe/tenant-context')
      .set('Authorization', `Bearer ${customerA.accessToken}`)
      .set('X-Tenant-Id', tenantAId)
      .set('X-Tenant-Slug', 'beta-clinic')
      .expect(400); // Mismatched headers

    const probeById = await request(app)
      .get('/api/v1/test-probe/tenant-context')
      .set('Authorization', `Bearer ${customerA.accessToken}`)
      .set('X-Tenant-Id', tenantAId)
      .expect(200);
    expect(probeById.body.data.role).toBe('CUSTOMER');

    const probeBySlug = await request(app)
      .get('/api/v1/test-probe/tenant-context')
      .set('Authorization', `Bearer ${providerUser.accessToken}`)
      .set('X-Tenant-Slug', 'alpha-clinic')
      .expect(200);
    expect(probeBySlug.body.data.role).toBe('PROVIDER');

    // Cross-tenant header access rejected 403
    await request(app)
      .get('/api/v1/test-probe/tenant-context')
      .set('Authorization', `Bearer ${customerA.accessToken}`)
      .set('X-Tenant-Id', tenantBId)
      .expect(403);

    // Live DB RBAC check: suspending provider takes effect immediately on existing JWT
    await request(app)
      .patch(`/api/v1/tenants/${tenantAId}/members/${providerMembershipId}`)
      .set('Authorization', `Bearer ${adminA.accessToken}`)
      .send({ status: 'SUSPENDED' })
      .expect(200);

    await request(app)
      .get('/api/v1/test-probe/tenant-context')
      .set('Authorization', `Bearer ${providerUser.accessToken}`)
      .set('X-Tenant-Slug', 'alpha-clinic')
      .expect(403);

    // 6. Last active TENANT_ADMIN protection
    await request(app)
      .patch(`/api/v1/tenants/${tenantAId}/members/${adminAMembershipId}`)
      .set('Authorization', `Bearer ${adminA.accessToken}`)
      .send({ role: 'PROVIDER' })
      .expect(409);

    await request(app)
      .patch(`/api/v1/tenants/${tenantAId}/members/${adminAMembershipId}`)
      .set('Authorization', `Bearer ${adminA.accessToken}`)
      .send({ status: 'SUSPENDED' })
      .expect(409);

    // Reactivate provider and promote to second TENANT_ADMIN -> now original admin CAN be demoted
    await request(app)
      .patch(`/api/v1/tenants/${tenantAId}/members/${providerMembershipId}`)
      .set('Authorization', `Bearer ${adminA.accessToken}`)
      .send({ status: 'ACTIVE', role: 'TENANT_ADMIN' })
      .expect(200);

    await request(app)
      .patch(`/api/v1/tenants/${tenantAId}/members/${adminAMembershipId}`)
      .set('Authorization', `Bearer ${providerUser.accessToken}`)
      .send({ role: 'PROVIDER' })
      .expect(200);

    // Remaining sole TENANT_ADMIN cannot now be suspended
    await request(app)
      .patch(`/api/v1/tenants/${tenantAId}/members/${providerMembershipId}`)
      .set('Authorization', `Bearer ${providerUser.accessToken}`)
      .send({ status: 'SUSPENDED' })
      .expect(409);
  });

  it('enforces platform super-admin tenant suspension across public, join, admin, and header routes', async () => {
    const owner = await registerAccount(app, {
      email: 'owner.susp@example.com',
      fullName: 'Owner Susp',
    });
    const customer = await registerAccount(app, {
      email: 'cust.susp@example.com',
      fullName: 'Customer Susp',
    });
    const superAdmin = await registerAccount(app, {
      email: 'ops.super@example.com',
      fullName: 'Ops Super',
    });
    await UserModel.updateOne(
      { _id: new Types.ObjectId(superAdmin.user.id) },
      { $set: { platformRole: 'PLATFORM_SUPER_ADMIN' } },
    );

    const created = await request(app)
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ name: 'Gamma Studio', slug: 'gamma-studio', timezone: 'UTC', currency: 'USD' })
      .expect(201);
    const tenantId = created.body.data.tenant._id as string;

    // Platform directory lists tenant
    const platformList = await request(app)
      .get('/api/v1/platform/tenants')
      .set('Authorization', `Bearer ${superAdmin.accessToken}`)
      .expect(200);
    expect(platformList.body.data).toHaveLength(1);
    expect(platformList.body.data[0].slug).toBe('gamma-studio');

    // Suspend tenant
    const suspended = await request(app)
      .patch(`/api/v1/platform/tenants/${tenantId}/status`)
      .set('Authorization', `Bearer ${superAdmin.accessToken}`)
      .send({ status: 'SUSPENDED', reason: 'Compliance hold' })
      .expect(200);
    expect(suspended.body.data.status).toBe('SUSPENDED');

    const suspendAudit = await AuditLogModel.findOne({
      tenantId: new mongoose.Types.ObjectId(tenantId),
      action: 'TENANT_SUSPENDED',
    }).lean();
    expect(suspendAudit).toBeTruthy();
    expect(suspendAudit!.actorRole).toBe('PLATFORM_SUPER_ADMIN');

    // Public discovery excludes suspended tenant
    const discovery = await request(app).get('/api/v1/t').expect(200);
    expect(discovery.body.data).toHaveLength(0);

    // Public profile, join, admin, and header probe all reject 403 TENANT_SUSPENDED
    const pubRes = await request(app).get('/api/v1/t/gamma-studio').expect(403);
    expect(pubRes.body.error.code).toBe('TENANT_SUSPENDED');

    const joinRes = await request(app)
      .post('/api/v1/t/gamma-studio/join')
      .set('Authorization', `Bearer ${customer.accessToken}`)
      .expect(403);
    expect(joinRes.body.error.code).toBe('TENANT_SUSPENDED');

    const adminRes = await request(app)
      .get(`/api/v1/tenants/${tenantId}`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(403);
    expect(adminRes.body.error.code).toBe('TENANT_SUSPENDED');

    const probeRes = await request(app)
      .get('/api/v1/test-probe/tenant-context')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .set('X-Tenant-Slug', 'gamma-studio')
      .expect(403);
    expect(probeRes.body.error.code).toBe('TENANT_SUSPENDED');

    // Reactivate tenant
    const reactivated = await request(app)
      .patch(`/api/v1/platform/tenants/${tenantId}/status`)
      .set('Authorization', `Bearer ${superAdmin.accessToken}`)
      .send({ status: 'ACTIVE', reason: 'Compliance review passed' })
      .expect(200);
    expect(reactivated.body.data.status).toBe('ACTIVE');

    await request(app).get('/api/v1/t/gamma-studio').expect(200);
    await request(app)
      .get(`/api/v1/tenants/${tenantId}`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
  });
});
