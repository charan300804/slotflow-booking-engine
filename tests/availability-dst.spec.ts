import type { Express } from 'express';
import { Types } from 'mongoose';
import request from 'supertest';
import { createApp } from '../src/app';
import { runInTransaction } from '../src/core/db';
import { ConflictError } from '../src/core/errors';
import { discretizeOccupiedSlots } from '../src/core/time';
import {
  assertWindowBookableInTx,
  getAvailableSlots,
} from '../src/modules/availability/availability.engine';
import { setSlotClaimReaderPort } from '../src/modules/availability/availability.ports';
import {
  publicAvailabilityRouter,
  tenantAvailabilityRouter,
} from '../src/modules/availability/availability.routes';
import { ProviderProfileModel } from '../src/modules/catalog/provider-profile.model';
import { ServiceModel } from '../src/modules/catalog/service.model';
import { UserModel } from '../src/modules/identity/user.model';
import { TenantMembershipModel } from '../src/modules/tenants/tenant-membership.model';
import { TenantModel } from '../src/modules/tenants/tenant.model';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.helper';

const PASSWORD = 'StrongPass!2026A';

async function seedTenantProviderService(options: {
  slug: string;
  timezone: string;
  durationMinutes?: number;
  beforeBufferMinutes?: number;
  afterBufferMinutes?: number;
  minNoticeMinutes?: number;
}) {
  const adminUser = await UserModel.create({
    email: `admin-${options.slug}-${Date.now()}@example.com`,
    passwordHash: 'hashed',
    fullName: 'Tenant Admin',
    status: 'ACTIVE',
  });
  const providerUser = await UserModel.create({
    email: `provider-${options.slug}-${Date.now()}@example.com`,
    passwordHash: 'hashed',
    fullName: 'Provider User',
    status: 'ACTIVE',
  });

  const tenant = await TenantModel.create({
    name: `Clinic ${options.slug}`,
    slug: options.slug,
    status: 'ACTIVE',
    timezone: options.timezone,
    currency: 'USD',
    bookingSettings: {
      slotStepMinutes: 15,
      defaultHoldMinutes: 10,
      minNoticeMinutes: options.minNoticeMinutes ?? 0,
      maxAdvanceBookingDays: 365,
      cancellationWindowMinutes: 120,
    },
    ownerUserId: adminUser._id,
  });

  await TenantMembershipModel.create([
    { tenantId: tenant._id, userId: adminUser._id, role: 'TENANT_ADMIN', status: 'ACTIVE' },
    { tenantId: tenant._id, userId: providerUser._id, role: 'PROVIDER', status: 'ACTIVE' },
  ]);

  const service = await ServiceModel.create({
    tenantId: tenant._id,
    name: 'Consultation',
    slug: `consult-${Date.now()}`,
    durationMinutes: options.durationMinutes ?? 30,
    beforeBufferMinutes: options.beforeBufferMinutes ?? 0,
    afterBufferMinutes: options.afterBufferMinutes ?? 0,
    priceMinor: 5000,
    currency: 'USD',
    isActive: true,
    displayOrder: 1,
  });

  const provider = await ProviderProfileModel.create({
    tenantId: tenant._id,
    userId: providerUser._id,
    displayName: 'Dr. Test',
    slug: `dr-test-${Date.now()}`,
    timezone: options.timezone,
    serviceIds: [service._id],
    isActive: true,
  });

  return { tenant, provider, service, adminUser, providerUser };
}

describe('Suite 3 — Availability Engine & DST Transitions', () => {
  let app: Express;

  beforeAll(async () => {
    await startTestDb();
    app = createApp({
      mountExtraRoutes: (expressApp) => {
        expressApp.use('/api/v1/t', publicAvailabilityRouter);
        expressApp.use('/api/v1/tenants', tenantAvailabilityRouter);
      },
    });
  });

  afterEach(async () => {
    setSlotClaimReaderPort(null);
    await clearTestDb();
  });

  afterAll(async () => {
    await stopTestDb();
  });

  it('computes weekly rules, breaks, 24:00 boundary, and service-specific overrides', async () => {
    const { tenant, provider, service, adminUser } = await seedTenantProviderService({
      slug: 'weekly-test',
      timezone: 'UTC',
      durationMinutes: 30,
      beforeBufferMinutes: 15,
      afterBufferMinutes: 15,
    });

    const otherService = await ServiceModel.create({
      tenantId: tenant._id,
      name: 'Late Night Session',
      slug: 'late-night',
      durationMinutes: 30,
      beforeBufferMinutes: 0,
      afterBufferMinutes: 0,
      priceMinor: 6000,
      currency: 'USD',
      isActive: true,
      displayOrder: 2,
    });
    await ProviderProfileModel.updateOne(
      { _id: provider._id },
      { $push: { serviceIds: otherService._id } },
    );

    // 2026-04-06 is Monday (dayOfWeek = 1)
    const registerRes = await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'owner-weekly@example.com', password: PASSWORD, fullName: 'Owner' })
      .expect(201);
    const token = registerRes.body.data.accessToken as string;
    const regUserId = new Types.ObjectId(registerRes.body.data.user.id as string);
    await TenantMembershipModel.create({
      tenantId: tenant._id,
      userId: regUserId,
      role: 'TENANT_ADMIN',
      status: 'ACTIVE',
    });

    // Generic Monday rule: 09:00 - 12:00 with break 10:00 - 11:00
    await request(app)
      .put(
        `/api/v1/tenants/${tenant._id.toString()}/providers/${provider._id.toString()}/availability-rules`,
      )
      .set('Authorization', `Bearer ${token}`)
      .send({
        rules: [
          {
            dayOfWeek: 1,
            isWorkingDay: true,
            workingWindows: [{ startTime: '09:00', endTime: '12:00' }],
            breaks: [{ startTime: '10:00', endTime: '11:00' }],
          },
        ],
      })
      .expect(200);

    // Service-specific override for otherService ending at 24:00
    await request(app)
      .put(
        `/api/v1/tenants/${tenant._id.toString()}/providers/${provider._id.toString()}/availability-rules`,
      )
      .set('Authorization', `Bearer ${token}`)
      .send({
        serviceId: otherService._id.toString(),
        rules: [
          {
            dayOfWeek: 1,
            isWorkingDay: true,
            workingWindows: [{ startTime: '23:00', endTime: '24:00' }],
            breaks: [],
          },
        ],
      })
      .expect(200);

    const baseResult = await getAvailableSlots({
      tenantId: tenant._id,
      providerId: provider._id,
      serviceId: service._id,
      fromUtc: new Date('2026-04-06T00:00:00Z'),
      toUtc: new Date('2026-04-07T00:00:00Z'),
      now: new Date('2026-04-05T00:00:00Z'),
    });

    // With 15m before + 30m dur + 15m after = 60m span:
    // [09:00, 10:00) -> only 09:15Z fits ([09:00, 10:00))
    // [11:00, 12:00) -> only 11:15Z fits ([11:00, 12:00))
    expect(baseResult.slots.map((s) => s.slotStartUtc)).toEqual([
      '2026-04-06T09:15:00.000Z',
      '2026-04-06T11:15:00.000Z',
    ]);

    const lateResult = await getAvailableSlots({
      tenantId: tenant._id,
      providerId: provider._id,
      serviceId: otherService._id,
      fromUtc: new Date('2026-04-06T00:00:00Z'),
      toUtc: new Date('2026-04-07T00:00:00Z'),
      now: new Date('2026-04-05T00:00:00Z'),
    });

    // 23:00 - 24:00 with 30m duration -> 23:00Z, 23:15Z, 23:30Z
    expect(lateResult.slots.map((s) => s.slotStartUtc)).toEqual([
      '2026-04-06T23:00:00.000Z',
      '2026-04-06T23:15:00.000Z',
      '2026-04-06T23:30:00.000Z',
    ]);
    expect(adminUser._id).toBeDefined();
  });

  it('enforces AvailabilityException precedence (HOLIDAY_CLOSED > CUSTOM_HOURS - BLOCKED_WINDOW)', async () => {
    const { tenant, provider, service } = await seedTenantProviderService({
      slug: 'exceptions-test',
      timezone: 'UTC',
      durationMinutes: 30,
    });

    const regRes = await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'admin-ex@example.com', password: PASSWORD, fullName: 'Admin' })
      .expect(201);
    const token = regRes.body.data.accessToken as string;
    await TenantMembershipModel.create({
      tenantId: tenant._id,
      userId: new Types.ObjectId(regRes.body.data.user.id as string),
      role: 'TENANT_ADMIN',
      status: 'ACTIVE',
    });

    // Monday 2026-04-06: 09:00 - 12:00
    await request(app)
      .put(
        `/api/v1/tenants/${tenant._id.toString()}/providers/${provider._id.toString()}/availability-rules`,
      )
      .set('Authorization', `Bearer ${token}`)
      .send({
        rules: [
          {
            dayOfWeek: 1,
            isWorkingDay: true,
            workingWindows: [{ startTime: '09:00', endTime: '12:00' }],
            breaks: [],
          },
        ],
      })
      .expect(200);

    // Add CUSTOM_HOURS 14:00 - 16:00 and BLOCKED_WINDOW 14:30 - 15:30 on 2026-04-06
    await request(app)
      .post(
        `/api/v1/tenants/${tenant._id.toString()}/providers/${provider._id.toString()}/availability-exceptions`,
      )
      .set('Authorization', `Bearer ${token}`)
      .send({
        dateLocal: '2026-04-06',
        type: 'CUSTOM_HOURS',
        windows: [{ startTime: '14:00', endTime: '16:00' }],
      })
      .expect(201);

    await request(app)
      .post(
        `/api/v1/tenants/${tenant._id.toString()}/providers/${provider._id.toString()}/availability-exceptions`,
      )
      .set('Authorization', `Bearer ${token}`)
      .send({
        dateLocal: '2026-04-06',
        type: 'BLOCKED_WINDOW',
        windows: [{ startTime: '14:30', endTime: '15:30' }],
      })
      .expect(201);

    const customRes = await getAvailableSlots({
      tenantId: tenant._id,
      providerId: provider._id,
      serviceId: service._id,
      fromUtc: new Date('2026-04-06T00:00:00Z'),
      toUtc: new Date('2026-04-07T00:00:00Z'),
      now: new Date('2026-04-05T00:00:00Z'),
    });

    expect(customRes.slots.map((s) => s.slotStartUtc)).toEqual([
      '2026-04-06T14:00:00.000Z',
      '2026-04-06T15:30:00.000Z',
    ]);

    // Now add HOLIDAY_CLOSED on 2026-04-06 -> wipes entire day
    const holidayRes = await request(app)
      .post(
        `/api/v1/tenants/${tenant._id.toString()}/providers/${provider._id.toString()}/availability-exceptions`,
      )
      .set('Authorization', `Bearer ${token}`)
      .send({
        dateLocal: '2026-04-06',
        type: 'HOLIDAY_CLOSED',
        windows: [],
        reason: 'Public Holiday',
      })
      .expect(201);

    const closedSlots = await getAvailableSlots({
      tenantId: tenant._id,
      providerId: provider._id,
      serviceId: service._id,
      fromUtc: new Date('2026-04-06T00:00:00Z'),
      toUtc: new Date('2026-04-07T00:00:00Z'),
      now: new Date('2026-04-05T00:00:00Z'),
    });
    expect(closedSlots.slots).toEqual([]);

    // Delete HOLIDAY_CLOSED -> custom hours return
    await request(app)
      .delete(
        `/api/v1/tenants/${tenant._id.toString()}/providers/${provider._id.toString()}/availability-exceptions/${holidayRes.body.data._id as string}`,
      )
      .set('Authorization', `Bearer ${token}`)
      .expect(204);

    const restoredSlots = await getAvailableSlots({
      tenantId: tenant._id,
      providerId: provider._id,
      serviceId: service._id,
      fromUtc: new Date('2026-04-06T00:00:00Z'),
      toUtc: new Date('2026-04-07T00:00:00Z'),
      now: new Date('2026-04-05T00:00:00Z'),
    });
    expect(restoredSlots.slots.map((s) => s.slotStartUtc)).toEqual([
      '2026-04-06T14:00:00.000Z',
      '2026-04-06T15:30:00.000Z',
    ]);
  });

  it('maps Asia/Kolkata (UTC+05:30) cleanly onto the 15-minute UTC grid', async () => {
    const { tenant, provider, service } = await seedTenantProviderService({
      slug: 'kolkata-test',
      timezone: 'Asia/Kolkata',
      durationMinutes: 30,
    });

    const regRes = await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'admin-ist@example.com', password: PASSWORD, fullName: 'Admin IST' })
      .expect(201);
    const token = regRes.body.data.accessToken as string;
    await TenantMembershipModel.create({
      tenantId: tenant._id,
      userId: new Types.ObjectId(regRes.body.data.user.id as string),
      role: 'TENANT_ADMIN',
      status: 'ACTIVE',
    });

    // 2026-04-06 Monday 09:00 - 10:00 IST = 03:30Z - 04:30Z
    await request(app)
      .put(
        `/api/v1/tenants/${tenant._id.toString()}/providers/${provider._id.toString()}/availability-rules`,
      )
      .set('Authorization', `Bearer ${token}`)
      .send({
        rules: [
          {
            dayOfWeek: 1,
            isWorkingDay: true,
            workingWindows: [{ startTime: '09:00', endTime: '10:00' }],
            breaks: [],
          },
        ],
      })
      .expect(200);

    const res = await getAvailableSlots({
      tenantId: tenant._id,
      providerId: provider._id,
      serviceId: service._id,
      fromUtc: new Date('2026-04-06T00:00:00Z'),
      toUtc: new Date('2026-04-06T12:00:00Z'),
      now: new Date('2026-04-05T00:00:00Z'),
    });

    expect(res.providerTimezone).toBe('Asia/Kolkata');
    expect(res.slots).toEqual([
      {
        slotStartUtc: '2026-04-06T03:30:00.000Z',
        serviceEndUtc: '2026-04-06T04:00:00.000Z',
        localStartDisplay: '2026-04-06T09:00:00+05:30',
        localOffset: '+05:30',
      },
      {
        slotStartUtc: '2026-04-06T03:45:00.000Z',
        serviceEndUtc: '2026-04-06T04:15:00.000Z',
        localStartDisplay: '2026-04-06T09:15:00+05:30',
        localOffset: '+05:30',
      },
      {
        slotStartUtc: '2026-04-06T04:00:00.000Z',
        serviceEndUtc: '2026-04-06T04:30:00.000Z',
        localStartDisplay: '2026-04-06T09:30:00+05:30',
        localOffset: '+05:30',
      },
    ]);
  });

  it('handles DST Spring-Forward (America/New_York 2026-03-08) deterministically', async () => {
    const { tenant, provider, service } = await seedTenantProviderService({
      slug: 'ny-spring',
      timezone: 'America/New_York',
      durationMinutes: 15,
    });

    const regRes = await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'admin-spring@example.com', password: PASSWORD, fullName: 'Admin' })
      .expect(201);
    const token = regRes.body.data.accessToken as string;
    await TenantMembershipModel.create({
      tenantId: tenant._id,
      userId: new Types.ObjectId(regRes.body.data.user.id as string),
      role: 'TENANT_ADMIN',
      status: 'ACTIVE',
    });

    // 2026-03-08 is Sunday (dayOfWeek = 7). 01:00-05:00 spans 02:00->03:00 jump.
    await request(app)
      .put(
        `/api/v1/tenants/${tenant._id.toString()}/providers/${provider._id.toString()}/availability-rules`,
      )
      .set('Authorization', `Bearer ${token}`)
      .send({
        rules: [
          {
            dayOfWeek: 7,
            isWorkingDay: true,
            workingWindows: [{ startTime: '01:00', endTime: '05:00' }],
            breaks: [],
          },
        ],
      })
      .expect(200);

    const spanRes = await getAvailableSlots({
      tenantId: tenant._id,
      providerId: provider._id,
      serviceId: service._id,
      fromUtc: new Date('2026-03-08T05:00:00Z'),
      toUtc: new Date('2026-03-08T10:00:00Z'),
      now: new Date('2026-03-07T00:00:00Z'),
    });

    // 01:00 EST = 06:00Z, 01:45 EST = 06:45Z, then 03:00 EDT = 07:00Z .. 04:45 EDT = 08:45Z
    const utcStarts = spanRes.slots.map((s) => s.slotStartUtc);
    expect(utcStarts[0]).toBe('2026-03-08T06:00:00.000Z');
    expect(utcStarts).toContain('2026-03-08T06:45:00.000Z');
    expect(utcStarts).toContain('2026-03-08T07:00:00.000Z');
    expect(utcStarts[utcStarts.length - 1]).toBe('2026-03-08T08:45:00.000Z');
    expect(utcStarts).toHaveLength(12); // 3h total = 12 x 15-min slots

    // Rule entirely inside skipped gap 02:00 - 02:45 -> 0 slots
    await request(app)
      .put(
        `/api/v1/tenants/${tenant._id.toString()}/providers/${provider._id.toString()}/availability-rules`,
      )
      .set('Authorization', `Bearer ${token}`)
      .send({
        rules: [
          {
            dayOfWeek: 7,
            isWorkingDay: true,
            workingWindows: [{ startTime: '02:00', endTime: '02:45' }],
            breaks: [],
          },
        ],
      })
      .expect(200);

    const gapRes = await getAvailableSlots({
      tenantId: tenant._id,
      providerId: provider._id,
      serviceId: service._id,
      fromUtc: new Date('2026-03-08T05:00:00Z'),
      toUtc: new Date('2026-03-08T12:00:00Z'),
      now: new Date('2026-03-07T00:00:00Z'),
    });
    expect(gapRes.slots).toEqual([]);

    // Rule starting inside skipped gap 02:30 - 04:00 -> clamps start to 03:00 EDT (07:00Z)
    await request(app)
      .put(
        `/api/v1/tenants/${tenant._id.toString()}/providers/${provider._id.toString()}/availability-rules`,
      )
      .set('Authorization', `Bearer ${token}`)
      .send({
        rules: [
          {
            dayOfWeek: 7,
            isWorkingDay: true,
            workingWindows: [{ startTime: '02:30', endTime: '04:00' }],
            breaks: [],
          },
        ],
      })
      .expect(200);

    const clampRes = await getAvailableSlots({
      tenantId: tenant._id,
      providerId: provider._id,
      serviceId: service._id,
      fromUtc: new Date('2026-03-08T05:00:00Z'),
      toUtc: new Date('2026-03-08T12:00:00Z'),
      now: new Date('2026-03-07T00:00:00Z'),
    });
    expect(clampRes.slots[0]?.slotStartUtc).toBe('2026-03-08T07:00:00.000Z');
    expect(clampRes.slots[0]?.localOffset).toBe('-04:00');
    expect(clampRes.slots).toHaveLength(4); // 03:00..03:45 EDT
  });

  it('handles DST Fall-Back (America/New_York 2026-11-01) with distinct UTC slots for repeated local hours', async () => {
    const { tenant, provider, service } = await seedTenantProviderService({
      slug: 'ny-fall',
      timezone: 'America/New_York',
      durationMinutes: 30,
    });

    const regRes = await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'admin-fall@example.com', password: PASSWORD, fullName: 'Admin' })
      .expect(201);
    const token = regRes.body.data.accessToken as string;
    await TenantMembershipModel.create({
      tenantId: tenant._id,
      userId: new Types.ObjectId(regRes.body.data.user.id as string),
      role: 'TENANT_ADMIN',
      status: 'ACTIVE',
    });

    // 2026-11-01 is Sunday (dayOfWeek = 7). 00:00 - 04:00 spans 5 real UTC hours (04:00Z..09:00Z).
    await request(app)
      .put(
        `/api/v1/tenants/${tenant._id.toString()}/providers/${provider._id.toString()}/availability-rules`,
      )
      .set('Authorization', `Bearer ${token}`)
      .send({
        rules: [
          {
            dayOfWeek: 7,
            isWorkingDay: true,
            workingWindows: [{ startTime: '00:00', endTime: '04:00' }],
            breaks: [],
          },
        ],
      })
      .expect(200);

    const fallRes = await getAvailableSlots({
      tenantId: tenant._id,
      providerId: provider._id,
      serviceId: service._id,
      fromUtc: new Date('2026-11-01T04:00:00Z'),
      toUtc: new Date('2026-11-01T10:00:00Z'),
      now: new Date('2026-10-31T00:00:00Z'),
    });

    const firstOccurrence = fallRes.slots.find(
      (s) => s.slotStartUtc === '2026-11-01T05:00:00.000Z',
    );
    const secondOccurrence = fallRes.slots.find(
      (s) => s.slotStartUtc === '2026-11-01T06:00:00.000Z',
    );

    expect(firstOccurrence).toEqual({
      slotStartUtc: '2026-11-01T05:00:00.000Z',
      serviceEndUtc: '2026-11-01T05:30:00.000Z',
      localStartDisplay: '2026-11-01T01:00:00-04:00',
      localOffset: '-04:00',
    });
    expect(secondOccurrence).toEqual({
      slotStartUtc: '2026-11-01T06:00:00.000Z',
      serviceEndUtc: '2026-11-01T06:30:00.000Z',
      localStartDisplay: '2026-11-01T01:00:00-05:00',
      localOffset: '-05:00',
    });
  });

  it('subtracts active SlotClaims via port, ignores expired HELD claims, and revalidates inside transaction', async () => {
    const { tenant, provider, service } = await seedTenantProviderService({
      slug: 'claims-reval',
      timezone: 'UTC',
      durationMinutes: 30,
    });

    const regRes = await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'admin-reval@example.com', password: PASSWORD, fullName: 'Admin' })
      .expect(201);
    const token = regRes.body.data.accessToken as string;
    await TenantMembershipModel.create({
      tenantId: tenant._id,
      userId: new Types.ObjectId(regRes.body.data.user.id as string),
      role: 'TENANT_ADMIN',
      status: 'ACTIVE',
    });

    // Monday 2027-04-05 (future date for HTTP endpoint using real wall clock): 09:00 - 11:00
    await request(app)
      .put(
        `/api/v1/tenants/${tenant._id.toString()}/providers/${provider._id.toString()}/availability-rules`,
      )
      .set('Authorization', `Bearer ${token}`)
      .send({
        rules: [
          {
            dayOfWeek: 1,
            isWorkingDay: true,
            workingWindows: [{ startTime: '09:00', endTime: '11:00' }],
            breaks: [],
          },
        ],
      })
      .expect(200);

    const now = new Date();
    setSlotClaimReaderPort({
      findActiveClaimsInRange: () =>
        Promise.resolve([
          // Active CONFIRMED claim at 09:30Z
          { slotStartUtc: new Date('2027-04-05T09:30:00Z'), status: 'CONFIRMED', expiresAt: null },
          // Expired HELD claim at 10:00Z -> MUST NOT block
          {
            slotStartUtc: new Date('2027-04-05T10:00:00Z'),
            status: 'HELD',
            expiresAt: new Date(now.getTime() - 60_000),
          },
        ]),
    });

    const publicRes = await request(app)
      .get(`/api/v1/t/${tenant.slug}/availability`)
      .query({
        providerId: provider._id.toString(),
        serviceId: service._id.toString(),
        fromUtc: '2027-04-05T09:00:00Z',
        toUtc: '2027-04-05T11:00:00Z',
      })
      .expect(200);

    const returnedStarts = (publicRes.body.data.slots as Array<{ slotStartUtc: string }>).map(
      (s) => s.slotStartUtc,
    );
    expect(returnedStarts).not.toContain('2027-04-05T09:15:00.000Z'); // overlaps 09:30Z
    expect(returnedStarts).not.toContain('2027-04-05T09:30:00.000Z');
    expect(returnedStarts).toContain('2027-04-05T10:00:00.000Z'); // expired hold ignored

    // In-tx revalidation succeeds before HOLIDAY_CLOSED
    const discretized = discretizeOccupiedSlots({
      serviceStartUtc: new Date('2027-04-05T10:00:00Z'),
      durationMinutes: 30,
    });

    await runInTransaction(async (session) => {
      await assertWindowBookableInTx({
        tenantId: tenant._id,
        providerId: provider._id,
        serviceId: service._id,
        serviceStartUtc: new Date('2027-04-05T10:00:00Z'),
        effectiveStartUtc: discretized.effectiveStartUtc,
        effectiveEndUtc: discretized.effectiveEndUtc,
        now,
        session,
      });
    });

    // Admin posts HOLIDAY_CLOSED -> in-tx revalidation rejects with 409 SLOT_NOT_AVAILABLE
    await request(app)
      .post(
        `/api/v1/tenants/${tenant._id.toString()}/providers/${provider._id.toString()}/availability-exceptions`,
      )
      .set('Authorization', `Bearer ${token}`)
      .send({ dateLocal: '2027-04-05', type: 'HOLIDAY_CLOSED', windows: [] })
      .expect(201);

    await expect(
      runInTransaction(async (session) => {
        await assertWindowBookableInTx({
          tenantId: tenant._id,
          providerId: provider._id,
          serviceId: service._id,
          serviceStartUtc: new Date('2027-04-05T10:00:00Z'),
          effectiveStartUtc: discretized.effectiveStartUtc,
          effectiveEndUtc: discretized.effectiveEndUtc,
          now,
          session,
        });
      }),
    ).rejects.toThrow(ConflictError);
  });

  it('rejects non-owning PROVIDER edits with 403 and invalid overlapping breaks with 400', async () => {
    const { tenant, provider } = await seedTenantProviderService({
      slug: 'rbac-avail',
      timezone: 'UTC',
    });

    const otherProviderReg = await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'other-provider@example.com', password: PASSWORD, fullName: 'Other Provider' })
      .expect(201);
    const otherToken = otherProviderReg.body.data.accessToken as string;
    await TenantMembershipModel.create({
      tenantId: tenant._id,
      userId: new Types.ObjectId(otherProviderReg.body.data.user.id as string),
      role: 'PROVIDER',
      status: 'ACTIVE',
    });

    await request(app)
      .put(
        `/api/v1/tenants/${tenant._id.toString()}/providers/${provider._id.toString()}/availability-rules`,
      )
      .set('Authorization', `Bearer ${otherToken}`)
      .send({ rules: [] })
      .expect(403);

    const adminReg = await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'admin-rbac@example.com', password: PASSWORD, fullName: 'Admin' })
      .expect(201);
    const adminToken = adminReg.body.data.accessToken as string;
    await TenantMembershipModel.create({
      tenantId: tenant._id,
      userId: new Types.ObjectId(adminReg.body.data.user.id as string),
      role: 'TENANT_ADMIN',
      status: 'ACTIVE',
    });

    await request(app)
      .put(
        `/api/v1/tenants/${tenant._id.toString()}/providers/${provider._id.toString()}/availability-rules`,
      )
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        rules: [
          {
            dayOfWeek: 1,
            isWorkingDay: true,
            workingWindows: [{ startTime: '09:00', endTime: '17:00' }],
            breaks: [
              { startTime: '12:00', endTime: '13:00' },
              { startTime: '12:30', endTime: '13:30' },
            ],
          },
        ],
      })
      .expect(400);
  });
});
