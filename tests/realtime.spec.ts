import http from 'node:http';
import jwt from 'jsonwebtoken';
import { DateTime } from 'luxon';
import { Types } from 'mongoose';
import { io as createSocketClient, type Socket } from 'socket.io-client';
import request from 'supertest';
import { createApp } from '../src/app';
import { env } from '../src/core/env';
import { postCommitBus } from '../src/core/post-commit-bus';
import { AvailabilityRuleModel } from '../src/modules/availability/availability-rule.model';
import { executeHoldTransaction } from '../src/modules/booking/booking-hold.engine';
import { ProviderProfileModel } from '../src/modules/catalog/provider-profile.model';
import { ServiceModel } from '../src/modules/catalog/service.model';
import { clearRevokedBeforeCacheForTests } from '../src/modules/identity/identity.service';
import { signAccessToken } from '../src/modules/identity/identity.tokens';
import { UserModel } from '../src/modules/identity/user.model';
import {
  attachRealtimeServer,
  getAdminRoom,
  getCustomerRoom,
  getProviderRoom,
  getSlotsRoom,
  type RealtimeServerHandle,
  type RoomSubscriptionAck,
} from '../src/modules/realtime/socket.server';
import { TenantMembershipModel } from '../src/modules/tenants/tenant-membership.model';
import { TenantModel } from '../src/modules/tenants/tenant.model';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.helper';

jest.setTimeout(60_000);

interface RealtimeFixture {
  tenantId: Types.ObjectId;
  otherTenantId: Types.ObjectId;
  providerAId: Types.ObjectId;
  providerBId: Types.ObjectId;
  serviceId: Types.ObjectId;
  adminUserId: Types.ObjectId;
  providerAUserId: Types.ObjectId;
  providerBUserId: Types.ObjectId;
  customerAUserId: Types.ObjectId;
  customerBUserId: Types.ObjectId;
  adminToken: string;
  providerAToken: string;
  providerBToken: string;
  customerAToken: string;
  customerBToken: string;
  slotStartIso: string;
  slotStartDate: Date;
}

function connectSocket(baseUrl: string, token?: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createSocketClient(baseUrl, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      auth: token !== undefined ? { token } : {},
    });

    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error('Timed out waiting for socket connection'));
    }, 5000);

    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });

    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      socket.disconnect();
      reject(err);
    });
  });
}

function emitWithAck<T = RoomSubscriptionAck>(
  socket: Socket,
  event: string,
  payload: unknown,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for ack on ${event}`));
    }, 5000);

    socket.emit(event, payload, (response: T) => {
      clearTimeout(timer);
      resolve(response);
    });
  });
}

function waitForEvent<T = unknown>(socket: Socket, event: string, timeoutMs = 3000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timed out waiting for event "${event}"`));
    }, timeoutMs);

    const handler = (data: T): void => {
      clearTimeout(timer);
      resolve(data);
    };

    socket.once(event, handler);
  });
}

async function seedRealtimeFixture(): Promise<RealtimeFixture> {
  const adminUserId = new Types.ObjectId();
  const providerAUserId = new Types.ObjectId();
  const providerBUserId = new Types.ObjectId();
  const customerAUserId = new Types.ObjectId();
  const customerBUserId = new Types.ObjectId();

  await UserModel.create([
    {
      _id: adminUserId,
      email: 'admin@rt-test.local',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
      fullName: 'Admin User',
      platformRole: 'STANDARD',
      status: 'ACTIVE',
      emailVerified: true,
    },
    {
      _id: providerAUserId,
      email: 'providera@rt-test.local',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
      fullName: 'Provider Alpha',
      platformRole: 'STANDARD',
      status: 'ACTIVE',
      emailVerified: true,
    },
    {
      _id: providerBUserId,
      email: 'providerb@rt-test.local',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
      fullName: 'Provider Beta',
      platformRole: 'STANDARD',
      status: 'ACTIVE',
      emailVerified: true,
    },
    {
      _id: customerAUserId,
      email: 'customera@rt-test.local',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
      fullName: 'Customer Alpha',
      platformRole: 'STANDARD',
      status: 'ACTIVE',
      emailVerified: true,
    },
    {
      _id: customerBUserId,
      email: 'customerb@rt-test.local',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
      fullName: 'Customer Beta',
      platformRole: 'STANDARD',
      status: 'ACTIVE',
      emailVerified: true,
    },
  ]);

  const tenant = await TenantModel.create({
    name: 'Realtime Clinic',
    slug: 'realtime-clinic',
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
      enabledGateways: ['STRIPE'],
      defaultGateway: 'STRIPE',
    },
    ownerUserId: adminUserId,
  });

  const otherTenant = await TenantModel.create({
    name: 'Other Clinic',
    slug: 'other-clinic',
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
      enabledGateways: ['STRIPE'],
      defaultGateway: 'STRIPE',
    },
    ownerUserId: adminUserId,
  });

  const service = await ServiceModel.create({
    tenantId: tenant._id,
    name: 'Realtime Consultation',
    slug: 'realtime-consult',
    durationMinutes: 30,
    beforeBufferMinutes: 0,
    afterBufferMinutes: 0,
    priceMinor: 5000,
    currency: 'USD',
    isActive: true,
    displayOrder: 1,
  });

  const [providerA, providerB] = await ProviderProfileModel.create([
    {
      tenantId: tenant._id,
      userId: providerAUserId,
      displayName: 'Provider Alpha',
      slug: 'provider-alpha',
      timezone: 'UTC',
      serviceIds: [service._id],
      isActive: true,
    },
    {
      tenantId: tenant._id,
      userId: providerBUserId,
      displayName: 'Provider Beta',
      slug: 'provider-beta',
      timezone: 'UTC',
      serviceIds: [service._id],
      isActive: true,
    },
  ]);

  await TenantMembershipModel.create([
    {
      tenantId: tenant._id,
      userId: adminUserId,
      role: 'TENANT_ADMIN',
      status: 'ACTIVE',
      joinedAt: new Date(),
    },
    {
      tenantId: tenant._id,
      userId: providerAUserId,
      role: 'PROVIDER',
      status: 'ACTIVE',
      joinedAt: new Date(),
    },
    {
      tenantId: tenant._id,
      userId: providerBUserId,
      role: 'PROVIDER',
      status: 'ACTIVE',
      joinedAt: new Date(),
    },
    {
      tenantId: tenant._id,
      userId: customerAUserId,
      role: 'CUSTOMER',
      status: 'ACTIVE',
      joinedAt: new Date(),
    },
    {
      tenantId: tenant._id,
      userId: customerBUserId,
      role: 'CUSTOMER',
      status: 'ACTIVE',
      joinedAt: new Date(),
    },
  ]);

  const targetDay = DateTime.utc().plus({ days: 3 }).startOf('day');
  await AvailabilityRuleModel.create({
    tenantId: tenant._id,
    providerId: providerA!._id,
    dayOfWeek: targetDay.weekday,
    isWorkingDay: true,
    workingWindows: [{ startTime: '09:00', endTime: '17:00' }],
    breaks: [],
    isActive: true,
  });

  const slotStartDt = targetDay.set({ hour: 10, minute: 0, second: 0, millisecond: 0 });

  return {
    tenantId: tenant._id,
    otherTenantId: otherTenant._id,
    providerAId: providerA!._id,
    providerBId: providerB!._id,
    serviceId: service._id,
    adminUserId,
    providerAUserId,
    providerBUserId,
    customerAUserId,
    customerBUserId,
    adminToken: signAccessToken({ userId: adminUserId.toString(), platformRole: 'STANDARD' }).token,
    providerAToken: signAccessToken({
      userId: providerAUserId.toString(),
      platformRole: 'STANDARD',
    }).token,
    providerBToken: signAccessToken({
      userId: providerBUserId.toString(),
      platformRole: 'STANDARD',
    }).token,
    customerAToken: signAccessToken({
      userId: customerAUserId.toString(),
      platformRole: 'STANDARD',
    }).token,
    customerBToken: signAccessToken({
      userId: customerBUserId.toString(),
      platformRole: 'STANDARD',
    }).token,
    slotStartIso: slotStartDt.toISO(),
    slotStartDate: slotStartDt.toJSDate(),
  };
}

describe('Suite 6 — Socket.IO Room Security & Post-Commit Guarantees', () => {
  const app = createApp();
  let httpServer: http.Server;
  let realtime: RealtimeServerHandle;
  let baseUrl: string;
  const openSockets: Socket[] = [];

  const trackSocket = (socket: Socket): Socket => {
    openSockets.push(socket);
    return socket;
  };

  beforeAll(async () => {
    await startTestDb();
  });

  beforeEach(async () => {
    clearRevokedBeforeCacheForTests();
    httpServer = http.createServer(app);
    realtime = attachRealtimeServer(httpServer);
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = httpServer.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind ephemeral HTTP port');
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    for (const s of openSockets.splice(0, openSockets.length)) {
      s.disconnect();
    }
    await realtime.close();
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
    postCommitBus.removeAllListeners();
    clearRevokedBeforeCacheForTests();
    await clearTestDb();
  });

  afterAll(async () => {
    await stopTestDb();
  });

  it('rejects unauthenticated, expired, wrong-secret, and password-invalidated handshakes', async () => {
    const fixture = await seedRealtimeFixture();

    await expect(connectSocket(baseUrl)).rejects.toThrow(/UNAUTHORIZED/);
    await expect(connectSocket(baseUrl, '')).rejects.toThrow(/UNAUTHORIZED/);

    const wrongSecretToken = jwt.sign(
      { sub: fixture.customerAUserId.toString(), platformRole: 'STANDARD', jti: 'bad-jti' },
      'wrong_secret_0123456789abcdef0123456789abcdef',
      { expiresIn: '15m' },
    );
    await expect(connectSocket(baseUrl, wrongSecretToken)).rejects.toThrow(/UNAUTHORIZED/);

    const expiredToken = jwt.sign(
      { sub: fixture.customerAUserId.toString(), platformRole: 'STANDARD', jti: 'exp-jti' },
      env.JWT_ACCESS_SECRET,
      { expiresIn: -10 },
    );
    await expect(connectSocket(baseUrl, expiredToken)).rejects.toThrow(/UNAUTHORIZED/);

    // Simulate password change after token issuance
    await UserModel.updateOne(
      { _id: fixture.customerAUserId },
      { $set: { passwordChangedAt: new Date(Date.now() + 60_000) } },
    );
    await expect(connectSocket(baseUrl, fixture.customerAToken)).rejects.toThrow(/UNAUTHORIZED/);
  });

  it('enforces strict room authorization for customer, provider, admin, and cross-tenant rooms', async () => {
    const fixture = await seedRealtimeFixture();

    const customerASocket = trackSocket(await connectSocket(baseUrl, fixture.customerAToken));
    const providerASocket = trackSocket(await connectSocket(baseUrl, fixture.providerAToken));
    const adminSocket = trackSocket(await connectSocket(baseUrl, fixture.adminToken));

    // Customer A cannot join Customer B's room, Admin room, or Provider A's private room
    const joinCustomerB = await emitWithAck(customerASocket, 'subscribe:customer', {
      tenantId: fixture.tenantId.toString(),
      customerId: fixture.customerBUserId.toString(),
    });
    expect(joinCustomerB).toEqual({ ok: false, error: 'FORBIDDEN' });

    const joinAdminAsCust = await emitWithAck(customerASocket, 'subscribe:admin', {
      tenantId: fixture.tenantId.toString(),
    });
    expect(joinAdminAsCust).toEqual({ ok: false, error: 'FORBIDDEN' });

    const joinProviderAsCust = await emitWithAck(customerASocket, 'subscribe:provider', {
      tenantId: fixture.tenantId.toString(),
      providerId: fixture.providerAId.toString(),
    });
    expect(joinProviderAsCust).toEqual({ ok: false, error: 'FORBIDDEN' });

    // Customer A can join their own customer room and active provider's :slots room
    const joinOwnCust = await emitWithAck(customerASocket, 'subscribe:customer', {
      tenantId: fixture.tenantId.toString(),
      customerId: fixture.customerAUserId.toString(),
    });
    expect(joinOwnCust).toEqual({
      ok: true,
      room: getCustomerRoom(fixture.tenantId.toString(), fixture.customerAUserId.toString()),
    });

    const joinSlots = await emitWithAck(customerASocket, 'subscribe:slots', {
      tenantId: fixture.tenantId.toString(),
      providerId: fixture.providerAId.toString(),
    });
    expect(joinSlots).toEqual({
      ok: true,
      room: getSlotsRoom(fixture.tenantId.toString(), fixture.providerAId.toString()),
    });

    // Provider A cannot join Provider B's private room, but CAN join their own
    const joinProviderB = await emitWithAck(providerASocket, 'subscribe:provider', {
      tenantId: fixture.tenantId.toString(),
      providerId: fixture.providerBId.toString(),
    });
    expect(joinProviderB).toEqual({ ok: false, error: 'FORBIDDEN' });

    const joinProviderA = await emitWithAck(providerASocket, 'subscribe:provider', {
      tenantId: fixture.tenantId.toString(),
      providerId: fixture.providerAId.toString(),
    });
    expect(joinProviderA).toEqual({
      ok: true,
      room: getProviderRoom(fixture.tenantId.toString(), fixture.providerAId.toString()),
    });

    // Cross-tenant isolation: Admin of tenant 1 cannot join tenant 2's admin room
    const joinOtherAdmin = await emitWithAck(adminSocket, 'subscribe:admin', {
      tenantId: fixture.otherTenantId.toString(),
    });
    expect(joinOtherAdmin).toEqual({ ok: false, error: 'FORBIDDEN' });

    // Admin CAN join tenant 1's admin room and provider A's room
    const joinAdmin = await emitWithAck(adminSocket, 'subscribe:admin', {
      tenantId: fixture.tenantId.toString(),
    });
    expect(joinAdmin).toEqual({
      ok: true,
      room: getAdminRoom(fixture.tenantId.toString()),
    });

    const joinProviderAsAdmin = await emitWithAck(adminSocket, 'subscribe:provider', {
      tenantId: fixture.tenantId.toString(),
      providerId: fixture.providerAId.toString(),
    });
    expect(joinProviderAsAdmin).toEqual({
      ok: true,
      room: getProviderRoom(fixture.tenantId.toString(), fixture.providerAId.toString()),
    });
  });

  it('emits slot:held, booking:created, slot:released, and booking:cancelled only after commit with zero PII in :slots', async () => {
    const fixture = await seedRealtimeFixture();

    const viewerSocket = trackSocket(await connectSocket(baseUrl, fixture.customerBToken));
    const customerASocket = trackSocket(await connectSocket(baseUrl, fixture.customerAToken));
    const providerASocket = trackSocket(await connectSocket(baseUrl, fixture.providerAToken));
    const adminSocket = trackSocket(await connectSocket(baseUrl, fixture.adminToken));

    await Promise.all([
      emitWithAck(viewerSocket, 'subscribe:slots', {
        tenantId: fixture.tenantId.toString(),
        providerId: fixture.providerAId.toString(),
      }),
      emitWithAck(customerASocket, 'subscribe:customer', {
        tenantId: fixture.tenantId.toString(),
      }),
      emitWithAck(providerASocket, 'subscribe:provider', {
        tenantId: fixture.tenantId.toString(),
        providerId: fixture.providerAId.toString(),
      }),
      emitWithAck(adminSocket, 'subscribe:admin', {
        tenantId: fixture.tenantId.toString(),
      }),
    ]);

    const viewerEvents: string[] = [];
    viewerSocket.on('slot:held', () => viewerEvents.push('slot:held'));
    viewerSocket.on('booking:created', () => viewerEvents.push('booking:created'));

    // 1. Aborted transaction must emit NOTHING
    await expect(
      executeHoldTransaction(
        {
          tenantId: fixture.tenantId,
          providerId: fixture.providerAId,
          serviceId: fixture.serviceId,
          customerId: fixture.customerAUserId,
          createdByUserId: fixture.customerAUserId,
          actorRole: 'CUSTOMER',
          serviceStartUtc: fixture.slotStartDate,
          idempotencyKey: 'abort-test-key-1',
        },
        () => Promise.reject(new Error('Simulated beforeCommit failure')),
      ),
    ).rejects.toThrow('Simulated beforeCommit failure');

    await new Promise((r) => setTimeout(r, 150));
    expect(viewerEvents).toHaveLength(0);

    // 2. Real committed booking via HTTP POST /api/v1/bookings
    const slotHeldPromise = waitForEvent<Record<string, unknown>>(viewerSocket, 'slot:held');
    const custCreatedPromise = waitForEvent<Record<string, unknown>>(
      customerASocket,
      'booking:created',
    );
    const provCreatedPromise = waitForEvent<Record<string, unknown>>(
      providerASocket,
      'booking:created',
    );
    const adminCreatedPromise = waitForEvent<Record<string, unknown>>(
      adminSocket,
      'booking:created',
    );

    const createRes = await request(app)
      .post('/api/v1/bookings')
      .set('Authorization', `Bearer ${fixture.customerAToken}`)
      .set('X-Tenant-Id', fixture.tenantId.toString())
      .set('Idempotency-Key', 'rt-booking-key-1')
      .send({
        providerId: fixture.providerAId.toString(),
        serviceId: fixture.serviceId.toString(),
        serviceStartUtc: fixture.slotStartIso,
      });

    expect(createRes.status).toBe(201);
    const bookingId = createRes.body.data.booking._id as string;

    const [slotHeldPayload, custCreated, provCreated, adminCreated] = await Promise.all([
      slotHeldPromise,
      custCreatedPromise,
      provCreatedPromise,
      adminCreatedPromise,
    ]);

    // :slots room MUST NOT contain any PII or bookingId
    expect(slotHeldPayload).toMatchObject({
      tenantId: fixture.tenantId.toString(),
      providerId: fixture.providerAId.toString(),
    });
    expect(Array.isArray(slotHeldPayload.slotStartUtc)).toBe(true);
    expect(typeof slotHeldPayload.expiresAt).toBe('string');
    expect(slotHeldPayload).not.toHaveProperty('bookingId');
    expect(slotHeldPayload).not.toHaveProperty('customerId');
    expect(slotHeldPayload).not.toHaveProperty('customerSnapshot');

    expect(custCreated.bookingId).toBe(bookingId);
    expect(provCreated.bookingId).toBe(bookingId);
    expect(adminCreated.bookingId).toBe(bookingId);

    // 3. Cancel booking -> :slots receives slot:released (zero PII), private rooms receive booking:cancelled
    const slotReleasedPromise = waitForEvent<Record<string, unknown>>(
      viewerSocket,
      'slot:released',
    );
    const custCancelledPromise = waitForEvent<Record<string, unknown>>(
      customerASocket,
      'booking:cancelled',
    );

    const cancelRes = await request(app)
      .post(`/api/v1/bookings/${bookingId}/cancel`)
      .set('Authorization', `Bearer ${fixture.customerAToken}`)
      .set('X-Tenant-Id', fixture.tenantId.toString())
      .send({ reason: 'Customer changed plans' });

    expect(cancelRes.status).toBe(200);

    const [slotReleasedPayload, custCancelled] = await Promise.all([
      slotReleasedPromise,
      custCancelledPromise,
    ]);

    expect(slotReleasedPayload).toMatchObject({
      tenantId: fixture.tenantId.toString(),
      providerId: fixture.providerAId.toString(),
      reason: 'CANCELLED',
    });
    expect(slotReleasedPayload).not.toHaveProperty('bookingId');
    expect(slotReleasedPayload).not.toHaveProperty('customerId');
    expect(custCancelled.bookingId).toBe(bookingId);
    expect(custCancelled.status).toBe('CANCELLED');

    // 4. Unsubscribe stops further :slots events
    const unsubRes = await emitWithAck(viewerSocket, 'unsubscribe:slots', {
      tenantId: fixture.tenantId.toString(),
      providerId: fixture.providerAId.toString(),
    });
    expect(unsubRes).toEqual({
      ok: true,
      room: getSlotsRoom(fixture.tenantId.toString(), fixture.providerAId.toString()),
    });

    const receivedAfterUnsub: unknown[] = [];
    viewerSocket.on('slot:held', (p) => receivedAfterUnsub.push(p));
    postCommitBus.publish('slot:held', {
      tenantId: fixture.tenantId.toString(),
      providerId: fixture.providerAId.toString(),
      slotStartUtc: [fixture.slotStartIso],
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(receivedAfterUnsub).toHaveLength(0);
  });
});
