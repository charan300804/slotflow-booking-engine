import crypto from 'node:crypto';
import type { Express } from 'express';
import { DateTime } from 'luxon';
import { Types } from 'mongoose';
import Stripe from 'stripe';
import request from 'supertest';
import { createApp } from '../src/app';
import { env } from '../src/core/env';
import { AvailabilityRuleModel } from '../src/modules/availability/availability-rule.model';
import { sweepExpiredHolds } from '../src/modules/booking/booking.lifecycle';
import { BookingModel } from '../src/modules/booking/booking.model';
import { SlotClaimModel } from '../src/modules/booking/slot-claim.model';
import { ProviderProfileModel } from '../src/modules/catalog/provider-profile.model';
import { ServiceModel } from '../src/modules/catalog/service.model';
import { signAccessToken } from '../src/modules/identity/identity.tokens';
import { UserModel } from '../src/modules/identity/user.model';
import { EmailOutboxModel } from '../src/modules/notifications/email-outbox.model';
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
import { RazorpayGateway } from '../src/modules/payments/gateway/razorpay.gateway';
import { StripeGateway } from '../src/modules/payments/gateway/stripe.gateway';
import { PaymentModel } from '../src/modules/payments/payment.model';
import {
  createBookingWithPaymentSession,
  sweepPaymentReconciliations,
} from '../src/modules/payments/payments.service';
import { WebhookEventModel } from '../src/modules/payments/webhook-event.model';
import { TenantMembershipModel } from '../src/modules/tenants/tenant-membership.model';
import { TenantModel } from '../src/modules/tenants/tenant.model';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.helper';

jest.setTimeout(60_000);

const stripeSdk = new Stripe(env.STRIPE_SECRET_KEY ?? 'sk_test_mock_key_for_tests');
const realStripeGateway = new StripeGateway();
const realRazorpayGateway = new RazorpayGateway();

function signStripeWebhook(payload: Record<string, unknown>): {
  raw: string;
  header: string;
} {
  const raw = JSON.stringify(payload);
  const header = stripeSdk.webhooks.generateTestHeaderString({
    payload: raw,
    secret: env.STRIPE_WEBHOOK_SECRET ?? 'whsec_test_mock_secret_for_tests',
  });
  return { raw, header };
}

function signRazorpayWebhook(payload: Record<string, unknown>): {
  raw: string;
  signature: string;
} {
  const raw = JSON.stringify(payload);
  const signature = crypto
    .createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET ?? 'rzp_test_mock_webhook_secret')
    .update(Buffer.from(raw, 'utf8'))
    .digest('hex');
  return { raw, signature };
}

interface PaymentSeed {
  tenantId: Types.ObjectId;
  providerId: Types.ObjectId;
  serviceId: Types.ObjectId;
  adminId: Types.ObjectId;
  adminToken: string;
  customerAId: Types.ObjectId;
  customerAToken: string;
  customerBId: Types.ObjectId;
  customerBToken: string;
  slot1Start: Date;
  slot2Start: Date;
}

async function seedPaymentFixture(): Promise<PaymentSeed> {
  const adminId = new Types.ObjectId();
  const providerUserId = new Types.ObjectId();
  const customerAId = new Types.ObjectId();
  const customerBId = new Types.ObjectId();

  await UserModel.create([
    {
      _id: adminId,
      email: 'admin@pay-test.local',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
      fullName: 'Pay Admin',
      platformRole: 'STANDARD',
      status: 'ACTIVE',
      emailVerified: true,
    },
    {
      _id: providerUserId,
      email: 'provider@pay-test.local',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
      fullName: 'Dr. Pay',
      platformRole: 'STANDARD',
      status: 'ACTIVE',
      emailVerified: true,
    },
    {
      _id: customerAId,
      email: 'cust-a@pay-test.local',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
      fullName: 'Customer A',
      platformRole: 'STANDARD',
      status: 'ACTIVE',
      emailVerified: true,
    },
    {
      _id: customerBId,
      email: 'cust-b@pay-test.local',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
      fullName: 'Customer B',
      platformRole: 'STANDARD',
      status: 'ACTIVE',
      emailVerified: true,
    },
  ]);

  const tenant = await TenantModel.create({
    name: 'Payment Clinic',
    slug: 'pay-clinic',
    category: 'CLINIC',
    status: 'ACTIVE',
    timezone: 'UTC',
    currency: 'USD',
    bookingSettings: {
      slotStepMinutes: 15,
      defaultHoldMinutes: 10,
      minNoticeMinutes: 60,
      maxAdvanceBookingDays: 60,
      cancellationWindowMinutes: 120,
    },
    paymentConfig: {
      enabledGateways: ['STRIPE', 'RAZORPAY'],
      defaultGateway: 'STRIPE',
    },
    branding: {
      supportEmail: 'ops@pay-test.local',
    },
    ownerUserId: adminId,
  });

  await TenantMembershipModel.create([
    { tenantId: tenant._id, userId: adminId, role: 'TENANT_ADMIN', status: 'ACTIVE' },
    { tenantId: tenant._id, userId: providerUserId, role: 'PROVIDER', status: 'ACTIVE' },
    { tenantId: tenant._id, userId: customerAId, role: 'CUSTOMER', status: 'ACTIVE' },
    { tenantId: tenant._id, userId: customerBId, role: 'CUSTOMER', status: 'ACTIVE' },
  ]);

  const service = await ServiceModel.create({
    tenantId: tenant._id,
    name: 'Therapy 30m',
    slug: 'therapy-30m',
    durationMinutes: 30,
    beforeBufferMinutes: 0,
    afterBufferMinutes: 0,
    priceMinor: 5000,
    currency: 'USD',
    isActive: true,
    displayOrder: 1,
  });

  const provider = await ProviderProfileModel.create({
    tenantId: tenant._id,
    userId: providerUserId,
    displayName: 'Dr. Pay',
    slug: 'dr-pay',
    timezone: 'UTC',
    serviceIds: [service._id],
    isActive: true,
  });

  const targetDay = DateTime.utc().plus({ days: 5 }).startOf('day');
  await AvailabilityRuleModel.create({
    tenantId: tenant._id,
    providerId: provider._id,
    dayOfWeek: targetDay.weekday,
    isWorkingDay: true,
    workingWindows: [{ startTime: '08:00', endTime: '18:00' }],
    breaks: [],
    isActive: true,
  });

  return {
    tenantId: tenant._id,
    providerId: provider._id,
    serviceId: service._id,
    adminId,
    adminToken: signAccessToken({ userId: adminId.toString(), platformRole: 'STANDARD' }).token,
    customerAId,
    customerAToken: signAccessToken({ userId: customerAId.toString(), platformRole: 'STANDARD' })
      .token,
    customerBId,
    customerBToken: signAccessToken({ userId: customerBId.toString(), platformRole: 'STANDARD' })
      .token,
    slot1Start: targetDay.set({ hour: 10, minute: 0 }).toJSDate(),
    slot2Start: targetDay.set({ hour: 11, minute: 0 }).toJSDate(),
  };
}

function createStubGateways(opts?: {
  refundStatus?: 'PENDING' | 'SUCCEEDED';
  refundShouldFail?: boolean;
}): {
  stripeRefundCalls: RefundPaymentInput[];
  razorpayRefundCalls: RefundPaymentInput[];
} {
  const stripeRefundCalls: RefundPaymentInput[] = [];
  const razorpayRefundCalls: RefundPaymentInput[] = [];
  let seq = 1;

  const stripeStub: PaymentGateway = {
    gateway: 'STRIPE',
    createOrderOrIntent(_input: CreatePaymentSessionInput): Promise<CreatePaymentSessionResult> {
      const piId = `pi_test_${seq++}`;
      return Promise.resolve({
        gateway: 'STRIPE',
        gatewayPaymentIntentId: piId,
        clientPayload: {
          paymentIntentId: piId,
          clientSecret: `${piId}_secret_mock`,
        },
      });
    },
    retrievePaymentSession(
      input: RetrievePaymentSessionInput,
    ): Promise<CreatePaymentSessionResult> {
      const piId = input.gatewayPaymentIntentId ?? 'pi_retrieved';
      return Promise.resolve({
        gateway: 'STRIPE',
        gatewayPaymentIntentId: piId,
        clientPayload: {
          paymentIntentId: piId,
          clientSecret: `${piId}_secret_mock`,
        },
      });
    },
    verifyWebhook: (rawBody, headers) => realStripeGateway.verifyWebhook(rawBody, headers),
    refundPayment(input: RefundPaymentInput): Promise<RefundPaymentResult> {
      stripeRefundCalls.push(input);
      if (opts?.refundShouldFail) {
        return Promise.reject(new Error('Simulated Stripe refund failure'));
      }
      return Promise.resolve({
        gatewayRefundId: `re_test_${seq++}`,
        status: opts?.refundStatus ?? 'PENDING',
        amountMinor: input.amountMinor,
      });
    },
    fetchPaymentStatus(lookup: FetchPaymentStatusInput): Promise<FetchPaymentStatusResult> {
      return Promise.resolve({
        status: 'CAPTURED',
        gatewayPaymentId: lookup.gatewayPaymentId,
      });
    },
  };

  const razorpayStub: PaymentGateway = {
    gateway: 'RAZORPAY',
    createOrderOrIntent(input: CreatePaymentSessionInput): Promise<CreatePaymentSessionResult> {
      const orderId = `order_test_${seq++}`;
      return Promise.resolve({
        gateway: 'RAZORPAY',
        gatewayOrderId: orderId,
        clientPayload: {
          orderId,
          keyId: 'rzp_test_mock_id',
          amountMinor: input.amountMinor,
          currency: input.currency,
        },
      });
    },
    retrievePaymentSession(
      input: RetrievePaymentSessionInput,
    ): Promise<CreatePaymentSessionResult> {
      return Promise.resolve({
        gateway: 'RAZORPAY',
        gatewayOrderId: input.gatewayOrderId ?? 'order_retrieved',
        clientPayload: {
          orderId: input.gatewayOrderId ?? 'order_retrieved',
          keyId: 'rzp_test_mock_id',
          amountMinor: input.amountMinor,
          currency: input.currency,
        },
      });
    },
    verifyWebhook: (rawBody, headers) => realRazorpayGateway.verifyWebhook(rawBody, headers),
    refundPayment(input: RefundPaymentInput): Promise<RefundPaymentResult> {
      razorpayRefundCalls.push(input);
      if (opts?.refundShouldFail) {
        return Promise.reject(new Error('Simulated Razorpay refund failure'));
      }
      return Promise.resolve({
        gatewayRefundId: `rfnd_test_${seq++}`,
        status: opts?.refundStatus ?? 'PENDING',
        amountMinor: input.amountMinor,
      });
    },
    fetchPaymentStatus(lookup: FetchPaymentStatusInput): Promise<FetchPaymentStatusResult> {
      return Promise.resolve({
        status: 'CAPTURED',
        gatewayPaymentId: lookup.gatewayPaymentId,
      });
    },
  };

  setPaymentGateway('STRIPE', stripeStub);
  setPaymentGateway('RAZORPAY', razorpayStub);

  return { stripeRefundCalls, razorpayRefundCalls };
}

describe('Suite 5 — Payment Webhooks, Refunds & Late-Payment Reconciliation', () => {
  let app: Express;

  beforeAll(async () => {
    await startTestDb();
    app = createApp();
  });

  beforeEach(async () => {
    await clearTestDb();
    resetPaymentGateways();
  });

  afterAll(async () => {
    resetPaymentGateways();
    await stopTestDb();
  });

  it('5.1: Rejects invalid Stripe and Razorpay signatures with 400 and zero DB mutations', async () => {
    const resStripe = await request(app)
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', 't=12345,v1=deadbeef')
      .send(JSON.stringify({ id: 'evt_bad_1', type: 'payment_intent.succeeded' }));

    expect(resStripe.status).toBe(400);
    expect(resStripe.body.error.code).toBe('WEBHOOK_INVALID_SIGNATURE');

    const resRzp = await request(app)
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', 'bad_hmac_signature')
      .send(JSON.stringify({ event: 'payment.captured', payload: {} }));

    expect(resRzp.status).toBe(400);
    expect(resRzp.body.error.code).toBe('WEBHOOK_INVALID_SIGNATURE');
    expect(await WebhookEventModel.countDocuments({})).toBe(0);
  });

  it('5.2: Enforces WebhookEvent idempotency, 503 WEBHOOK_IN_FLIGHT, stale >60s reclaim, and FAILED retry', async () => {
    const seed = await seedPaymentFixture();
    createStubGateways();

    const { booking, payment } = await createBookingWithPaymentSession({
      tenantId: seed.tenantId,
      providerId: seed.providerId,
      serviceId: seed.serviceId,
      customerId: seed.customerAId,
      createdByUserId: seed.customerAId,
      actorRole: 'CUSTOMER',
      serviceStartUtc: seed.slot1Start,
      idempotencyKey: 'suite5-idemp-0001',
      gateway: 'STRIPE',
    });

    const evtPayload = {
      id: 'evt_stripe_idemp_1',
      object: 'event',
      type: 'payment_intent.succeeded',
      created: Math.floor(Date.now() / 1000),
      data: {
        object: {
          id: payment.gatewayPaymentIntentId,
          latest_charge: 'ch_test_1',
          amount_received: 5000,
          currency: 'usd',
          metadata: {
            tenantId: seed.tenantId.toString(),
            bookingId: booking._id.toString(),
            paymentId: payment._id.toString(),
          },
        },
      },
    };
    const signed = signStripeWebhook(evtPayload);

    const first = await request(app)
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', signed.header)
      .send(signed.raw);

    expect(first.status).toBe(200);
    expect(first.body.data.deduplicated).toBe(false);

    // Duplicate delivery -> 200 deduplicated: true, single WebhookEvent row
    const second = await request(app)
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', signed.header)
      .send(signed.raw);

    expect(second.status).toBe(200);
    expect(second.body.data.deduplicated).toBe(true);
    expect(await WebhookEventModel.countDocuments({ eventId: 'evt_stripe_idemp_1' })).toBe(1);

    // In-flight RECEIVED (<60s) -> 503 WEBHOOK_IN_FLIGHT
    await WebhookEventModel.create({
      gateway: 'STRIPE',
      eventId: 'evt_in_flight_1',
      eventType: 'payment_intent.succeeded',
      signatureVerified: true,
      payloadHash: crypto.createHash('sha256').update('x').digest('hex'),
      processingStatus: 'RECEIVED',
      attempts: 1,
      receivedAt: new Date(),
    });

    const inFlightEvt = signStripeWebhook({
      ...evtPayload,
      id: 'evt_in_flight_1',
    });
    const resInFlight = await request(app)
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', inFlightEvt.header)
      .send(inFlightEvt.raw);

    expect(resInFlight.status).toBe(503);
    expect(resInFlight.body.error.code).toBe('WEBHOOK_IN_FLIGHT');

    // Stale RECEIVED (>60s) -> reclaims and processes cleanly
    await WebhookEventModel.updateOne(
      { eventId: 'evt_in_flight_1' },
      { $set: { receivedAt: new Date(Date.now() - 120_000) } },
    );
    const resReclaimed = await request(app)
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', inFlightEvt.header)
      .send(inFlightEvt.raw);
    expect(resReclaimed.status).toBe(200);

    // FAILED -> retries cleanly
    await WebhookEventModel.create({
      gateway: 'STRIPE',
      eventId: 'evt_failed_retry_1',
      eventType: 'payment_intent.succeeded',
      signatureVerified: true,
      payloadHash: crypto.createHash('sha256').update('y').digest('hex'),
      processingStatus: 'FAILED',
      attempts: 1,
      receivedAt: new Date(),
    });
    const failedRetryEvt = signStripeWebhook({
      ...evtPayload,
      id: 'evt_failed_retry_1',
    });
    const resFailedRetry = await request(app)
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', failedRetryEvt.header)
      .send(failedRetryEvt.raw);
    expect(resFailedRetry.status).toBe(200);
  });

  it('5.3: Out-of-order capture on CREATED payment confirms booking and late gateway save never reverts CAPTURED -> PENDING', async () => {
    const seed = await seedPaymentFixture();

    // Delay createOrderOrIntent so webhook arrives while Payment is still CREATED in DB
    let triggerGatewayResolve!: (val: CreatePaymentSessionResult) => void;
    const delayedGatewayPromise = new Promise<CreatePaymentSessionResult>((resolve) => {
      triggerGatewayResolve = resolve;
    });

    setPaymentGateway('STRIPE', {
      gateway: 'STRIPE',
      createOrderOrIntent: () => delayedGatewayPromise,
      verifyWebhook: (rawBody, headers) => realStripeGateway.verifyWebhook(rawBody, headers),
      refundPayment: () =>
        Promise.resolve({ gatewayRefundId: 're_1', status: 'PENDING', amountMinor: 5000 }),
      fetchPaymentStatus: () => Promise.resolve({ status: 'CAPTURED' }),
    });

    const checkoutPromise = createBookingWithPaymentSession({
      tenantId: seed.tenantId,
      providerId: seed.providerId,
      serviceId: seed.serviceId,
      customerId: seed.customerAId,
      createdByUserId: seed.customerAId,
      actorRole: 'CUSTOMER',
      serviceStartUtc: seed.slot1Start,
      idempotencyKey: 'suite5-ooo-0001',
      gateway: 'STRIPE',
    });

    // Wait briefly for Tx #1 to commit Payment { status: 'CREATED' }
    let createdPayment = await PaymentModel.findOne({ tenantId: seed.tenantId });
    for (let i = 0; i < 20 && !createdPayment; i += 1) {
      await new Promise((r) => setTimeout(r, 25));
      createdPayment = await PaymentModel.findOne({ tenantId: seed.tenantId });
    }
    expect(createdPayment?.status).toBe('CREATED');

    const signed = signStripeWebhook({
      id: 'evt_ooo_1',
      type: 'payment_intent.succeeded',
      created: Math.floor(Date.now() / 1000),
      data: {
        object: {
          id: 'pi_ooo_1',
          latest_charge: 'ch_ooo_1',
          amount_received: 5000,
          currency: 'usd',
          metadata: {
            tenantId: seed.tenantId.toString(),
            bookingId: createdPayment!.bookingId.toString(),
            paymentId: createdPayment!._id.toString(),
          },
        },
      },
    });

    const webhookRes = await request(app)
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', signed.header)
      .send(signed.raw);
    expect(webhookRes.status).toBe(200);

    // Now resolve the delayed createOrderOrIntent() call
    triggerGatewayResolve({
      gateway: 'STRIPE',
      gatewayPaymentIntentId: 'pi_ooo_1',
      clientPayload: { paymentIntentId: 'pi_ooo_1', clientSecret: 'sec_ooo_1' },
    });

    const checkoutResult = await checkoutPromise;
    expect(checkoutResult.payment.status).toBe('CAPTURED');
    const bookingAfter = await BookingModel.findById(createdPayment!.bookingId).lean();
    expect(bookingAfter?.status).toBe('CONFIRMED');
  });

  it('5.4: In-session card retry keeps Booking PENDING_PAYMENT until hold expires; Attempt #2 confirms and superseded failure is ignored', async () => {
    const seed = await seedPaymentFixture();
    createStubGateways();

    const { booking, payment: attempt1 } = await createBookingWithPaymentSession({
      tenantId: seed.tenantId,
      providerId: seed.providerId,
      serviceId: seed.serviceId,
      customerId: seed.customerAId,
      createdByUserId: seed.customerAId,
      actorRole: 'CUSTOMER',
      serviceStartUtc: seed.slot1Start,
      idempotencyKey: 'suite5-retry-0001',
      gateway: 'RAZORPAY',
    });

    // Transient payment.failed while hold.expiresAt > now
    const fail1 = signRazorpayWebhook({
      event: 'payment.failed',
      created_at: Math.floor(Date.now() / 1000),
      payload: {
        payment: {
          entity: {
            id: 'pay_rzp_fail_1',
            order_id: attempt1.gatewayOrderId,
            amount: 5000,
            currency: 'USD',
            error_code: 'BAD_REQUEST_ERROR',
            error_description: 'Card declined',
            notes: {
              tenantId: seed.tenantId.toString(),
              bookingId: booking._id.toString(),
              paymentId: attempt1._id.toString(),
            },
          },
        },
      },
    });

    const resFail1 = await request(app)
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', fail1.signature)
      .set('X-Razorpay-Event-Id', 'rzp_evt_fail_1')
      .send(fail1.raw);
    expect(resFail1.status).toBe(200);

    const bookingMid = await BookingModel.findById(booking._id).lean();
    expect(bookingMid?.status).toBe('PENDING_PAYMENT');
    expect(await SlotClaimModel.countDocuments({ bookingId: booking._id, status: 'HELD' })).toBe(2);

    // Request Attempt #2 via POST /api/v1/bookings/:bookingId/payment-session
    const session2Res = await request(app)
      .post(`/api/v1/bookings/${booking._id.toString()}/payment-session`)
      .set('Authorization', `Bearer ${seed.customerAToken}`)
      .set('X-Tenant-Id', seed.tenantId.toString())
      .send({ gateway: 'STRIPE' });
    expect(session2Res.status).toBe(200);
    const attempt2 = session2Res.body.data.payment;
    expect(attempt2.attemptNumber).toBe(2);
    expect(attempt2.gateway).toBe('STRIPE');

    // Delayed payment.failed from Attempt #1 must be ignored
    const delayedFail1 = signRazorpayWebhook({
      event: 'payment.failed',
      created_at: Math.floor(Date.now() / 1000),
      payload: {
        payment: {
          entity: {
            id: 'pay_rzp_fail_1b',
            order_id: attempt1.gatewayOrderId,
            notes: { paymentId: attempt1._id.toString() },
          },
        },
      },
    });
    const resDelayedFail = await request(app)
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', delayedFail1.signature)
      .set('X-Razorpay-Event-Id', 'rzp_evt_fail_1b')
      .send(delayedFail1.raw);
    expect(resDelayedFail.status).toBe(200);
    const ignoredDoc = await WebhookEventModel.findOne({ eventId: 'rzp_evt_fail_1b' }).lean();
    expect(ignoredDoc?.processingStatus).toBe('IGNORED_DUPLICATE_OR_STALE');

    // Capture Attempt #2 -> Booking CONFIRMED
    const cap2 = signStripeWebhook({
      id: 'evt_cap_att2',
      type: 'payment_intent.succeeded',
      created: Math.floor(Date.now() / 1000),
      data: {
        object: {
          id: attempt2.gatewayPaymentIntentId,
          latest_charge: 'ch_att2',
          amount_received: 5000,
          currency: 'usd',
          metadata: { paymentId: attempt2._id },
        },
      },
    });
    const resCap2 = await request(app)
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', cap2.header)
      .send(cap2.raw);
    expect(resCap2.status).toBe(200);

    const bookingFinal = await BookingModel.findById(booking._id).lean();
    expect(bookingFinal?.status).toBe('CONFIRMED');
  });

  it('5.5: Duplicate capture across distinct Payment attempts auto-refunds Attempt #1 without touching Booking', async () => {
    const seed = await seedPaymentFixture();
    const { razorpayRefundCalls } = createStubGateways({ refundStatus: 'PENDING' });

    const { booking, payment: attempt1 } = await createBookingWithPaymentSession({
      tenantId: seed.tenantId,
      providerId: seed.providerId,
      serviceId: seed.serviceId,
      customerId: seed.customerAId,
      createdByUserId: seed.customerAId,
      actorRole: 'CUSTOMER',
      serviceStartUtc: seed.slot1Start,
      idempotencyKey: 'suite5-dupcap-0001',
      gateway: 'RAZORPAY',
    });

    // Switch to STRIPE (Attempt #2) and confirm
    const session2Res = await request(app)
      .post(`/api/v1/bookings/${booking._id.toString()}/payment-session`)
      .set('Authorization', `Bearer ${seed.customerAToken}`)
      .set('X-Tenant-Id', seed.tenantId.toString())
      .send({ gateway: 'STRIPE' });
    const attempt2 = session2Res.body.data.payment;

    const cap2 = signStripeWebhook({
      id: 'evt_dupcap_2',
      type: 'payment_intent.succeeded',
      created: Math.floor(Date.now() / 1000),
      data: {
        object: {
          id: attempt2.gatewayPaymentIntentId,
          latest_charge: 'ch_dupcap_2',
          amount_received: 5000,
          currency: 'usd',
          metadata: { paymentId: attempt2._id },
        },
      },
    });
    await request(app)
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', cap2.header)
      .send(cap2.raw);

    // Delayed capture arrives for superseded Attempt #1
    const cap1 = signRazorpayWebhook({
      event: 'payment.captured',
      created_at: Math.floor(Date.now() / 1000),
      payload: {
        payment: {
          entity: {
            id: 'pay_rzp_dup_1',
            order_id: attempt1.gatewayOrderId,
            amount: 5000,
            currency: 'USD',
            notes: { paymentId: attempt1._id.toString() },
          },
        },
      },
    });
    const resCap1 = await request(app)
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', cap1.signature)
      .set('X-Razorpay-Event-Id', 'rzp_evt_dupcap_1')
      .send(cap1.raw);
    expect(resCap1.status).toBe(200);

    expect(razorpayRefundCalls).toHaveLength(1);
    const p1After = await PaymentModel.findById(attempt1._id).lean();
    expect(p1After?.status).toBe('REFUND_PENDING');
    expect(p1After?.reconciliationStatus).toBe('LATE_CAPTURE_REFUND_PENDING');

    const bookingAfter = await BookingModel.findById(booking._id).lean();
    expect(bookingAfter?.status).toBe('CONFIRMED');
    expect(
      await SlotClaimModel.countDocuments({ bookingId: booking._id, status: 'CONFIRMED' }),
    ).toBe(2);
  });

  it('5.6: Late-payment capture after hold expiry leaves Booking EXPIRED, protects Customer B, triggers auto-refund, and reconciles on refund.updated', async () => {
    const seed = await seedPaymentFixture();
    const { stripeRefundCalls } = createStubGateways({ refundStatus: 'PENDING' });

    const { booking: bookingA, payment: paymentA } = await createBookingWithPaymentSession({
      tenantId: seed.tenantId,
      providerId: seed.providerId,
      serviceId: seed.serviceId,
      customerId: seed.customerAId,
      createdByUserId: seed.customerAId,
      actorRole: 'CUSTOMER',
      serviceStartUtc: seed.slot1Start,
      idempotencyKey: 'suite5-late-a',
      gateway: 'STRIPE',
    });

    // Expire Customer A's hold
    await BookingModel.updateOne(
      { _id: bookingA._id },
      { $set: { 'hold.expiresAt': new Date(Date.now() - 60_000) } },
    );
    await sweepExpiredHolds(new Date());

    // Customer B books & confirms the exact same slot
    const { booking: bookingB, payment: paymentB } = await createBookingWithPaymentSession({
      tenantId: seed.tenantId,
      providerId: seed.providerId,
      serviceId: seed.serviceId,
      customerId: seed.customerBId,
      createdByUserId: seed.customerBId,
      actorRole: 'CUSTOMER',
      serviceStartUtc: seed.slot1Start,
      idempotencyKey: 'suite5-late-b',
      gateway: 'STRIPE',
    });
    const capB = signStripeWebhook({
      id: 'evt_late_b_cap',
      type: 'payment_intent.succeeded',
      created: Math.floor(Date.now() / 1000),
      data: {
        object: {
          id: paymentB.gatewayPaymentIntentId,
          latest_charge: 'ch_b',
          amount_received: 5000,
          currency: 'usd',
          metadata: { paymentId: paymentB._id.toString() },
        },
      },
    });
    await request(app)
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', capB.header)
      .send(capB.raw);

    // Late capture arrives for Customer A
    const lateCapA = signStripeWebhook({
      id: 'evt_late_a_cap',
      type: 'payment_intent.succeeded',
      created: Math.floor(Date.now() / 1000),
      data: {
        object: {
          id: paymentA.gatewayPaymentIntentId,
          latest_charge: 'ch_a_late',
          amount_received: 5000,
          currency: 'usd',
          metadata: { paymentId: paymentA._id.toString() },
        },
      },
    });
    const resLateA = await request(app)
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', lateCapA.header)
      .send(lateCapA.raw);
    expect(resLateA.status).toBe(200);

    expect(stripeRefundCalls).toHaveLength(1);
    const bBAfter = await BookingModel.findById(bookingB._id).lean();
    expect(bBAfter?.status).toBe('CONFIRMED');

    const bAAfter = await BookingModel.findById(bookingA._id).lean();
    expect(bAAfter?.status).toBe('EXPIRED');
    expect(bAAfter?.reconciliation.status).toBe('AUTO_REFUND_INITIATED');

    const alerts = await EmailOutboxModel.find({ bookingId: bookingA._id }).lean();
    const keys = alerts.map((e) => e.templateKey);
    expect(keys).toContain('ADMIN_RECONCILIATION_ALERT');
    expect(keys).toContain('LATE_PAYMENT_REFUND_NOTICE');

    // Subsequent refund.updated (succeeded) transitions to RECONCILED_REFUNDED
    const pAAfter = await PaymentModel.findById(paymentA._id).lean();
    const refundEvt = signStripeWebhook({
      id: 'evt_late_a_ref_ok',
      type: 'refund.updated',
      created: Math.floor(Date.now() / 1000),
      data: {
        object: {
          id: pAAfter!.gatewayRefundId,
          payment_intent: paymentA.gatewayPaymentIntentId,
          amount: 5000,
          currency: 'usd',
          status: 'succeeded',
        },
      },
    });
    await request(app)
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', refundEvt.header)
      .send(refundEvt.raw);

    const bAReconciled = await BookingModel.findById(bookingA._id).lean();
    expect(bAReconciled?.reconciliation.status).toBe('RECONCILED_REFUNDED');
  });

  it('5.7: Refund failure escalates to MANUAL_ACTION_REQUIRED after 5 retries and admin resolve endpoint resolves it', async () => {
    const seed = await seedPaymentFixture();
    createStubGateways({ refundShouldFail: true });

    const { booking, payment } = await createBookingWithPaymentSession({
      tenantId: seed.tenantId,
      providerId: seed.providerId,
      serviceId: seed.serviceId,
      customerId: seed.customerAId,
      createdByUserId: seed.customerAId,
      actorRole: 'CUSTOMER',
      serviceStartUtc: seed.slot2Start,
      idempotencyKey: 'suite5-manual-recon',
      gateway: 'STRIPE',
    });

    await BookingModel.updateOne(
      { _id: booking._id },
      { $set: { 'hold.expiresAt': new Date(Date.now() - 60_000) } },
    );
    await sweepExpiredHolds(new Date());

    const lateCap = signStripeWebhook({
      id: 'evt_manual_recon_cap',
      type: 'payment_intent.succeeded',
      created: Math.floor(Date.now() / 1000),
      data: {
        object: {
          id: payment.gatewayPaymentIntentId,
          latest_charge: 'ch_manual',
          amount_received: 5000,
          currency: 'usd',
          metadata: { paymentId: payment._id.toString() },
        },
      },
    });
    await request(app)
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', lateCap.header)
      .send(lateCap.raw);

    // 4 more sweeps -> reaches 5 total attempts -> MANUAL_ACTION_REQUIRED
    for (let i = 0; i < 4; i += 1) {
      await sweepPaymentReconciliations();
    }

    const listRes = await request(app)
      .get(`/api/v1/tenants/${seed.tenantId.toString()}/reconciliations`)
      .set('Authorization', `Bearer ${seed.adminToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data).toHaveLength(1);
    expect(listRes.body.data[0].reconciliation.status).toBe('MANUAL_ACTION_REQUIRED');

    const resolveRes = await request(app)
      .post(
        `/api/v1/tenants/${seed.tenantId.toString()}/reconciliations/${booking._id.toString()}/resolve`,
      )
      .set('Authorization', `Bearer ${seed.adminToken}`)
      .send({ resolutionNotes: 'Refunded manually via Stripe Dashboard' });
    expect(resolveRes.status).toBe(200);
    expect(resolveRes.body.data.booking.reconciliation.status).toBe('RECONCILED_REFUNDED');
  });

  it('5.8: Rejects partial refund (400), executes full refund, recovers stuck refund via Sweep #5, and enforces customer payment history scoping', async () => {
    const seed = await seedPaymentFixture();
    createStubGateways({ refundStatus: 'SUCCEEDED' });

    const { booking, payment } = await createBookingWithPaymentSession({
      tenantId: seed.tenantId,
      providerId: seed.providerId,
      serviceId: seed.serviceId,
      customerId: seed.customerAId,
      createdByUserId: seed.customerAId,
      actorRole: 'CUSTOMER',
      serviceStartUtc: seed.slot1Start,
      idempotencyKey: 'suite5-refund-0001',
      gateway: 'STRIPE',
    });

    const cap = signStripeWebhook({
      id: 'evt_ref_cap_1',
      type: 'payment_intent.succeeded',
      created: Math.floor(Date.now() / 1000),
      data: {
        object: {
          id: payment.gatewayPaymentIntentId,
          latest_charge: 'ch_ref_1',
          amount_received: 5000,
          currency: 'usd',
          metadata: { paymentId: payment._id.toString() },
        },
      },
    });
    await request(app)
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', cap.header)
      .send(cap.raw);

    // Partial refund rejected 400
    const partialRes = await request(app)
      .post(`/api/v1/tenants/${seed.tenantId.toString()}/payments/${payment._id.toString()}/refund`)
      .set('Authorization', `Bearer ${seed.adminToken}`)
      .send({ reason: 'Partial test', amountMinor: 2500 });
    expect(partialRes.status).toBe(400);
    expect(partialRes.body.error.code).toBe('VALIDATION_ERROR');

    // Full refund succeeds
    const fullRes = await request(app)
      .post(`/api/v1/tenants/${seed.tenantId.toString()}/payments/${payment._id.toString()}/refund`)
      .set('Authorization', `Bearer ${seed.adminToken}`)
      .send({ reason: 'Customer requested cancellation' });
    expect(fullRes.status).toBe(200);
    expect(fullRes.body.data.payment.status).toBe('REFUNDED');

    const bAfter = await BookingModel.findById(booking._id).lean();
    expect(bAfter?.status).toBe('REFUNDED');

    // Customer payment history scoping (Customer A sees 1, Customer B sees 0)
    const histA = await request(app)
      .get('/api/v1/payments')
      .set('Authorization', `Bearer ${seed.customerAToken}`)
      .set('X-Tenant-Id', seed.tenantId.toString());
    expect(histA.status).toBe(200);
    expect(histA.body.data).toHaveLength(1);

    const histB = await request(app)
      .get('/api/v1/payments')
      .set('Authorization', `Bearer ${seed.customerBToken}`)
      .set('X-Tenant-Id', seed.tenantId.toString());
    expect(histB.status).toBe(200);
    expect(histB.body.data).toHaveLength(0);

    // Sweep #5 stuck refund recovery
    const { booking: booking2, payment: payment2 } = await createBookingWithPaymentSession({
      tenantId: seed.tenantId,
      providerId: seed.providerId,
      serviceId: seed.serviceId,
      customerId: seed.customerBId,
      createdByUserId: seed.customerBId,
      actorRole: 'CUSTOMER',
      serviceStartUtc: seed.slot2Start,
      idempotencyKey: 'suite5-stuck-refund',
      gateway: 'STRIPE',
    });
    await PaymentModel.updateOne(
      { _id: payment2._id },
      {
        $set: {
          status: 'REFUND_PENDING',
          refundInitiatedAt: new Date(Date.now() - 30_000),
          gatewayPaymentId: 'ch_stuck_2',
        },
      },
    );
    const sweepRes = await sweepPaymentReconciliations();
    expect(sweepRes.stuckRefundsProcessed).toBe(1);
    const p2After = await PaymentModel.findById(payment2._id).lean();
    expect(p2After?.status).toBe('REFUNDED');
    const b2After = await BookingModel.findById(booking2._id).lean();
    expect(b2After?.status).toBe('REFUNDED');
  });
});
