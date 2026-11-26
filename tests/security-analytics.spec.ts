import { Writable } from 'node:stream';
import type { Express } from 'express';
import { DateTime } from 'luxon';
import { Types } from 'mongoose';
import Stripe from 'stripe';
import request from 'supertest';
import { createApp } from '../src/app';
import { env } from '../src/core/env';
import { createLogger } from '../src/core/logger';
import {
  InMemorySlidingWindowStore,
  closeRateLimitStore,
  setRateLimitStore,
} from '../src/core/redis';
import { AvailabilityRuleModel } from '../src/modules/availability/availability-rule.model';
import { ProviderProfileModel } from '../src/modules/catalog/provider-profile.model';
import { ServiceModel } from '../src/modules/catalog/service.model';
import { signAccessToken } from '../src/modules/identity/identity.tokens';
import { UserModel } from '../src/modules/identity/user.model';
import {
  resetPaymentGateways,
  setPaymentGateway,
} from '../src/modules/payments/gateway/gateway.registry';
import type {
  CreatePaymentSessionInput,
  CreatePaymentSessionResult,
  FetchPaymentStatusInput,
  FetchPaymentStatusResult,
  PaymentGateway,
  RefundPaymentInput,
  RefundPaymentResult,
  RetrievePaymentSessionInput,
} from '../src/modules/payments/gateway/payment-gateway.interface';
import { StripeGateway } from '../src/modules/payments/gateway/stripe.gateway';
import { TenantMembershipModel } from '../src/modules/tenants/tenant-membership.model';
import { TenantModel } from '../src/modules/tenants/tenant.model';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.helper';

jest.setTimeout(60_000);

const STRONG_PASSWORD = 'StrongPass!2026A';
const stripeSdk = new Stripe(env.STRIPE_SECRET_KEY ?? 'sk_test_mock_key_for_tests');
const realStripeGateway = new StripeGateway();

function signStripeWebhook(payload: Record<string, unknown>): { raw: string; header: string } {
  const raw = JSON.stringify(payload);
  const header = stripeSdk.webhooks.generateTestHeaderString({
    payload: raw,
    secret: env.STRIPE_WEBHOOK_SECRET ?? 'whsec_test_mock_secret_for_tests',
  });
  return { raw, header };
}

function createMockStripeGateway(
  opts: { refundStatus?: 'PENDING' | 'SUCCEEDED' } = {},
): PaymentGateway {
  let seq = 0;
  return {
    gateway: 'STRIPE',
    createOrderOrIntent(input: CreatePaymentSessionInput): Promise<CreatePaymentSessionResult> {
      seq += 1;
      const piId = `pi_sec_test_${seq}_${input.paymentId.slice(-6)}`;
      return Promise.resolve({
        gateway: 'STRIPE',
        gatewayPaymentIntentId: piId,
        clientPayload: {
          paymentIntentId: piId,
          clientSecret: `${piId}_secret_mock`,
          publishableKey: 'pk_test_mock',
        },
      });
    },
    retrievePaymentSession(
      input: RetrievePaymentSessionInput,
    ): Promise<CreatePaymentSessionResult> {
      return Promise.resolve({
        gateway: 'STRIPE',
        gatewayPaymentIntentId: input.gatewayPaymentIntentId,
        clientPayload: {
          paymentIntentId: input.gatewayPaymentIntentId ?? 'pi_mock',
          clientSecret: `${input.gatewayPaymentIntentId ?? 'pi_mock'}_secret_mock`,
          publishableKey: 'pk_test_mock',
        },
      });
    },
    verifyWebhook(rawBody, headers) {
      return realStripeGateway.verifyWebhook(rawBody, headers);
    },
    refundPayment(input: RefundPaymentInput): Promise<RefundPaymentResult> {
      seq += 1;
      return Promise.resolve({
        gatewayRefundId: `re_sec_test_${seq}`,
        status: opts.refundStatus ?? 'SUCCEEDED',
        amountMinor: input.amountMinor,
      });
    },
    fetchPaymentStatus(_input: FetchPaymentStatusInput): Promise<FetchPaymentStatusResult> {
      return Promise.resolve({ status: 'CAPTURED' });
    },
  };
}

function extractCookies(res: request.Response): Record<string, string> {
  const raw = res.headers['set-cookie'] as string | string[] | undefined;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const map: Record<string, string> = {};
  for (const cookieStr of list) {
    const [pair] = cookieStr.split(';');
    if (!pair) continue;
    const eqIdx = pair.indexOf('=');
    if (eqIdx === -1) continue;
    const name = pair.slice(0, eqIdx).trim();
    const val = pair.slice(eqIdx + 1).trim();
    map[name] = val;
  }
  return map;
}

interface TenantActor {
  userId: Types.ObjectId;
  token: string;
  email: string;
}

interface TenantFixture {
  tenantId: Types.ObjectId;
  slug: string;
  currency: string;
  admin: TenantActor;
  provider1: TenantActor & { providerId: Types.ObjectId };
  provider2: TenantActor & { providerId: Types.ObjectId };
  customer: TenantActor;
  service1Id: Types.ObjectId;
  service2Id: Types.ObjectId;
}

interface DualTenantSeed {
  superAdmin: TenantActor;
  tenantA: TenantFixture;
  tenantB: TenantFixture;
  slotBaseUtc: Date;
}

async function seedDualTenants(): Promise<DualTenantSeed> {
  const superAdminId = new Types.ObjectId();
  await UserModel.create({
    _id: superAdminId,
    email: 'superadmin@sec-test.local',
    passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
    fullName: 'Platform Super Admin',
    platformRole: 'PLATFORM_SUPER_ADMIN',
    status: 'ACTIVE',
    emailVerified: true,
  });

  const slotBase = DateTime.utc().plus({ days: 2 }).startOf('day').plus({ hours: 10 });

  async function createOneTenant(
    prefix: string,
    currency: string,
    price1: number,
    price2: number,
  ): Promise<TenantFixture> {
    const adminId = new Types.ObjectId();
    const prov1UserId = new Types.ObjectId();
    const prov2UserId = new Types.ObjectId();
    const custId = new Types.ObjectId();

    await UserModel.create([
      {
        _id: adminId,
        email: `admin@${prefix}.local`,
        passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
        fullName: `${prefix} Admin`,
        platformRole: 'STANDARD',
        status: 'ACTIVE',
        emailVerified: true,
      },
      {
        _id: prov1UserId,
        email: `prov1@${prefix}.local`,
        passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
        fullName: `${prefix} Provider One`,
        platformRole: 'STANDARD',
        status: 'ACTIVE',
        emailVerified: true,
      },
      {
        _id: prov2UserId,
        email: `prov2@${prefix}.local`,
        passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
        fullName: `${prefix} Provider Two`,
        platformRole: 'STANDARD',
        status: 'ACTIVE',
        emailVerified: true,
      },
      {
        _id: custId,
        email: `cust@${prefix}.local`,
        passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
        fullName: `${prefix} Customer`,
        platformRole: 'STANDARD',
        status: 'ACTIVE',
        emailVerified: true,
      },
    ]);

    const tenant = await TenantModel.create({
      name: `${prefix.toUpperCase()} Clinic`,
      slug: `${prefix}-clinic`,
      ownerUserId: adminId,
      category: 'CLINIC',
      status: 'ACTIVE',
      timezone: 'UTC',
      currency,
      bookingSettings: {
        slotStepMinutes: 15,
        defaultHoldMinutes: 10,
        minNoticeMinutes: 30,
        maxAdvanceBookingDays: 60,
        cancellationWindowMinutes: 120,
      },
      paymentConfig: {
        enabledGateways: ['STRIPE', 'RAZORPAY'],
        defaultGateway: 'STRIPE',
      },
    });

    await TenantMembershipModel.create([
      { tenantId: tenant._id, userId: adminId, role: 'TENANT_ADMIN', status: 'ACTIVE' },
      { tenantId: tenant._id, userId: prov1UserId, role: 'PROVIDER', status: 'ACTIVE' },
      { tenantId: tenant._id, userId: prov2UserId, role: 'PROVIDER', status: 'ACTIVE' },
      { tenantId: tenant._id, userId: custId, role: 'CUSTOMER', status: 'ACTIVE' },
    ]);

    const svc1 = await ServiceModel.create({
      tenantId: tenant._id,
      name: `${prefix} Consult`,
      slug: `${prefix}-consult`,
      durationMinutes: 30,
      beforeBufferMinutes: 0,
      afterBufferMinutes: 0,
      priceMinor: price1,
      currency,
      isActive: true,
    });
    const svc2 = await ServiceModel.create({
      tenantId: tenant._id,
      name: `${prefix} Deep Session`,
      slug: `${prefix}-deep`,
      durationMinutes: 45,
      beforeBufferMinutes: 0,
      afterBufferMinutes: 0,
      priceMinor: price2,
      currency,
      isActive: true,
    });

    const prov1 = await ProviderProfileModel.create({
      tenantId: tenant._id,
      userId: prov1UserId,
      displayName: `${prefix} Dr. One`,
      slug: `${prefix}-dr-one`,
      timezone: 'UTC',
      serviceIds: [svc1._id, svc2._id],
      isActive: true,
    });
    const prov2 = await ProviderProfileModel.create({
      tenantId: tenant._id,
      userId: prov2UserId,
      displayName: `${prefix} Dr. Two`,
      slug: `${prefix}-dr-two`,
      timezone: 'UTC',
      serviceIds: [svc1._id, svc2._id],
      isActive: true,
    });

    const days = [1, 2, 3, 4, 5, 6, 7];
    await AvailabilityRuleModel.create(
      [prov1._id, prov2._id].flatMap((providerId) =>
        days.map((dayOfWeek) => ({
          tenantId: tenant._id,
          providerId,
          dayOfWeek,
          isWorkingDay: true,
          workingWindows: [{ startTime: '08:00', endTime: '18:00' }],
          breaks: [],
        })),
      ),
    );

    return {
      tenantId: tenant._id,
      slug: tenant.slug,
      currency,
      admin: {
        userId: adminId,
        email: `admin@${prefix}.local`,
        token: signAccessToken({ userId: adminId.toString(), platformRole: 'STANDARD' }).token,
      },
      provider1: {
        userId: prov1UserId,
        providerId: prov1._id,
        email: `prov1@${prefix}.local`,
        token: signAccessToken({ userId: prov1UserId.toString(), platformRole: 'STANDARD' }).token,
      },
      provider2: {
        userId: prov2UserId,
        providerId: prov2._id,
        email: `prov2@${prefix}.local`,
        token: signAccessToken({ userId: prov2UserId.toString(), platformRole: 'STANDARD' }).token,
      },
      customer: {
        userId: custId,
        email: `cust@${prefix}.local`,
        token: signAccessToken({ userId: custId.toString(), platformRole: 'STANDARD' }).token,
      },
      service1Id: svc1._id,
      service2Id: svc2._id,
    };
  }

  const tenantA = await createOneTenant('alpha', 'USD', 5000, 8000);
  const tenantB = await createOneTenant('beta', 'INR', 12000, 20000);

  return {
    superAdmin: {
      userId: superAdminId,
      email: 'superadmin@sec-test.local',
      token: signAccessToken({
        userId: superAdminId.toString(),
        platformRole: 'PLATFORM_SUPER_ADMIN',
      }).token,
    },
    tenantA,
    tenantB,
    slotBaseUtc: slotBase.toJSDate(),
  };
}

async function createBookingAndSession(
  app: Express,
  opts: {
    tenantId: Types.ObjectId;
    customerToken: string;
    providerId: Types.ObjectId;
    serviceId: Types.ObjectId;
    serviceStartUtc: Date;
    idempotencyKey: string;
  },
): Promise<{ bookingId: string; paymentId: string; paymentIntentId: string }> {
  const createRes = await request(app)
    .post('/api/v1/bookings')
    .set('Authorization', `Bearer ${opts.customerToken}`)
    .set('X-Tenant-Id', opts.tenantId.toString())
    .set('Idempotency-Key', opts.idempotencyKey)
    .send({
      providerId: opts.providerId.toString(),
      serviceId: opts.serviceId.toString(),
      serviceStartUtc: opts.serviceStartUtc.toISOString(),
      gateway: 'STRIPE',
    })
    .expect(201);

  const bookingObj = createRes.body.data.booking as { id?: string; _id?: string };
  const bookingId = bookingObj.id ?? bookingObj._id ?? '';

  const sessionRes = await request(app)
    .post(`/api/v1/bookings/${bookingId}/payment-session`)
    .set('Authorization', `Bearer ${opts.customerToken}`)
    .set('X-Tenant-Id', opts.tenantId.toString())
    .send({ gateway: 'STRIPE' })
    .expect(200);

  const paymentObj = sessionRes.body.data.payment as {
    id?: string;
    _id?: string;
    gatewayPaymentIntentId?: string;
  };
  return {
    bookingId,
    paymentId: paymentObj.id ?? paymentObj._id ?? '',
    paymentIntentId: paymentObj.gatewayPaymentIntentId ?? '',
  };
}

async function captureStripeBooking(
  app: Express,
  opts: {
    eventId: string;
    tenantId: Types.ObjectId;
    bookingId: string;
    paymentId: string;
    paymentIntentId: string;
    amountMinor: number;
    currency: string;
  },
): Promise<void> {
  const { raw, header } = signStripeWebhook({
    id: opts.eventId,
    object: 'event',
    type: 'payment_intent.succeeded',
    created: Math.floor(Date.now() / 1000),
    data: {
      object: {
        id: opts.paymentIntentId,
        object: 'payment_intent',
        amount: opts.amountMinor,
        amount_received: opts.amountMinor,
        currency: opts.currency.toLowerCase(),
        latest_charge: `ch_${opts.eventId}`,
        metadata: {
          tenantId: opts.tenantId.toString(),
          bookingId: opts.bookingId,
          paymentId: opts.paymentId,
        },
      },
    },
  });

  await request(app)
    .post('/api/v1/webhooks/stripe')
    .set('Content-Type', 'application/json')
    .set('Stripe-Signature', header)
    .send(raw)
    .expect(200);
}

describe('Suite 7 — Security Controls & Analytics', () => {
  let app: Express;

  beforeAll(async () => {
    await startTestDb();
    app = createApp();
  });

  beforeEach(() => {
    setRateLimitStore(new InMemorySlidingWindowStore());
    setPaymentGateway('STRIPE', createMockStripeGateway({ refundStatus: 'SUCCEEDED' }));
  });

  afterEach(async () => {
    resetPaymentGateways();
    await closeRateLimitStore();
    await clearTestDb();
  });

  afterAll(async () => {
    await stopTestDb();
  });

  it('enforces strict cross-tenant IDOR isolation across bookings, payments, services, providers, availability, and analytics', async () => {
    const seed = await seedDualTenants();
    const { tenantA, tenantB, slotBaseUtc } = seed;

    const bookingB = await createBookingAndSession(app, {
      tenantId: tenantB.tenantId,
      customerToken: tenantB.customer.token,
      providerId: tenantB.provider1.providerId,
      serviceId: tenantB.service1Id,
      serviceStartUtc: slotBaseUtc,
      idempotencyKey: 'idor-booking-b-1',
    });

    await captureStripeBooking(app, {
      eventId: 'evt_idor_cap_b1',
      tenantId: tenantB.tenantId,
      bookingId: bookingB.bookingId,
      paymentId: bookingB.paymentId,
      paymentIntentId: bookingB.paymentIntentId,
      amountMinor: 12000,
      currency: 'INR',
    });

    // 1. Cross-tenant Booking IDOR (Tenant A admin/customer/provider cannot read or cancel Tenant B booking)
    for (const actorToken of [
      tenantA.admin.token,
      tenantA.customer.token,
      tenantA.provider1.token,
    ]) {
      // With Tenant B header -> 403 TENANT_ACCESS_DENIED
      await request(app)
        .get(`/api/v1/bookings/${bookingB.bookingId}`)
        .set('Authorization', `Bearer ${actorToken}`)
        .set('X-Tenant-Id', tenantB.tenantId.toString())
        .expect(403);

      // With Tenant A header -> 404 RESOURCE_NOT_FOUND (no existence leak)
      await request(app)
        .get(`/api/v1/bookings/${bookingB.bookingId}`)
        .set('Authorization', `Bearer ${actorToken}`)
        .set('X-Tenant-Id', tenantA.tenantId.toString())
        .expect(404);
    }

    await request(app)
      .post(`/api/v1/bookings/${bookingB.bookingId}/cancel`)
      .set('Authorization', `Bearer ${tenantA.admin.token}`)
      .set('X-Tenant-Id', tenantA.tenantId.toString())
      .send({ reason: 'Cross-tenant cancel attempt' })
      .expect(404);

    await request(app)
      .post(`/api/v1/bookings/${bookingB.bookingId}/cancel`)
      .set('Authorization', `Bearer ${tenantA.admin.token}`)
      .set('X-Tenant-Id', tenantB.tenantId.toString())
      .send({ reason: 'Cross-tenant cancel attempt' })
      .expect(403);

    // 2. Cross-tenant Payment IDOR (read & refund)
    await request(app)
      .get(`/api/v1/payments/${bookingB.paymentId}`)
      .set('Authorization', `Bearer ${tenantA.admin.token}`)
      .set('X-Tenant-Id', tenantA.tenantId.toString())
      .expect(404);

    await request(app)
      .get(`/api/v1/payments/${bookingB.paymentId}`)
      .set('Authorization', `Bearer ${tenantA.admin.token}`)
      .set('X-Tenant-Id', tenantB.tenantId.toString())
      .expect(403);

    await request(app)
      .post(`/api/v1/payments/${bookingB.paymentId}/refund`)
      .set('Authorization', `Bearer ${tenantA.admin.token}`)
      .set('X-Tenant-Id', tenantA.tenantId.toString())
      .send({ reason: 'Cross-tenant refund attempt' })
      .expect(404);

    await request(app)
      .post(`/api/v1/payments/${bookingB.paymentId}/refund`)
      .set('Authorization', `Bearer ${tenantA.admin.token}`)
      .set('X-Tenant-Id', tenantB.tenantId.toString())
      .send({ reason: 'Cross-tenant refund attempt' })
      .expect(403);

    // 3. Cross-tenant Services IDOR
    await request(app)
      .patch(
        `/api/v1/tenants/${tenantB.tenantId.toString()}/services/${tenantB.service1Id.toString()}`,
      )
      .set('Authorization', `Bearer ${tenantA.admin.token}`)
      .send({ name: 'Hijacked Service' })
      .expect(403);

    await request(app)
      .patch(
        `/api/v1/tenants/${tenantA.tenantId.toString()}/services/${tenantB.service1Id.toString()}`,
      )
      .set('Authorization', `Bearer ${tenantA.admin.token}`)
      .send({ name: 'Hijacked Service' })
      .expect(404);

    await request(app)
      .delete(
        `/api/v1/tenants/${tenantB.tenantId.toString()}/services/${tenantB.service1Id.toString()}`,
      )
      .set('Authorization', `Bearer ${tenantA.admin.token}`)
      .expect(403);

    // 4. Cross-tenant Providers & Availability IDOR
    await request(app)
      .patch(
        `/api/v1/tenants/${tenantB.tenantId.toString()}/providers/${tenantB.provider1.providerId.toString()}`,
      )
      .set('Authorization', `Bearer ${tenantA.admin.token}`)
      .send({ displayName: 'Hijacked Provider' })
      .expect(403);

    await request(app)
      .patch(
        `/api/v1/tenants/${tenantA.tenantId.toString()}/providers/${tenantB.provider1.providerId.toString()}`,
      )
      .set('Authorization', `Bearer ${tenantA.admin.token}`)
      .send({ displayName: 'Hijacked Provider' })
      .expect(404);

    await request(app)
      .get(
        `/api/v1/tenants/${tenantB.tenantId.toString()}/providers/${tenantB.provider1.providerId.toString()}/availability-rules`,
      )
      .set('Authorization', `Bearer ${tenantA.provider1.token}`)
      .expect(403);

    await request(app)
      .put(
        `/api/v1/tenants/${tenantA.tenantId.toString()}/providers/${tenantB.provider1.providerId.toString()}/availability-rules`,
      )
      .set('Authorization', `Bearer ${tenantA.admin.token}`)
      .send({
        rules: [
          {
            dayOfWeek: 1,
            isWorkingDay: false,
            workingWindows: [],
            breaks: [],
          },
        ],
      })
      .expect(404);

    // 5. Cross-tenant & Platform Analytics IDOR
    await request(app)
      .get(`/api/v1/tenants/${tenantB.tenantId.toString()}/analytics/overview`)
      .set('Authorization', `Bearer ${tenantA.admin.token}`)
      .expect(403);

    await request(app)
      .get(`/api/v1/tenants/${tenantA.tenantId.toString()}/analytics/overview`)
      .set('Authorization', `Bearer ${tenantA.provider1.token}`)
      .expect(403);

    await request(app)
      .get('/api/v1/platform/analytics')
      .set('Authorization', `Bearer ${tenantA.admin.token}`)
      .expect(403);
  });

  it('rejects NoSQL injection operators, prototype pollution keys, and dotted keys with 400 VALIDATION_ERROR', async () => {
    const seed = await seedDualTenants();

    // Query params: $ne, $gt, dotted key
    const q1 = await request(app)
      .get(`/api/v1/t/${seed.tenantA.slug}/services?category[$ne]=null`)
      .expect(400);
    expect(q1.body.error.code).toBe('VALIDATION_ERROR');

    const q2 = await request(app)
      .get('/api/v1/bookings?status[$gt]=')
      .set('Authorization', `Bearer ${seed.tenantA.admin.token}`)
      .set('X-Tenant-Id', seed.tenantA.tenantId.toString())
      .expect(400);
    expect(q2.body.error.code).toBe('VALIDATION_ERROR');

    const q3 = await request(app)
      .get(`/api/v1/t/${seed.tenantA.slug}/services?nested.key=1`)
      .expect(400);
    expect(q3.body.error.code).toBe('VALIDATION_ERROR');

    // Body: $ne, $where, dotted key, __proto__
    const b1 = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: { $ne: null }, password: STRONG_PASSWORD })
      .expect(400);
    expect(b1.body.error.code).toBe('VALIDATION_ERROR');

    const b2 = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'test@example.com', password: STRONG_PASSWORD, $where: '1 == 1' })
      .expect(400);
    expect(b2.body.error.code).toBe('VALIDATION_ERROR');

    const b3 = await request(app)
      .post('/api/v1/auth/login')
      .send({ 'user.email': 'test@example.com', password: STRONG_PASSWORD })
      .expect(400);
    expect(b3.body.error.code).toBe('VALIDATION_ERROR');

    const b4 = await request(app)
      .post('/api/v1/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"__proto__":{"isAdmin":true},"email":"test@example.com","password":"x"}')
      .expect(400);
    expect(b4.body.error.code).toBe('VALIDATION_ERROR');

    // Header tenant context injection attempt
    const h1 = await request(app)
      .get('/api/v1/bookings')
      .set('Authorization', `Bearer ${seed.tenantA.admin.token}`)
      .set('X-Tenant-Id', '{"$ne":null}')
      .expect(400);
    expect(h1.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('enforces CSRF origin and double-submit X-CSRF-Token on /auth/refresh and /auth/logout', async () => {
    await request(app)
      .post('/api/v1/auth/register')
      .send({
        email: 'csrf.user@example.com',
        password: STRONG_PASSWORD,
        fullName: 'CSRF User',
      })
      .expect(201);

    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'csrf.user@example.com', password: STRONG_PASSWORD })
      .expect(200);

    const cookies = extractCookies(loginRes);
    const rtCookie = cookies.rt ?? '';
    const csrfCookie = cookies.csrf_token ?? '';
    expect(rtCookie.length).toBeGreaterThan(0);
    expect(csrfCookie.length).toBeGreaterThan(0);
    const cookieHeader = `rt=${rtCookie}; csrf_token=${csrfCookie}`;

    // Missing Origin -> 403 CSRF_ORIGIN_MISMATCH
    const noOriginRefresh = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookieHeader)
      .set('X-CSRF-Token', csrfCookie)
      .expect(403);
    expect(noOriginRefresh.body.error.code).toBe('CSRF_ORIGIN_MISMATCH');

    // Disallowed Origin -> rejected 403 by CORS policy
    const badOriginLogout = await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', 'https://evil-attacker.example.com')
      .set('Cookie', cookieHeader)
      .set('X-CSRF-Token', csrfCookie)
      .expect(403);
    expect(badOriginLogout.body.error.code).toBe('FORBIDDEN');

    // Disallowed Referer (no Origin) -> 403 CSRF_ORIGIN_MISMATCH
    const badRefererLogout = await request(app)
      .post('/api/v1/auth/logout')
      .set('Referer', 'https://evil-attacker.example.com/attack')
      .set('Cookie', cookieHeader)
      .set('X-CSRF-Token', csrfCookie)
      .expect(403);
    expect(badRefererLogout.body.error.code).toBe('CSRF_ORIGIN_MISMATCH');

    // Valid Origin, missing X-CSRF-Token -> 403 CSRF_TOKEN_INVALID
    const missingTokenRefresh = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', 'http://localhost:5173')
      .set('Cookie', cookieHeader)
      .expect(403);
    expect(missingTokenRefresh.body.error.code).toBe('CSRF_TOKEN_INVALID');

    // Valid Origin, mismatched X-CSRF-Token -> 403 CSRF_TOKEN_INVALID
    const wrongTokenLogout = await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', 'http://localhost:5173')
      .set('Cookie', cookieHeader)
      .set('X-CSRF-Token', 'wrong-csrf-token-value')
      .expect(403);
    expect(wrongTokenLogout.body.error.code).toBe('CSRF_TOKEN_INVALID');

    // Valid Origin + matching X-CSRF-Token -> succeeds
    const validRefresh = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', 'http://localhost:5173')
      .set('Cookie', cookieHeader)
      .set('X-CSRF-Token', csrfCookie)
      .expect(200);
    expect(typeof validRefresh.body.data.accessToken).toBe('string');

    const refreshedCookies = extractCookies(validRefresh);
    const updatedCookieHeader = `rt=${refreshedCookies.rt ?? rtCookie}; csrf_token=${csrfCookie}`;

    await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', 'http://localhost:5173')
      .set('Cookie', updatedCookieHeader)
      .set('X-CSRF-Token', csrfCookie)
      .expect(204);
  });

  it('enforces rate limiting tiers with 429 RATE_LIMITED and Retry-After header', async () => {
    const email = 'ratelimit.target@example.com';

    // authStrict tier allows 10 requests per 15m per (ip, emailHash)
    for (let i = 0; i < 10; i += 1) {
      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({ email, password: STRONG_PASSWORD });
      expect(res.status).toBe(401);
    }

    const limitedRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: STRONG_PASSWORD })
      .expect(429);

    expect(limitedRes.body.error.code).toBe('RATE_LIMITED');
    expect(Number(limitedRes.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(limitedRes.headers['x-ratelimit-remaining']).toBe('0');
  });

  it('redacts sensitive secrets from Pino logs and omits them from API responses', async () => {
    const logLines: string[] = [];
    const sink = new Writable({
      write(chunk: Buffer | string, _encoding, callback) {
        logLines.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
        callback();
      },
    });

    const testLogger = createLogger({ level: 'info', destination: sink });
    testLogger.info(
      {
        req: {
          headers: {
            authorization: 'Bearer top_secret_jwt_value',
            cookie: 'rt=super_secret_refresh_cookie',
            'x-csrf-token': 'super_secret_csrf',
            'stripe-signature': 't=123,v1=super_secret_sig',
          },
        },
        passwordHash: '$argon2id$secret_hash_value',
        tokenHash: 'sha256_secret_token_hash',
        refreshToken: 'raw_secret_refresh_token',
        secret: 'whsec_super_secret_webhook',
        clientSecret: 'pi_secret_client_value',
        nested: {
          passwordHash: 'nested_secret_hash',
          clientSecret: 'nested_client_secret',
        },
      },
      'Redaction verification event',
    );

    const joinedLogs = logLines.join('\n');
    expect(joinedLogs).toContain('[REDACTED]');
    expect(joinedLogs).not.toContain('top_secret_jwt_value');
    expect(joinedLogs).not.toContain('super_secret_refresh_cookie');
    expect(joinedLogs).not.toContain('super_secret_csrf');
    expect(joinedLogs).not.toContain('super_secret_sig');
    expect(joinedLogs).not.toContain('$argon2id$secret_hash_value');
    expect(joinedLogs).not.toContain('sha256_secret_token_hash');
    expect(joinedLogs).not.toContain('raw_secret_refresh_token');
    expect(joinedLogs).not.toContain('whsec_super_secret_webhook');
    expect(joinedLogs).not.toContain('pi_secret_client_value');
    expect(joinedLogs).not.toContain('nested_secret_hash');
    expect(joinedLogs).not.toContain('nested_client_secret');

    // Verify API responses never leak passwordHash, tokenHash, refreshToken, or webhook secrets
    const regRes = await request(app)
      .post('/api/v1/auth/register')
      .send({
        email: 'dto.redaction@example.com',
        password: STRONG_PASSWORD,
        fullName: 'DTO Redaction User',
      })
      .expect(201);

    const regJson = JSON.stringify(regRes.body);
    expect(regJson).not.toContain('passwordHash');
    expect(regJson).not.toContain('tokenHash');
    expect(regJson).not.toContain('refreshToken');
    expect(regJson).not.toContain('webhookSecret');
  });

  it('computes exact integer tenant and platform analytics with zero cross-tenant leakage', async () => {
    const seed = await seedDualTenants();
    const { tenantA, tenantB, superAdmin, slotBaseUtc } = seed;

    const slot1 = slotBaseUtc;
    const slot2 = new Date(slotBaseUtc.getTime() + 60 * 60 * 1000);
    const slot3 = new Date(slotBaseUtc.getTime() + 2 * 60 * 60 * 1000);

    // Tenant A Booking 1: Provider 1, Service 1 (5000 USD) -> CAPTURED
    const b1 = await createBookingAndSession(app, {
      tenantId: tenantA.tenantId,
      customerToken: tenantA.customer.token,
      providerId: tenantA.provider1.providerId,
      serviceId: tenantA.service1Id,
      serviceStartUtc: slot1,
      idempotencyKey: 'analytics-a-1',
    });
    await captureStripeBooking(app, {
      eventId: 'evt_ana_a1',
      tenantId: tenantA.tenantId,
      bookingId: b1.bookingId,
      paymentId: b1.paymentId,
      paymentIntentId: b1.paymentIntentId,
      amountMinor: 5000,
      currency: 'USD',
    });

    // Tenant A Booking 2: Provider 2, Service 2 (8000 USD) -> CAPTURED -> REFUNDED
    const b2 = await createBookingAndSession(app, {
      tenantId: tenantA.tenantId,
      customerToken: tenantA.customer.token,
      providerId: tenantA.provider2.providerId,
      serviceId: tenantA.service2Id,
      serviceStartUtc: slot2,
      idempotencyKey: 'analytics-a-2',
    });
    await captureStripeBooking(app, {
      eventId: 'evt_ana_a2',
      tenantId: tenantA.tenantId,
      bookingId: b2.bookingId,
      paymentId: b2.paymentId,
      paymentIntentId: b2.paymentIntentId,
      amountMinor: 8000,
      currency: 'USD',
    });
    await request(app)
      .post(`/api/v1/payments/${b2.paymentId}/refund`)
      .set('Authorization', `Bearer ${tenantA.admin.token}`)
      .set('X-Tenant-Id', tenantA.tenantId.toString())
      .send({ reason: 'Customer requested full refund' })
      .expect(200);

    // Tenant A Booking 3: Provider 1, Service 1 (5000 USD) -> PENDING_PAYMENT (unpaid hold)
    await createBookingAndSession(app, {
      tenantId: tenantA.tenantId,
      customerToken: tenantA.customer.token,
      providerId: tenantA.provider1.providerId,
      serviceId: tenantA.service1Id,
      serviceStartUtc: slot3,
      idempotencyKey: 'analytics-a-3',
    });

    // Tenant B Booking 4: Provider 1, Service 1 (12000 INR) -> CAPTURED
    const b4 = await createBookingAndSession(app, {
      tenantId: tenantB.tenantId,
      customerToken: tenantB.customer.token,
      providerId: tenantB.provider1.providerId,
      serviceId: tenantB.service1Id,
      serviceStartUtc: slot1,
      idempotencyKey: 'analytics-b-1',
    });
    await captureStripeBooking(app, {
      eventId: 'evt_ana_b1',
      tenantId: tenantB.tenantId,
      bookingId: b4.bookingId,
      paymentId: b4.paymentId,
      paymentIntentId: b4.paymentIntentId,
      amountMinor: 12000,
      currency: 'INR',
    });

    const fromUtc = DateTime.utc().minus({ days: 1 }).toISO();
    const toUtc = DateTime.utc().plus({ days: 1 }).toISO();
    const todayStr = DateTime.utc().toISODate();

    // Verify Tenant A overview
    const tenantARes = await request(app)
      .get(`/api/v1/tenants/${tenantA.tenantId.toString()}/analytics/overview`)
      .query({ fromUtc, toUtc })
      .set('Authorization', `Bearer ${tenantA.admin.token}`)
      .expect(200);

    const dataA = tenantARes.body.data as {
      tenantId: string;
      revenueByCurrency: unknown[];
      bookingsByStatus: Record<string, number>;
      topServices: unknown[];
      topProviders: unknown[];
      dailySeries: Array<{
        date: string;
        bookingsTotal: number;
        revenueByCurrency: unknown[];
      }>;
    };
    expect(dataA.tenantId).toBe(tenantA.tenantId.toString());
    expect(dataA.revenueByCurrency).toEqual([
      {
        currency: 'USD',
        grossRevenueMinor: 13000,
        refundedAmountMinor: 8000,
        netRevenueMinor: 5000,
        capturedCount: 2,
        refundCount: 1,
      },
    ]);
    expect(dataA.bookingsByStatus).toEqual({
      total: 3,
      PENDING_PAYMENT: 1,
      CONFIRMED: 1,
      CANCELLED: 0,
      EXPIRED: 0,
      PAYMENT_FAILED: 0,
      REFUND_PENDING: 0,
      REFUNDED: 1,
    });

    expect(dataA.topServices).toHaveLength(2);
    expect(dataA.topServices).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          serviceId: tenantA.service1Id.toString(),
          currency: 'USD',
          bookingCount: 2,
        }),
        expect.objectContaining({
          serviceId: tenantA.service2Id.toString(),
          currency: 'USD',
          bookingCount: 1,
          confirmedCount: 1,
          revenueMinor: 8000,
        }),
      ]),
    );

    expect(dataA.topProviders).toEqual([
      expect.objectContaining({
        providerId: tenantA.provider1.providerId.toString(),
        currency: 'USD',
        bookingCount: 2,
        grossRevenueMinor: 5000,
        refundedAmountMinor: 0,
        netRevenueMinor: 5000,
      }),
      expect.objectContaining({
        providerId: tenantA.provider2.providerId.toString(),
        currency: 'USD',
        bookingCount: 1,
        confirmedCount: 1,
        grossRevenueMinor: 8000,
        refundedAmountMinor: 8000,
        netRevenueMinor: 0,
      }),
    ]);

    const todayPoint = dataA.dailySeries.find((d) => d.date === todayStr);
    expect(todayPoint).toBeDefined();
    if (!todayPoint) {
      throw new Error('Expected todayPoint in dailySeries');
    }
    expect(todayPoint.bookingsTotal).toBe(3);
    expect(todayPoint.revenueByCurrency).toEqual([
      {
        currency: 'USD',
        grossRevenueMinor: 13000,
        refundedAmountMinor: 8000,
        netRevenueMinor: 5000,
        capturedCount: 2,
        refundCount: 1,
      },
    ]);

    // Verify Platform Analytics overview
    const platformRes = await request(app)
      .get('/api/v1/platform/analytics')
      .query({ fromUtc, toUtc })
      .set('Authorization', `Bearer ${superAdmin.token}`)
      .expect(200);

    const platformData = platformRes.body.data;
    expect(platformData.tenantsByStatus).toEqual({
      total: 2,
      ACTIVE: 2,
      SUSPENDED: 0,
    });
    expect(platformData.bookingsByStatus).toEqual({
      total: 4,
      PENDING_PAYMENT: 1,
      CONFIRMED: 2,
      CANCELLED: 0,
      EXPIRED: 0,
      PAYMENT_FAILED: 0,
      REFUND_PENDING: 0,
      REFUNDED: 1,
    });
    expect(platformData.revenueByCurrency).toEqual([
      {
        currency: 'INR',
        grossRevenueMinor: 12000,
        refundedAmountMinor: 0,
        netRevenueMinor: 12000,
        capturedCount: 1,
        refundCount: 0,
      },
      {
        currency: 'USD',
        grossRevenueMinor: 13000,
        refundedAmountMinor: 8000,
        netRevenueMinor: 5000,
        capturedCount: 2,
        refundCount: 1,
      },
    ]);
  });
});
