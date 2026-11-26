import argon2 from 'argon2';
import { type Types } from 'mongoose';
import { connectDb, disconnectDb } from '../core/db';
import { logger } from '../core/logger';
import {
  AvailabilityRuleModel,
  type TimeWindow,
} from '../modules/availability/availability-rule.model';
import { ProviderProfileModel } from '../modules/catalog/provider-profile.model';
import { ServiceModel } from '../modules/catalog/service.model';
import { type PlatformRole, UserModel } from '../modules/identity/user.model';
import { TenantMembershipModel, type TenantRole } from '../modules/tenants/tenant-membership.model';
import {
  type PaymentGatewayName,
  type TenantCategory,
  TenantModel,
} from '../modules/tenants/tenant.model';

const ARGON2_OPTIONS: argon2.Options & { raw?: false } = {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  hashLength: 32,
};

const DEV_SEED_PASSWORD = process.env.SEED_DEFAULT_PASSWORD ?? 'DevSeed!2026Pass';

interface SeedServiceInput {
  name: string;
  slug: string;
  description: string;
  category: string;
  durationMinutes: number;
  beforeBufferMinutes: number;
  afterBufferMinutes: number;
  priceMinor: number;
  displayOrder: number;
}

interface SeedTenantInput {
  name: string;
  slug: string;
  category: TenantCategory;
  description: string;
  timezone: string;
  currency: string;
  enabledGateways: PaymentGatewayName[];
  defaultGateway: PaymentGatewayName;
  supportEmail: string;
  primaryColor: string;
  admin: {
    email: string;
    fullName: string;
  };
  provider: {
    email: string;
    fullName: string;
    displayName: string;
    slug: string;
    specialty: string;
    bio: string;
    workingDays: number[];
    workingWindows: TimeWindow[];
    breaks: TimeWindow[];
  };
  services: SeedServiceInput[];
}

const TENANT_SEEDS: SeedTenantInput[] = [
  {
    name: 'Apex Dental Clinic',
    slug: 'apex-dental-clinic',
    category: 'CLINIC',
    description: 'Preventive, cosmetic, and restorative dental care.',
    timezone: 'America/New_York',
    currency: 'USD',
    enabledGateways: ['STRIPE', 'RAZORPAY'],
    defaultGateway: 'STRIPE',
    supportEmail: 'support@apexdental.dev',
    primaryColor: '#0F766E',
    admin: {
      email: 'admin@apexdental.dev',
      fullName: 'Elena Vance',
    },
    provider: {
      email: 'dr.maya@apexdental.dev',
      fullName: 'Dr. Maya Lin',
      displayName: 'Dr. Maya Lin',
      slug: 'dr-maya-lin',
      specialty: 'General & Cosmetic Dentistry',
      bio: '12+ years in preventive and restorative dentistry.',
      workingDays: [1, 2, 3, 4, 5],
      workingWindows: [{ startTime: '09:00', endTime: '17:00' }],
      breaks: [{ startTime: '12:00', endTime: '13:00' }],
    },
    services: [
      {
        name: 'Comprehensive Dental Exam',
        slug: 'dental-exam',
        description: 'Full oral examination, digital X-rays, and cleaning.',
        category: 'Preventive',
        durationMinutes: 45,
        beforeBufferMinutes: 0,
        afterBufferMinutes: 15,
        priceMinor: 12_000,
        displayOrder: 1,
      },
      {
        name: 'Teeth Whitening Session',
        slug: 'teeth-whitening',
        description: 'In-clinic enamel-safe whitening treatment.',
        category: 'Cosmetic',
        durationMinutes: 60,
        beforeBufferMinutes: 15,
        afterBufferMinutes: 15,
        priceMinor: 25_000,
        displayOrder: 2,
      },
    ],
  },
  {
    name: 'Pulse Fitness Studio',
    slug: 'pulse-fitness-studio',
    category: 'FITNESS',
    description: 'Strength coaching, mobility assessments, and personal training.',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
    enabledGateways: ['RAZORPAY', 'STRIPE'],
    defaultGateway: 'RAZORPAY',
    supportEmail: 'hello@pulsefitness.dev',
    primaryColor: '#DC2626',
    admin: {
      email: 'admin@pulsefitness.dev',
      fullName: 'Rohan Kapoor',
    },
    provider: {
      email: 'coach.arjun@pulsefitness.dev',
      fullName: 'Arjun Mehta',
      displayName: 'Coach Arjun Mehta',
      slug: 'coach-arjun-mehta',
      specialty: 'Strength & Conditioning',
      bio: 'Certified strength and mobility specialist.',
      workingDays: [1, 2, 3, 4, 5, 6],
      workingWindows: [{ startTime: '07:00', endTime: '19:00' }],
      breaks: [{ startTime: '13:00', endTime: '14:00' }],
    },
    services: [
      {
        name: '1-on-1 Strength Coaching',
        slug: 'strength-coaching',
        description: 'Personalized barbell and functional strength session.',
        category: 'Strength',
        durationMinutes: 60,
        beforeBufferMinutes: 0,
        afterBufferMinutes: 15,
        priceMinor: 150_000,
        displayOrder: 1,
      },
      {
        name: 'HIIT & Mobility Assessment',
        slug: 'hiit-assessment',
        description: 'Movement screen and conditioning baseline session.',
        category: 'Conditioning',
        durationMinutes: 30,
        beforeBufferMinutes: 0,
        afterBufferMinutes: 0,
        priceMinor: 80_000,
        displayOrder: 2,
      },
    ],
  },
];

async function upsertUser(params: {
  email: string;
  fullName: string;
  passwordHash: string;
  platformRole: PlatformRole;
}): Promise<Types.ObjectId> {
  const user = await UserModel.findOneAndUpdate(
    { email: params.email.toLowerCase() },
    {
      $set: {
        fullName: params.fullName,
        passwordHash: params.passwordHash,
        platformRole: params.platformRole,
        status: 'ACTIVE',
        emailVerified: true,
      },
    },
    { upsert: true, new: true, runValidators: true },
  );

  return user._id;
}

async function upsertMembership(params: {
  tenantId: Types.ObjectId;
  userId: Types.ObjectId;
  role: TenantRole;
  invitedByUserId: Types.ObjectId | null;
}): Promise<void> {
  await TenantMembershipModel.findOneAndUpdate(
    { tenantId: params.tenantId, userId: params.userId },
    {
      $set: {
        role: params.role,
        status: 'ACTIVE',
        invitedByUserId: params.invitedByUserId,
      },
      $setOnInsert: {
        joinedAt: new Date(),
      },
    },
    { upsert: true, new: true, runValidators: true },
  );
}

async function seedTenant(
  input: SeedTenantInput,
  passwordHash: string,
  customerUserId: Types.ObjectId,
): Promise<{ tenantId: Types.ObjectId; slug: string; serviceCount: number }> {
  const adminUserId = await upsertUser({
    email: input.admin.email,
    fullName: input.admin.fullName,
    passwordHash,
    platformRole: 'STANDARD',
  });

  const providerUserId = await upsertUser({
    email: input.provider.email,
    fullName: input.provider.fullName,
    passwordHash,
    platformRole: 'STANDARD',
  });

  const tenant = await TenantModel.findOneAndUpdate(
    { slug: input.slug },
    {
      $set: {
        name: input.name,
        category: input.category,
        description: input.description,
        status: 'ACTIVE',
        timezone: input.timezone,
        currency: input.currency,
        bookingSettings: {
          slotStepMinutes: 15,
          defaultHoldMinutes: 10,
          minNoticeMinutes: 60,
          maxAdvanceBookingDays: 60,
          cancellationWindowMinutes: 120,
        },
        paymentConfig: {
          enabledGateways: input.enabledGateways,
          defaultGateway: input.defaultGateway,
        },
        branding: {
          supportEmail: input.supportEmail,
          primaryColor: input.primaryColor,
        },
      },
      $setOnInsert: {
        ownerUserId: adminUserId,
      },
    },
    { upsert: true, new: true, runValidators: true },
  );

  await upsertMembership({
    tenantId: tenant._id,
    userId: adminUserId,
    role: 'TENANT_ADMIN',
    invitedByUserId: null,
  });

  await upsertMembership({
    tenantId: tenant._id,
    userId: providerUserId,
    role: 'PROVIDER',
    invitedByUserId: adminUserId,
  });

  await upsertMembership({
    tenantId: tenant._id,
    userId: customerUserId,
    role: 'CUSTOMER',
    invitedByUserId: null,
  });

  const serviceIds: Types.ObjectId[] = [];
  for (const svc of input.services) {
    const serviceDoc = await ServiceModel.findOneAndUpdate(
      { tenantId: tenant._id, slug: svc.slug },
      {
        $set: {
          name: svc.name,
          description: svc.description,
          category: svc.category,
          durationMinutes: svc.durationMinutes,
          beforeBufferMinutes: svc.beforeBufferMinutes,
          afterBufferMinutes: svc.afterBufferMinutes,
          priceMinor: svc.priceMinor,
          currency: input.currency,
          isActive: true,
          displayOrder: svc.displayOrder,
        },
      },
      { upsert: true, new: true, runValidators: true },
    );
    serviceIds.push(serviceDoc._id);
  }

  const providerProfile = await ProviderProfileModel.findOneAndUpdate(
    { tenantId: tenant._id, userId: providerUserId },
    {
      $set: {
        displayName: input.provider.displayName,
        slug: input.provider.slug,
        specialty: input.provider.specialty,
        bio: input.provider.bio,
        timezone: input.timezone,
        serviceIds,
        isActive: true,
      },
    },
    { upsert: true, new: true, runValidators: true },
  );

  const workingDaySet = new Set(input.provider.workingDays);
  for (let dayOfWeek = 1; dayOfWeek <= 7; dayOfWeek += 1) {
    const isWorkingDay = workingDaySet.has(dayOfWeek);
    await AvailabilityRuleModel.findOneAndUpdate(
      {
        tenantId: tenant._id,
        providerId: providerProfile._id,
        serviceId: null,
        dayOfWeek,
      },
      {
        $set: {
          isWorkingDay,
          workingWindows: isWorkingDay ? input.provider.workingWindows : [],
          breaks: isWorkingDay ? input.provider.breaks : [],
          effectiveFrom: null,
          effectiveTo: null,
          isActive: true,
        },
      },
      { upsert: true, new: true, runValidators: true },
    );
  }

  return {
    tenantId: tenant._id,
    slug: tenant.slug,
    serviceCount: serviceIds.length,
  };
}

export async function runSeed(): Promise<void> {
  await connectDb();

  try {
    const passwordHash = await argon2.hash(DEV_SEED_PASSWORD, ARGON2_OPTIONS);

    const superAdminId = await upsertUser({
      email: 'superadmin@bookengine.dev',
      fullName: 'Platform Super Admin',
      passwordHash,
      platformRole: 'PLATFORM_SUPER_ADMIN',
    });

    const customerUserId = await upsertUser({
      email: 'customer@bookengine.dev',
      fullName: 'Jordan Taylor',
      passwordHash,
      platformRole: 'STANDARD',
    });

    const seededTenants = [];
    for (const tenantInput of TENANT_SEEDS) {
      const result = await seedTenant(tenantInput, passwordHash, customerUserId);
      seededTenants.push(result);
    }

    logger.info(
      {
        superAdminId: superAdminId.toString(),
        customerUserId: customerUserId.toString(),
        tenants: seededTenants.map((t) => ({
          id: t.tenantId.toString(),
          slug: t.slug,
          services: t.serviceCount,
        })),
      },
      'Development seed completed idempotently',
    );
  } finally {
    await disconnectDb();
  }
}

if (require.main === module) {
  runSeed()
    .then(() => {
      process.exit(0);
    })
    .catch((err: unknown) => {
      logger.error({ err }, 'Development seed failed');
      process.exit(1);
    });
}
