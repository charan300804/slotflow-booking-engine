import type { Express } from 'express';
import { DateTime } from 'luxon';
import { Types } from 'mongoose';
import request from 'supertest';
import { createApp } from '../src/app';
import { trusted } from '../src/core/db';
import { postCommitBus } from '../src/core/post-commit-bus';
import { AuditLogModel } from '../src/modules/audit/audit-log.model';
import { AvailabilityRuleModel } from '../src/modules/availability/availability-rule.model';
import { confirmBookingInTx } from '../src/modules/booking/booking.lifecycle';
import { BookingModel } from '../src/modules/booking/booking.model';
import { SlotClaimModel } from '../src/modules/booking/slot-claim.model';
import { ProviderProfileModel } from '../src/modules/catalog/provider-profile.model';
import { ServiceModel } from '../src/modules/catalog/service.model';
import { signAccessToken } from '../src/modules/identity/identity.tokens';
import { UserModel } from '../src/modules/identity/user.model';
import { EmailOutboxModel } from '../src/modules/notifications/email-outbox.model';
import { TenantMembershipModel } from '../src/modules/tenants/tenant-membership.model';
import { TenantModel } from '../src/modules/tenants/tenant.model';
import { runInTransaction } from '../src/core/db';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.helper';

jest.setTimeout(60_000);

interface TenantActor {
  userId: Types.ObjectId;
  token: string;
}

interface SearchRescheduleFixture {
  tenantAId: Types.ObjectId;
  tenantBId: Types.ObjectId;
  providerA1Id: Types.ObjectId;
  providerA2Id: Types.ObjectId;
  providerB1Id: Types.ObjectId;
  serviceAId: Types.ObjectId;
  serviceBId: Types.ObjectId;
  adminA: TenantActor;
  adminB: TenantActor;
  providerA1User: TenantActor;
  providerA2User: TenantActor;
  customerA1: TenantActor;
  customerA2: TenantActor;
  customerB1: TenantActor;
  baseDayUtc: DateTime;
}

async function seedFixture(): Promise<SearchRescheduleFixture> {
  const adminAId = new Types.ObjectId();
  const adminBId = new Types.ObjectId();
  const providerA1UserId = new Types.ObjectId();
  const providerA2UserId = new Types.ObjectId();
  const providerB1UserId = new Types.ObjectId();
  const customerA1Id = new Types.ObjectId();
  const customerA2Id = new Types.ObjectId();
  const customerB1Id = new Types.ObjectId();

  await UserModel.create([
    {
      _id: adminAId,
      email: 'admin-a@resched.local',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
      fullName: 'Admin Alpha',
      platformRole: 'STANDARD',
      status: 'ACTIVE',
      emailVerified: true,
    },
    {
      _id: adminBId,
      email: 'admin-b@resched.local',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
      fullName: 'Admin Beta',
      platformRole: 'STANDARD',
      status: 'ACTIVE',
      emailVerified: true,
    },
    {
      _id: providerA1UserId,
      email: 'prov-a1@resched.local',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
      fullName: 'Dr. Elena Vance',
      platformRole: 'STANDARD',
      status: 'ACTIVE',
      emailVerified: true,
    },
    {
      _id: providerA2UserId,
      email: 'prov-a2@resched.local',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
      fullName: 'Dr. Marcus Reed',
      platformRole: 'STANDARD',
      status: 'ACTIVE',
      emailVerified: true,
    },
    {
      _id: providerB1UserId,
      email: 'prov-b1@resched.local',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
      fullName: 'Dr. Beta Isolation',
      platformRole: 'STANDARD',
      status: 'ACTIVE',
      emailVerified: true,
    },
    {
      _id: customerA1Id,
      email: 'alice.regex+tag@resched.local',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
      fullName: 'Alice (VIP) [Gold]',
      platformRole: 'STANDARD',
      status: 'ACTIVE',
      emailVerified: true,
    },
    {
      _id: customerA2Id,
      email: 'bob.smith@resched.local',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
      fullName: 'Bob Smith',
      platformRole: 'STANDARD',
      status: 'ACTIVE',
      emailVerified: true,
    },
    {
      _id: customerB1Id,
      email: 'charlie@tenantb.local',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy',
      fullName: 'Alice TenantB',
      platformRole: 'STANDARD',
      status: 'ACTIVE',
      emailVerified: true,
    },
  ]);

  const [tenantA, tenantB] = await TenantModel.create([
    {
      name: 'Alpha Wellness',
      slug: 'alpha-wellness',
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
      ownerUserId: adminAId,
    },
    {
      name: 'Beta Studio',
      slug: 'beta-studio',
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
      ownerUserId: adminBId,
    },
  ]);

  const [serviceA, serviceB] = await ServiceModel.create([
    {
      tenantId: tenantA!._id,
      name: 'Deep Tissue Therapy',
      slug: 'deep-tissue',
      durationMinutes: 30,
      beforeBufferMinutes: 15,
      afterBufferMinutes: 15,
      priceMinor: 7500,
      currency: 'USD',
      isActive: true,
      displayOrder: 1,
    },
    {
      tenantId: tenantB!._id,
      name: 'Deep Tissue Therapy',
      slug: 'deep-tissue-b',
      durationMinutes: 30,
      beforeBufferMinutes: 0,
      afterBufferMinutes: 0,
      priceMinor: 6000,
      currency: 'USD',
      isActive: true,
      displayOrder: 1,
    },
  ]);

  const [providerA1, providerA2, providerB1] = await ProviderProfileModel.create([
    {
      tenantId: tenantA!._id,
      userId: providerA1UserId,
      displayName: 'Dr. Elena Vance',
      slug: 'dr-elena-vance',
      timezone: 'UTC',
      serviceIds: [serviceA!._id],
      isActive: true,
    },
    {
      tenantId: tenantA!._id,
      userId: providerA2UserId,
      displayName: 'Dr. Marcus Reed',
      slug: 'dr-marcus-reed',
      timezone: 'UTC',
      serviceIds: [serviceA!._id],
      isActive: true,
    },
    {
      tenantId: tenantB!._id,
      userId: providerB1UserId,
      displayName: 'Dr. Beta Isolation',
      slug: 'dr-beta-isolation',
      timezone: 'UTC',
      serviceIds: [serviceB!._id],
      isActive: true,
    },
  ]);

  await TenantMembershipModel.create([
    { tenantId: tenantA!._id, userId: adminAId, role: 'TENANT_ADMIN', status: 'ACTIVE' },
    { tenantId: tenantA!._id, userId: providerA1UserId, role: 'PROVIDER', status: 'ACTIVE' },
    { tenantId: tenantA!._id, userId: providerA2UserId, role: 'PROVIDER', status: 'ACTIVE' },
    { tenantId: tenantA!._id, userId: customerA1Id, role: 'CUSTOMER', status: 'ACTIVE' },
    { tenantId: tenantA!._id, userId: customerA2Id, role: 'CUSTOMER', status: 'ACTIVE' },
    { tenantId: tenantB!._id, userId: adminBId, role: 'TENANT_ADMIN', status: 'ACTIVE' },
    { tenantId: tenantB!._id, userId: providerB1UserId, role: 'PROVIDER', status: 'ACTIVE' },
    { tenantId: tenantB!._id, userId: customerB1Id, role: 'CUSTOMER', status: 'ACTIVE' },
  ]);

  const baseDayUtc = DateTime.utc().plus({ days: 7 }).startOf('day');
  const nextDayUtc = baseDayUtc.plus({ days: 1 });

  await AvailabilityRuleModel.create([
    {
      tenantId: tenantA!._id,
      providerId: providerA1!._id,
      serviceId: null,
      dayOfWeek: baseDayUtc.weekday,
      isWorkingDay: true,
      workingWindows: [{ startTime: '08:00', endTime: '18:00' }],
      breaks: [],
      isActive: true,
    },
    {
      tenantId: tenantA!._id,
      providerId: providerA1!._id,
      serviceId: null,
      dayOfWeek: nextDayUtc.weekday,
      isWorkingDay: true,
      workingWindows: [{ startTime: '08:00', endTime: '18:00' }],
      breaks: [],
      isActive: true,
    },
    {
      tenantId: tenantA!._id,
      providerId: providerA2!._id,
      serviceId: null,
      dayOfWeek: baseDayUtc.weekday,
      isWorkingDay: true,
      workingWindows: [{ startTime: '08:00', endTime: '18:00' }],
      breaks: [],
      isActive: true,
    },
    {
      tenantId: tenantB!._id,
      providerId: providerB1!._id,
      serviceId: null,
      dayOfWeek: baseDayUtc.weekday,
      isWorkingDay: true,
      workingWindows: [{ startTime: '08:00', endTime: '18:00' }],
      breaks: [],
      isActive: true,
    },
  ]);

  const makeActor = (userId: Types.ObjectId): TenantActor => ({
    userId,
    token: signAccessToken({ userId: userId.toString(), platformRole: 'STANDARD' }).token,
  });

  return {
    tenantAId: tenantA!._id,
    tenantBId: tenantB!._id,
    providerA1Id: providerA1!._id,
    providerA2Id: providerA2!._id,
    providerB1Id: providerB1!._id,
    serviceAId: serviceA!._id,
    serviceBId: serviceB!._id,
    adminA: makeActor(adminAId),
    adminB: makeActor(adminBId),
    providerA1User: makeActor(providerA1UserId),
    providerA2User: makeActor(providerA2UserId),
    customerA1: makeActor(customerA1Id),
    customerA2: makeActor(customerA2Id),
    customerB1: makeActor(customerB1Id),
    baseDayUtc,
  };
}

async function createHoldViaApi(
  app: Express,
  tenantId: Types.ObjectId,
  token: string,
  providerId: Types.ObjectId,
  serviceId: Types.ObjectId,
  serviceStartUtc: string,
  idemKey: string,
) {
  const res = await request(app)
    .post(`/api/v1/tenants/${tenantId.toString()}/bookings`)
    .set('Authorization', `Bearer ${token}`)
    .set('Idempotency-Key', idemKey)
    .send({
      providerId: providerId.toString(),
      serviceId: serviceId.toString(),
      serviceStartUtc,
    })
    .expect(201);

  return res.body.data.booking as {
    _id: string;
    bookingCode: string;
    status: string;
    serviceStartUtc: string;
    occupiedSlotsUtc: string[];
  };
}

describe('Booking Search (q) & Atomic Reschedule', () => {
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

  describe('GET /api/v1/tenants/:tenantId/bookings?q=...', () => {
    it('matches bookingCode, customer name/email, service, and provider case-insensitively with regex escaping & tenant/role isolation', async () => {
      const fx = await seedFixture();

      const bookingA1 = await createHoldViaApi(
        app,
        fx.tenantAId,
        fx.customerA1.token,
        fx.providerA1Id,
        fx.serviceAId,
        fx.baseDayUtc.set({ hour: 10, minute: 0 }).toISO()!,
        'search-a1-key-0001',
      );
      const bookingA2 = await createHoldViaApi(
        app,
        fx.tenantAId,
        fx.customerA2.token,
        fx.providerA2Id,
        fx.serviceAId,
        fx.baseDayUtc.set({ hour: 12, minute: 0 }).toISO()!,
        'search-a2-key-0002',
      );
      const bookingB1 = await createHoldViaApi(
        app,
        fx.tenantBId,
        fx.customerB1.token,
        fx.providerB1Id,
        fx.serviceBId,
        fx.baseDayUtc.set({ hour: 10, minute: 0 }).toISO()!,
        'search-b1-key-0003',
      );

      // 1. Search by bookingCode (lowercase substring) as TENANT_ADMIN
      const byCode = await request(app)
        .get(`/api/v1/tenants/${fx.tenantAId.toString()}/bookings`)
        .set('Authorization', `Bearer ${fx.adminA.token}`)
        .query({ q: bookingA1.bookingCode.toLowerCase() })
        .expect(200);
      expect(byCode.body.data).toHaveLength(1);
      expect(byCode.body.data[0]._id).toBe(bookingA1._id);

      // 2. Search by customer name containing regex metacharacters "(VIP) [Gold]" -> no error, matches only Alice
      const byRegexChars = await request(app)
        .get(`/api/v1/tenants/${fx.tenantAId.toString()}/bookings`)
        .set('Authorization', `Bearer ${fx.adminA.token}`)
        .query({ q: '(VIP) [Gold]' })
        .expect(200);
      expect(byRegexChars.body.data).toHaveLength(1);
      expect(byRegexChars.body.data[0]._id).toBe(bookingA1._id);

      // 3. Search by "Alice" in Tenant A never leaks Tenant B's "Alice TenantB"
      const byAlice = await request(app)
        .get(`/api/v1/tenants/${fx.tenantAId.toString()}/bookings`)
        .set('Authorization', `Bearer ${fx.adminA.token}`)
        .query({ q: 'alice' })
        .expect(200);
      const aliceItems = byAlice.body.data as Array<{ _id: string }>;
      expect(aliceItems).toHaveLength(1);
      expect(aliceItems[0]!._id).toBe(bookingA1._id);
      expect(aliceItems.some((b) => b._id === bookingB1._id)).toBe(false);

      // 4. Search by provider displayName ("marcus") and email ("bob.smith+..." / "bob.smith")
      const byProvider = await request(app)
        .get(`/api/v1/tenants/${fx.tenantAId.toString()}/bookings`)
        .set('Authorization', `Bearer ${fx.adminA.token}`)
        .query({ q: 'marcus' })
        .expect(200);
      expect(byProvider.body.data).toHaveLength(1);
      expect(byProvider.body.data[0]._id).toBe(bookingA2._id);

      const byEmail = await request(app)
        .get(`/api/v1/tenants/${fx.tenantAId.toString()}/bookings`)
        .set('Authorization', `Bearer ${fx.adminA.token}`)
        .query({ q: 'alice.regex+tag@' })
        .expect(200);
      expect(byEmail.body.data).toHaveLength(1);
      expect(byEmail.body.data[0]._id).toBe(bookingA1._id);

      // 5. Customer role scoping: customerA1 searching for "Bob" or bookingA2's code gets 0 results
      const custSearchOther = await request(app)
        .get(`/api/v1/tenants/${fx.tenantAId.toString()}/bookings`)
        .set('Authorization', `Bearer ${fx.customerA1.token}`)
        .query({ q: 'Bob' })
        .expect(200);
      expect(custSearchOther.body.data).toHaveLength(0);

      // 6. Provider role scoping: providerA1 searching for "Deep Tissue" sees only providerA1's booking
      const provSearch = await request(app)
        .get(`/api/v1/tenants/${fx.tenantAId.toString()}/bookings`)
        .set('Authorization', `Bearer ${fx.providerA1User.token}`)
        .query({ q: 'Deep Tissue' })
        .expect(200);
      expect(provSearch.body.data).toHaveLength(1);
      expect(provSearch.body.data[0]._id).toBe(bookingA1._id);
    });
  });

  describe('POST /api/v1/tenants/:tenantId/bookings/:bookingId/reschedule', () => {
    it('atomically swaps SlotClaims for a CONFIRMED booking, frees old slots for rebooking, records audit + email, and emits postCommitBus events', async () => {
      const fx = await seedFixture();
      const oldStart = fx.baseDayUtc.set({ hour: 10, minute: 0 }).toISO()!;
      const newStart = fx.baseDayUtc.set({ hour: 14, minute: 0 }).toISO()!;

      const booking = await createHoldViaApi(
        app,
        fx.tenantAId,
        fx.customerA1.token,
        fx.providerA1Id,
        fx.serviceAId,
        oldStart,
        'resched-happy-0001',
      );

      await runInTransaction(async (session) => {
        await confirmBookingInTx(
          {
            tenantId: fx.tenantAId,
            bookingId: new Types.ObjectId(booking._id),
          },
          session,
        );
      });

      const releasedEvents: Array<{ slotStartUtc: string[]; providerId: string }> = [];
      const heldEvents: Array<{ slotStartUtc: string[]; providerId: string }> = [];
      const unsubReleased = postCommitBus.subscribe('slot:released', (p) => {
        releasedEvents.push({ slotStartUtc: p.slotStartUtc, providerId: p.providerId });
      });
      const unsubHeld = postCommitBus.subscribe('slot:held', (p) => {
        heldEvents.push({ slotStartUtc: p.slotStartUtc, providerId: p.providerId });
      });

      try {
        const res = await request(app)
          .post(`/api/v1/tenants/${fx.tenantAId.toString()}/bookings/${booking._id}/reschedule`)
          .set('Authorization', `Bearer ${fx.customerA1.token}`)
          .send({
            serviceStartUtc: newStart,
            reason: 'Need afternoon slot',
          })
          .expect(200);

        const updated = res.body.data.booking;
        expect(updated.serviceStartUtc).toBe(new Date(newStart).toISOString());
        expect(updated.status).toBe('CONFIRMED');
        // 30m + 15m before + 15m after => [13:45, 14:00, 14:15, 14:30]
        expect(updated.occupiedSlotsUtc).toHaveLength(4);
        expect(updated.occupiedSlotsUtc[0]).toBe(
          fx.baseDayUtc.set({ hour: 13, minute: 45 }).toJSDate().toISOString(),
        );
        expect(updated.occupiedSlotsUtc[3]).toBe(
          fx.baseDayUtc.set({ hour: 14, minute: 30 }).toJSDate().toISOString(),
        );

        // Old SlotClaims released, new SlotClaims active & CONFIRMED
        const allClaims = await SlotClaimModel.find({
          bookingId: new Types.ObjectId(booking._id),
        }).lean();
        const releasedClaims = allClaims.filter((c) => c.status === 'RELEASED' && !c.isActive);
        const activeClaims = allClaims.filter((c) => c.status === 'CONFIRMED' && c.isActive);
        expect(releasedClaims).toHaveLength(4);
        expect(activeClaims).toHaveLength(4);
        expect(activeClaims.map((c) => c.slotStartUtc.toISOString()).sort()).toEqual([
          fx.baseDayUtc.set({ hour: 13, minute: 45 }).toJSDate().toISOString(),
          fx.baseDayUtc.set({ hour: 14, minute: 0 }).toJSDate().toISOString(),
          fx.baseDayUtc.set({ hour: 14, minute: 15 }).toJSDate().toISOString(),
          fx.baseDayUtc.set({ hour: 14, minute: 30 }).toJSDate().toISOString(),
        ]);

        // AuditLog & EmailOutbox recorded
        const audit = await AuditLogModel.findOne({
          tenantId: fx.tenantAId,
          resourceId: booking._id,
          action: 'BOOKING_RESCHEDULED',
        }).lean();
        expect(audit).toBeTruthy();
        expect(audit?.metadata?.previousServiceStartUtc).toBe(new Date(oldStart).toISOString());
        expect(audit?.metadata?.newServiceStartUtc).toBe(new Date(newStart).toISOString());

        const rescheduleEmails = await EmailOutboxModel.find({
          bookingId: new Types.ObjectId(booking._id),
          templateKey: 'BOOKING_CONFIRMED',
        }).lean();
        expect(rescheduleEmails.length).toBeGreaterThanOrEqual(2);

        // PostCommitBus events emitted with old slots released and new slots held
        expect(releasedEvents).toHaveLength(1);
        expect(releasedEvents[0]!.slotStartUtc).toHaveLength(4);
        expect(releasedEvents[0]!.slotStartUtc[0]).toBe(
          fx.baseDayUtc.set({ hour: 9, minute: 45 }).toJSDate().toISOString(),
        );
        expect(heldEvents).toHaveLength(1);
        expect(heldEvents[0]!.slotStartUtc).toHaveLength(4);
        expect(heldEvents[0]!.slotStartUtc[0]).toBe(
          fx.baseDayUtc.set({ hour: 13, minute: 45 }).toJSDate().toISOString(),
        );

        // Old slot (10:00) is now free for customerA2 to book!
        await createHoldViaApi(
          app,
          fx.tenantAId,
          fx.customerA2.token,
          fx.providerA1Id,
          fx.serviceAId,
          oldStart,
          'rebook-freed-slot-0001',
        );
      } finally {
        unsubReleased();
        unsubHeld();
      }
    });

    it('supports rescheduling to partially overlapping own slots and rejects active slot conflicts with 409 SLOT_ALREADY_CLAIMED leaving original booking intact', async () => {
      const fx = await seedFixture();
      const slot1000 = fx.baseDayUtc.set({ hour: 10, minute: 0 }).toISO()!;
      const slot1015 = fx.baseDayUtc.set({ hour: 10, minute: 15 }).toISO()!;
      const slot1400 = fx.baseDayUtc.set({ hour: 14, minute: 0 }).toISO()!;

      const booking1 = await createHoldViaApi(
        app,
        fx.tenantAId,
        fx.customerA1.token,
        fx.providerA1Id,
        fx.serviceAId,
        slot1000,
        'overlap-b1-key-0001',
      );
      const booking2 = await createHoldViaApi(
        app,
        fx.tenantAId,
        fx.customerA2.token,
        fx.providerA1Id,
        fx.serviceAId,
        slot1400,
        'conflict-b2-key-0002',
      );

      // Partial overlap with booking1's own slots (10:00 -> 10:15) succeeds
      const shiftRes = await request(app)
        .post(`/api/v1/tenants/${fx.tenantAId.toString()}/bookings/${booking1._id}/reschedule`)
        .set('Authorization', `Bearer ${fx.customerA1.token}`)
        .send({ serviceStartUtc: slot1015 })
        .expect(200);
      expect(shiftRes.body.data.booking.serviceStartUtc).toBe(new Date(slot1015).toISOString());

      // Conflict with booking2 at 14:00 -> 409 SLOT_ALREADY_CLAIMED, booking1 remains at 10:15 with intact SlotClaims
      const conflictRes = await request(app)
        .post(`/api/v1/tenants/${fx.tenantAId.toString()}/bookings/${booking1._id}/reschedule`)
        .set('Authorization', `Bearer ${fx.customerA1.token}`)
        .send({ serviceStartUtc: slot1400 })
        .expect(409);
      expect(conflictRes.body.error.code).toBe('SLOT_ALREADY_CLAIMED');

      const booking1Db = await BookingModel.findById(booking1._id).lean();
      expect(booking1Db?.serviceStartUtc.toISOString()).toBe(new Date(slot1015).toISOString());

      const booking1ActiveClaims = await SlotClaimModel.find({
        bookingId: new Types.ObjectId(booking1._id),
        isActive: true,
      }).lean();
      expect(booking1ActiveClaims).toHaveLength(4);
      expect(booking1ActiveClaims.map((c) => c.slotStartUtc.toISOString()).sort()).toEqual([
        fx.baseDayUtc.set({ hour: 10, minute: 0 }).toJSDate().toISOString(),
        fx.baseDayUtc.set({ hour: 10, minute: 15 }).toJSDate().toISOString(),
        fx.baseDayUtc.set({ hour: 10, minute: 30 }).toJSDate().toISOString(),
        fx.baseDayUtc.set({ hour: 10, minute: 45 }).toJSDate().toISOString(),
      ]);

      // booking2 also untouched
      const booking2ActiveClaims = await SlotClaimModel.countDocuments({
        bookingId: new Types.ObjectId(booking2._id),
        isActive: true,
      });
      expect(booking2ActiveClaims).toBe(4);
    });

    it('reclaims an expired hold inline when rescheduling onto a stale HELD slot', async () => {
      const fx = await seedFixture();
      const slot1000 = fx.baseDayUtc.set({ hour: 10, minute: 0 }).toISO()!;
      const slot1400 = fx.baseDayUtc.set({ hour: 14, minute: 0 }).toISO()!;

      const staleBooking = await createHoldViaApi(
        app,
        fx.tenantAId,
        fx.customerA2.token,
        fx.providerA1Id,
        fx.serviceAId,
        slot1400,
        'stale-b2-key-0001',
      );
      const myBooking = await createHoldViaApi(
        app,
        fx.tenantAId,
        fx.customerA1.token,
        fx.providerA1Id,
        fx.serviceAId,
        slot1000,
        'active-b1-key-0002',
      );

      // Force staleBooking hold to expire in DB without running sweep
      const past = new Date(Date.now() - 60_000);
      await BookingModel.updateOne(
        { _id: new Types.ObjectId(staleBooking._id) },
        trusted({ $set: { 'hold.expiresAt': past } }),
      );
      await SlotClaimModel.updateMany(
        { bookingId: new Types.ObjectId(staleBooking._id) },
        trusted({ $set: { expiresAt: past } }),
      );

      const res = await request(app)
        .post(`/api/v1/tenants/${fx.tenantAId.toString()}/bookings/${myBooking._id}/reschedule`)
        .set('Authorization', `Bearer ${fx.customerA1.token}`)
        .send({ serviceStartUtc: slot1400 })
        .expect(200);

      expect(res.body.data.booking.serviceStartUtc).toBe(new Date(slot1400).toISOString());

      const reclaimed = await BookingModel.findById(staleBooking._id).lean();
      expect(reclaimed?.status).toBe('EXPIRED');
    });

    it('enforces allowed statuses, role permissions, cancellation window, and tenant isolation', async () => {
      const fx = await seedFixture();
      const slot1000 = fx.baseDayUtc.set({ hour: 10, minute: 0 }).toISO()!;
      const slot1200 = fx.baseDayUtc.set({ hour: 12, minute: 0 }).toISO()!;
      const slot1400 = fx.baseDayUtc.set({ hour: 14, minute: 0 }).toISO()!;

      const booking = await createHoldViaApi(
        app,
        fx.tenantAId,
        fx.customerA1.token,
        fx.providerA1Id,
        fx.serviceAId,
        slot1000,
        'rbac-b1-key-0001',
      );

      // Cross-tenant admin gets 403 TENANT_ACCESS_DENIED on tenantA URL
      await request(app)
        .post(`/api/v1/tenants/${fx.tenantAId.toString()}/bookings/${booking._id}/reschedule`)
        .set('Authorization', `Bearer ${fx.adminB.token}`)
        .send({ serviceStartUtc: slot1200 })
        .expect(403);

      // TenantB admin using TenantB URL with TenantA bookingId gets 404 RESOURCE_NOT_FOUND
      await request(app)
        .post(`/api/v1/tenants/${fx.tenantBId.toString()}/bookings/${booking._id}/reschedule`)
        .set('Authorization', `Bearer ${fx.adminB.token}`)
        .send({ serviceStartUtc: slot1200 })
        .expect(404);

      // Other customer gets 403 FORBIDDEN
      await request(app)
        .post(`/api/v1/tenants/${fx.tenantAId.toString()}/bookings/${booking._id}/reschedule`)
        .set('Authorization', `Bearer ${fx.customerA2.token}`)
        .send({ serviceStartUtc: slot1200 })
        .expect(403);

      // Unassigned provider gets 403 FORBIDDEN
      await request(app)
        .post(`/api/v1/tenants/${fx.tenantAId.toString()}/bookings/${booking._id}/reschedule`)
        .set('Authorization', `Bearer ${fx.providerA2User.token}`)
        .send({ serviceStartUtc: slot1200 })
        .expect(403);

      // Assigned provider succeeds
      await request(app)
        .post(`/api/v1/tenants/${fx.tenantAId.toString()}/bookings/${booking._id}/reschedule`)
        .set('Authorization', `Bearer ${fx.providerA1User.token}`)
        .send({ serviceStartUtc: slot1200 })
        .expect(200);

      // Cancel booking -> reschedule returns 409 INVALID_STATE_TRANSITION
      await request(app)
        .post(`/api/v1/tenants/${fx.tenantAId.toString()}/bookings/${booking._id}/cancel`)
        .set('Authorization', `Bearer ${fx.customerA1.token}`)
        .send({ reason: 'Changed mind' })
        .expect(200);

      const invalidStatusRes = await request(app)
        .post(`/api/v1/tenants/${fx.tenantAId.toString()}/bookings/${booking._id}/reschedule`)
        .set('Authorization', `Bearer ${fx.adminA.token}`)
        .send({ serviceStartUtc: slot1400 })
        .expect(409);
      expect(invalidStatusRes.body.error.code).toBe('INVALID_STATE_TRANSITION');

      // Confirmed booking inside customer cancellationWindowMinutes (120m): customer gets 409 CANCELLATION_WINDOW_CLOSED, admin succeeds
      const nearBooking = await createHoldViaApi(
        app,
        fx.tenantAId,
        fx.customerA1.token,
        fx.providerA1Id,
        fx.serviceAId,
        slot1000,
        'window-b2-key-0002',
      );
      await runInTransaction(async (session) => {
        await confirmBookingInTx(
          { tenantId: fx.tenantAId, bookingId: new Types.ObjectId(nearBooking._id) },
          session,
        );
      });
      await TenantModel.updateOne(
        { _id: fx.tenantAId },
        trusted({ $set: { 'bookingSettings.cancellationWindowMinutes': 30 * 24 * 60 } }),
      );
      const windowRes = await request(app)
        .post(`/api/v1/tenants/${fx.tenantAId.toString()}/bookings/${nearBooking._id}/reschedule`)
        .set('Authorization', `Bearer ${fx.customerA1.token}`)
        .send({ serviceStartUtc: slot1400 })
        .expect(409);
      expect(windowRes.body.error.code).toBe('CANCELLATION_WINDOW_CLOSED');

      await request(app)
        .post(`/api/v1/tenants/${fx.tenantAId.toString()}/bookings/${nearBooking._id}/reschedule`)
        .set('Authorization', `Bearer ${fx.adminA.token}`)
        .send({ serviceStartUtc: slot1400 })
        .expect(200);
    });
  });
});
