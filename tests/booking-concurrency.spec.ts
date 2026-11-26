import type { Express } from 'express';
import { DateTime } from 'luxon';
import { Types } from 'mongoose';
import request from 'supertest';
import { createApp } from '../src/app';
import { trusted } from '../src/core/db';
import { AvailabilityRuleModel } from '../src/modules/availability/availability-rule.model';
import { sweepExpiredHolds } from '../src/modules/booking/booking.lifecycle';
import { BookingModel } from '../src/modules/booking/booking.model';
import { SlotClaimModel } from '../src/modules/booking/slot-claim.model';
import { ProviderProfileModel } from '../src/modules/catalog/provider-profile.model';
import { ServiceModel } from '../src/modules/catalog/service.model';
import { signAccessToken } from '../src/modules/identity/identity.tokens';
import { UserModel } from '../src/modules/identity/user.model';
import { TenantMembershipModel } from '../src/modules/tenants/tenant-membership.model';
import { TenantModel } from '../src/modules/tenants/tenant.model';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.helper';

jest.setTimeout(60_000);

interface SeedFixture {
  tenantId: Types.ObjectId;
  providerId: Types.ObjectId;
  service30BufId: Types.ObjectId; // 30m + 15m before + 15m after (4 slots)
  service60AfterId: Types.ObjectId; // 60m + 0m before + 15m after (5 slots)
  service30PlainId: Types.ObjectId; // 30m + 0m before + 0m after (2 slots)
  baseDayUtc: DateTime;
  customers: Array<{ userId: Types.ObjectId; token: string }>;
}

async function seedConcurrencyFixture(customerCount: number): Promise<SeedFixture> {
  const ownerId = new Types.ObjectId();
  const providerUserId = new Types.ObjectId();

  await UserModel.create([
    {
      _id: ownerId,
      email: 'owner@conc-test.local',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
      fullName: 'Owner Admin',
      platformRole: 'STANDARD',
      status: 'ACTIVE',
      emailVerified: true,
    },
    {
      _id: providerUserId,
      email: 'provider@conc-test.local',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
      fullName: 'Dr. Concurrency',
      platformRole: 'STANDARD',
      status: 'ACTIVE',
      emailVerified: true,
    },
  ]);

  const tenant = await TenantModel.create({
    name: 'Concurrency Clinic',
    slug: 'conc-clinic',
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
    ownerUserId: ownerId,
  });

  const [service30Buf, service60After, service30Plain] = await ServiceModel.create([
    {
      tenantId: tenant._id,
      name: 'Consultation 30m + Buffers',
      slug: 'consult-30-buf',
      durationMinutes: 30,
      beforeBufferMinutes: 15,
      afterBufferMinutes: 15,
      priceMinor: 5000,
      currency: 'USD',
      isActive: true,
      displayOrder: 1,
    },
    {
      tenantId: tenant._id,
      name: 'Deep Session 60m + After',
      slug: 'deep-60-after',
      durationMinutes: 60,
      beforeBufferMinutes: 0,
      afterBufferMinutes: 15,
      priceMinor: 9000,
      currency: 'USD',
      isActive: true,
      displayOrder: 2,
    },
    {
      tenantId: tenant._id,
      name: 'Quick Check 30m',
      slug: 'quick-30',
      durationMinutes: 30,
      beforeBufferMinutes: 0,
      afterBufferMinutes: 0,
      priceMinor: 3000,
      currency: 'USD',
      isActive: true,
      displayOrder: 3,
    },
  ]);

  const provider = await ProviderProfileModel.create({
    tenantId: tenant._id,
    userId: providerUserId,
    displayName: 'Dr. Concurrency',
    slug: 'dr-concurrency',
    timezone: 'UTC',
    serviceIds: [service30Buf!._id, service60After!._id, service30Plain!._id],
    isActive: true,
  });

  await TenantMembershipModel.create([
    {
      tenantId: tenant._id,
      userId: ownerId,
      role: 'TENANT_ADMIN',
      status: 'ACTIVE',
      joinedAt: new Date(),
    },
    {
      tenantId: tenant._id,
      userId: providerUserId,
      role: 'PROVIDER',
      status: 'ACTIVE',
      joinedAt: new Date(),
    },
  ]);

  const baseDayUtc = DateTime.utc().plus({ days: 7 }).startOf('day');
  await AvailabilityRuleModel.create({
    tenantId: tenant._id,
    providerId: provider._id,
    serviceId: null,
    dayOfWeek: baseDayUtc.weekday,
    isWorkingDay: true,
    workingWindows: [{ startTime: '08:00', endTime: '18:00' }],
    breaks: [],
    isActive: true,
  });

  const userDocs = [];
  const membershipDocs = [];
  const customers: Array<{ userId: Types.ObjectId; token: string }> = [];

  for (let i = 0; i < customerCount; i += 1) {
    const userId = new Types.ObjectId();
    userDocs.push({
      _id: userId,
      email: `cust-${i}@conc-test.local`,
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
      fullName: `Customer ${i}`,
      platformRole: 'STANDARD' as const,
      status: 'ACTIVE' as const,
      emailVerified: true,
    });
    membershipDocs.push({
      tenantId: tenant._id,
      userId,
      role: 'CUSTOMER' as const,
      status: 'ACTIVE' as const,
      joinedAt: new Date(),
    });
    const signed = signAccessToken({
      userId: userId.toString(),
      platformRole: 'STANDARD',
    });
    customers.push({ userId, token: signed.token });
  }

  await UserModel.insertMany(userDocs);
  await TenantMembershipModel.insertMany(membershipDocs);

  return {
    tenantId: tenant._id,
    providerId: provider._id,
    service30BufId: service30Buf!._id,
    service60AfterId: service60After!._id,
    service30PlainId: service30Plain!._id,
    baseDayUtc,
    customers,
  };
}

describe('Suite 4 — Booking Concurrency, SlotClaim Locks, Stale Reclamation & Idempotency', () => {
  let app: Express;

  beforeAll(async () => {
    await startTestDb();
    app = createApp();
  });

  beforeEach(async () => {
    await clearTestDb();
  });

  afterAll(async () => {
    await stopTestDb();
  });

  it('4A: 120 simultaneous identical slot requests -> exactly 1 success (201), 119 x 409 SLOT_ALREADY_CLAIMED, 0 x 500', async () => {
    const fixture = await seedConcurrencyFixture(120);
    const serviceStartUtc = fixture.baseDayUtc.set({ hour: 10, minute: 0 }).toISO()!;

    const responses = await Promise.all(
      fixture.customers.map((cust, idx) =>
        request(app)
          .post(`/api/v1/tenants/${fixture.tenantId.toString()}/bookings`)
          .set('Authorization', `Bearer ${cust.token}`)
          .set('Idempotency-Key', `race-4a-${idx}-key-0001`)
          .send({
            providerId: fixture.providerId.toString(),
            serviceId: fixture.service30BufId.toString(),
            serviceStartUtc,
          }),
      ),
    );

    const successes = responses.filter((r) => r.status === 201);
    const conflicts = responses.filter(
      (r) => r.status === 409 && r.body?.error?.code === 'SLOT_ALREADY_CLAIMED',
    );
    const serverErrors = responses.filter((r) => r.status >= 500);

    expect(serverErrors).toHaveLength(0);
    expect(successes).toHaveLength(1);
    expect(conflicts).toHaveLength(119);
    expect(successes[0]!.body.data.booking.status).toBe('PENDING_PAYMENT');

    // 30m + 15m beforeBuffer + 15m afterBuffer = 4 x 15-min SlotClaims
    const activeClaims = await SlotClaimModel.countDocuments({
      tenantId: fixture.tenantId,
      providerId: fixture.providerId,
      isActive: true,
    });
    expect(activeClaims).toBe(4);
  });

  it('4B: 100 concurrent partially overlapping variable-duration & buffer requests -> all surviving bookings have disjoint [effectiveStartUtc, effectiveEndUtc) intervals', async () => {
    const fixture = await seedConcurrencyFixture(100);
    const candidateStarts = [
      fixture.baseDayUtc.set({ hour: 9, minute: 30 }).toISO()!,
      fixture.baseDayUtc.set({ hour: 9, minute: 45 }).toISO()!,
      fixture.baseDayUtc.set({ hour: 10, minute: 0 }).toISO()!,
      fixture.baseDayUtc.set({ hour: 10, minute: 15 }).toISO()!,
      fixture.baseDayUtc.set({ hour: 10, minute: 30 }).toISO()!,
      fixture.baseDayUtc.set({ hour: 10, minute: 45 }).toISO()!,
      fixture.baseDayUtc.set({ hour: 11, minute: 0 }).toISO()!,
      fixture.baseDayUtc.set({ hour: 11, minute: 15 }).toISO()!,
    ];
    const candidateServices = [
      fixture.service30BufId.toString(),
      fixture.service60AfterId.toString(),
      fixture.service30PlainId.toString(),
    ];

    const responses = await Promise.all(
      fixture.customers.map((cust, idx) =>
        request(app)
          .post(`/api/v1/tenants/${fixture.tenantId.toString()}/bookings`)
          .set('Authorization', `Bearer ${cust.token}`)
          .set('Idempotency-Key', `race-4b-${idx}-key-0001`)
          .send({
            providerId: fixture.providerId.toString(),
            serviceId: candidateServices[idx % candidateServices.length],
            serviceStartUtc: candidateStarts[idx % candidateStarts.length],
          }),
      ),
    );

    const serverErrors = responses.filter((r) => r.status >= 500);
    expect(serverErrors).toHaveLength(0);

    const created = responses.filter((r) => r.status === 201);
    expect(created.length).toBeGreaterThanOrEqual(1);

    const bookings = await BookingModel.find({ tenantId: fixture.tenantId })
      .sort({ effectiveStartUtc: 1 })
      .lean();
    expect(bookings).toHaveLength(created.length);

    // Verify all surviving bookings have strictly disjoint [effectiveStartUtc, effectiveEndUtc) intervals
    for (let i = 1; i < bookings.length; i += 1) {
      const prev = bookings[i - 1]!;
      const curr = bookings[i]!;
      expect(prev.effectiveEndUtc.getTime()).toBeLessThanOrEqual(curr.effectiveStartUtc.getTime());
    }

    // Verify zero duplicate active SlotClaims
    const activeClaims = await SlotClaimModel.find({
      tenantId: fixture.tenantId,
      providerId: fixture.providerId,
      isActive: true,
    }).lean();
    const uniqueSlotTimes = new Set(activeClaims.map((c) => c.slotStartUtc.getTime()));
    expect(uniqueSlotTimes.size).toBe(activeClaims.length);
  });

  it('4C: hold expiry + re-booking via sweep AND inline stale hold reclamation without prior sweep', async () => {
    const fixture = await seedConcurrencyFixture(3);
    const slotUtc = fixture.baseDayUtc.set({ hour: 14, minute: 0 }).toISO()!;

    // Part 1: Customer 0 holds -> expires -> sweep runs -> Customer 1 re-books cleanly
    const hold1Res = await request(app)
      .post(`/api/v1/tenants/${fixture.tenantId.toString()}/bookings`)
      .set('Authorization', `Bearer ${fixture.customers[0]!.token}`)
      .set('Idempotency-Key', 'hold-4c-part1-cust0')
      .send({
        providerId: fixture.providerId.toString(),
        serviceId: fixture.service30BufId.toString(),
        serviceStartUtc: slotUtc,
      })
      .expect(201);

    const booking1Id = hold1Res.body.data.booking._id as string;
    const pastExpiry = new Date(Date.now() - 60_000);

    await BookingModel.updateOne(
      { _id: new Types.ObjectId(booking1Id) },
      trusted({ $set: { 'hold.expiresAt': pastExpiry } }),
    );
    await SlotClaimModel.updateMany(
      { bookingId: new Types.ObjectId(booking1Id) },
      trusted({ $set: { expiresAt: pastExpiry } }),
    );

    const sweepResult = await sweepExpiredHolds(new Date());
    expect(sweepResult.expiredCount).toBe(1);

    const expiredBooking1 = await BookingModel.findById(booking1Id).lean();
    expect(expiredBooking1?.status).toBe('EXPIRED');

    const releasedClaims1 = await SlotClaimModel.find({
      bookingId: new Types.ObjectId(booking1Id),
    }).lean();
    expect(releasedClaims1).toHaveLength(4);
    expect(releasedClaims1.every((c) => c.status === 'RELEASED' && c.isActive === false)).toBe(
      true,
    );

    const hold2Res = await request(app)
      .post(`/api/v1/tenants/${fixture.tenantId.toString()}/bookings`)
      .set('Authorization', `Bearer ${fixture.customers[1]!.token}`)
      .set('Idempotency-Key', 'hold-4c-part1-cust1')
      .send({
        providerId: fixture.providerId.toString(),
        serviceId: fixture.service30BufId.toString(),
        serviceStartUtc: slotUtc,
      })
      .expect(201);

    const booking2Id = hold2Res.body.data.booking._id as string;

    // Part 2: Cold-start race where booking2's hold is expired in DB BEFORE sweep runs -> Customer 2 triggers inline reclamation
    await BookingModel.updateOne(
      { _id: new Types.ObjectId(booking2Id) },
      trusted({ $set: { 'hold.expiresAt': pastExpiry } }),
    );
    await SlotClaimModel.updateMany(
      { bookingId: new Types.ObjectId(booking2Id) },
      trusted({ $set: { expiresAt: pastExpiry } }),
    );

    const hold3Res = await request(app)
      .post(`/api/v1/tenants/${fixture.tenantId.toString()}/bookings`)
      .set('Authorization', `Bearer ${fixture.customers[2]!.token}`)
      .set('Idempotency-Key', 'hold-4c-part2-cust2')
      .send({
        providerId: fixture.providerId.toString(),
        serviceId: fixture.service30BufId.toString(),
        serviceStartUtc: slotUtc,
      })
      .expect(201);

    expect(hold3Res.body.data.booking.status).toBe('PENDING_PAYMENT');

    const reclaimedBooking2 = await BookingModel.findById(booking2Id).lean();
    expect(reclaimedBooking2?.status).toBe('EXPIRED');

    // Historical RELEASED claims (4 from booking1 + 4 from booking2) remain intact alongside 4 active HELD claims from booking3
    const totalClaims = await SlotClaimModel.countDocuments({ tenantId: fixture.tenantId });
    const activeClaims = await SlotClaimModel.countDocuments({
      tenantId: fixture.tenantId,
      isActive: true,
    });
    expect(totalClaims).toBe(12);
    expect(activeClaims).toBe(4);
  });

  it('4D: idempotency replay (20 concurrent same key -> 1 booking) and payload conflict detection (409 IDEMPOTENCY_KEY_CONFLICT)', async () => {
    const fixture = await seedConcurrencyFixture(1);
    const customer = fixture.customers[0]!;
    const slotA = fixture.baseDayUtc.set({ hour: 15, minute: 0 }).toISO()!;
    const slotB = fixture.baseDayUtc.set({ hour: 16, minute: 0 }).toISO()!;
    const sharedKey = 'idemp-4d-shared-key-0001';

    const responses = await Promise.all(
      Array.from({ length: 20 }, () =>
        request(app)
          .post(`/api/v1/tenants/${fixture.tenantId.toString()}/bookings`)
          .set('Authorization', `Bearer ${customer.token}`)
          .set('Idempotency-Key', sharedKey)
          .send({
            providerId: fixture.providerId.toString(),
            serviceId: fixture.service30PlainId.toString(),
            serviceStartUtc: slotA,
          }),
      ),
    );

    const serverErrors = responses.filter((r) => r.status >= 500);
    expect(serverErrors).toHaveLength(0);

    const validStatuses = responses.every((r) => r.status === 200 || r.status === 201);
    expect(validStatuses).toBe(true);

    const returnedIds = new Set(responses.map((r) => String(r.body.data.booking._id)));
    expect(returnedIds.size).toBe(1);

    const bookingCount = await BookingModel.countDocuments({ tenantId: fixture.tenantId });
    expect(bookingCount).toBe(1);

    // Reusing same Idempotency-Key with a different slotStartUtc must return 409 IDEMPOTENCY_KEY_CONFLICT
    const conflictRes = await request(app)
      .post(`/api/v1/tenants/${fixture.tenantId.toString()}/bookings`)
      .set('Authorization', `Bearer ${customer.token}`)
      .set('Idempotency-Key', sharedKey)
      .send({
        providerId: fixture.providerId.toString(),
        serviceId: fixture.service30PlainId.toString(),
        serviceStartUtc: slotB,
      })
      .expect(409);

    expect(conflictRes.body.error.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });
});
