import { Schema, model, type HydratedDocument, type Types } from 'mongoose';
import { isValidIanaZone } from '../../core/time';

export const RESERVED_TENANT_SLUGS = [
  'api',
  'admin',
  'auth',
  'webhooks',
  'health',
  'ready',
  'docs',
  'platform',
] as const;

const RESERVED_TENANT_SLUG_SET = new Set<string>(RESERVED_TENANT_SLUGS);

export const TENANT_SLUG_REGEX = /^[a-z0-9-]{3,50}$/;
export const TENANT_CURRENCY_REGEX = /^[A-Z]{3}$/;
export const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;
export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const CONTACT_PHONE_REGEX = /^[0-9+\-()\s]{7,25}$/;

export function isReservedTenantSlug(slug: string): boolean {
  return RESERVED_TENANT_SLUG_SET.has(slug.trim().toLowerCase());
}

export function isValidHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export const TENANT_CATEGORIES = [
  'CLINIC',
  'MENTOR',
  'COACHING',
  'FITNESS',
  'BEAUTY_WELLNESS',
  'OTHER',
] as const;

export type TenantCategory = (typeof TENANT_CATEGORIES)[number];

export const TENANT_STATUSES = ['ACTIVE', 'SUSPENDED'] as const;
export type TenantStatus = (typeof TENANT_STATUSES)[number];

export const PAYMENT_GATEWAYS = ['STRIPE', 'RAZORPAY'] as const;
export type PaymentGatewayName = (typeof PAYMENT_GATEWAYS)[number];

export interface TenantContact {
  email?: string;
  phone?: string;
}

export interface TenantAddress {
  line1?: string;
  city?: string;
  state?: string;
  country?: string;
  postalCode?: string;
}

export interface TenantBookingSettings {
  slotStepMinutes: number;
  defaultHoldMinutes: number;
  minNoticeMinutes: number;
  maxAdvanceBookingDays: number;
  cancellationWindowMinutes: number;
}

export interface TenantPaymentConfig {
  enabledGateways: PaymentGatewayName[];
  defaultGateway: PaymentGatewayName;
}

export interface TenantBranding {
  supportEmail?: string;
  primaryColor?: string;
}

export interface TenantAttrs {
  name: string;
  slug: string;
  category: TenantCategory;
  description?: string;
  logoUrl?: string;
  contact?: TenantContact;
  address?: TenantAddress;
  status: TenantStatus;
  timezone: string;
  currency: string;
  bookingSettings: TenantBookingSettings;
  paymentConfig: TenantPaymentConfig;
  branding?: TenantBranding;
  ownerUserId: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

export type TenantDocument = HydratedDocument<TenantAttrs>;

const tenantContactSchema = new Schema<TenantContact>(
  {
    email: {
      type: String,
      lowercase: true,
      trim: true,
      maxlength: 320,
      match: EMAIL_REGEX,
    },
    phone: {
      type: String,
      trim: true,
      maxlength: 25,
      match: CONTACT_PHONE_REGEX,
    },
  },
  { _id: false },
);

const tenantAddressSchema = new Schema<TenantAddress>(
  {
    line1: { type: String, trim: true, maxlength: 200 },
    city: { type: String, trim: true, maxlength: 100 },
    state: { type: String, trim: true, maxlength: 100 },
    country: { type: String, trim: true, maxlength: 100 },
    postalCode: { type: String, trim: true, maxlength: 30 },
  },
  { _id: false },
);

const tenantBookingSettingsSchema = new Schema<TenantBookingSettings>(
  {
    slotStepMinutes: {
      type: Number,
      required: true,
      default: 15,
      min: 15,
      max: 15,
      validate: {
        validator: (v: number) => v === 15,
        message: 'slotStepMinutes must equal 15',
      },
    },
    defaultHoldMinutes: {
      type: Number,
      required: true,
      default: 10,
      min: 5,
      max: 30,
      validate: {
        validator: Number.isInteger,
        message: 'defaultHoldMinutes must be an integer',
      },
    },
    minNoticeMinutes: {
      type: Number,
      required: true,
      default: 60,
      min: 0,
      max: 43_200,
      validate: {
        validator: Number.isInteger,
        message: 'minNoticeMinutes must be an integer',
      },
    },
    maxAdvanceBookingDays: {
      type: Number,
      required: true,
      default: 60,
      min: 1,
      max: 365,
      validate: {
        validator: Number.isInteger,
        message: 'maxAdvanceBookingDays must be an integer',
      },
    },
    cancellationWindowMinutes: {
      type: Number,
      required: true,
      default: 120,
      min: 0,
      max: 43_200,
      validate: {
        validator: Number.isInteger,
        message: 'cancellationWindowMinutes must be an integer',
      },
    },
  },
  { _id: false },
);

const tenantPaymentConfigSchema = new Schema<TenantPaymentConfig>(
  {
    enabledGateways: {
      type: [String],
      enum: PAYMENT_GATEWAYS,
      required: true,
      default: ['STRIPE', 'RAZORPAY'],
      validate: {
        validator: (arr: string[]) =>
          Array.isArray(arr) && arr.length >= 1 && new Set(arr).size === arr.length,
        message: 'enabledGateways must include 1 or 2 unique gateways',
      },
    },
    defaultGateway: {
      type: String,
      enum: PAYMENT_GATEWAYS,
      required: true,
      default: 'STRIPE',
    },
  },
  { _id: false },
);

const tenantBrandingSchema = new Schema<TenantBranding>(
  {
    supportEmail: {
      type: String,
      lowercase: true,
      trim: true,
      maxlength: 320,
      match: EMAIL_REGEX,
    },
    primaryColor: {
      type: String,
      trim: true,
      match: HEX_COLOR_REGEX,
    },
  },
  { _id: false },
);

const tenantSchema = new Schema<TenantAttrs>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 120,
    },
    slug: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      match: TENANT_SLUG_REGEX,
      validate: {
        validator: (value: string) => !isReservedTenantSlug(value),
        message: 'Slug uses a reserved platform route keyword',
      },
    },
    category: {
      type: String,
      enum: TENANT_CATEGORIES,
      required: true,
      default: 'OTHER',
    },
    description: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    logoUrl: {
      type: String,
      trim: true,
      maxlength: 500,
      validate: {
        validator: (value: string) => isValidHttpsUrl(value),
        message: 'logoUrl must be a valid https URL',
      },
    },
    contact: {
      type: tenantContactSchema,
    },
    address: {
      type: tenantAddressSchema,
    },
    status: {
      type: String,
      enum: TENANT_STATUSES,
      required: true,
      default: 'ACTIVE',
    },
    timezone: {
      type: String,
      required: true,
      trim: true,
      default: 'UTC',
      validate: {
        validator: (zone: string) => isValidIanaZone(zone),
        message: 'timezone must be a valid IANA timezone identifier',
      },
    },
    currency: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
      match: TENANT_CURRENCY_REGEX,
      default: 'USD',
    },
    bookingSettings: {
      type: tenantBookingSettingsSchema,
      required: true,
      default: () => ({
        slotStepMinutes: 15,
        defaultHoldMinutes: 10,
        minNoticeMinutes: 60,
        maxAdvanceBookingDays: 60,
        cancellationWindowMinutes: 120,
      }),
    },
    paymentConfig: {
      type: tenantPaymentConfigSchema,
      required: true,
      default: () => ({
        enabledGateways: ['STRIPE', 'RAZORPAY'],
        defaultGateway: 'STRIPE',
      }),
      validate: {
        validator: (cfg: TenantPaymentConfig) =>
          Boolean(
            cfg &&
            Array.isArray(cfg.enabledGateways) &&
            cfg.enabledGateways.includes(cfg.defaultGateway),
          ),
        message: 'paymentConfig.defaultGateway must be included in enabledGateways',
      },
    },
    branding: {
      type: tenantBrandingSchema,
    },
    ownerUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
  },
  {
    collection: 'tenants',
    strict: 'throw',
    timestamps: true,
  },
);

tenantSchema.index({ slug: 1 }, { unique: true });
tenantSchema.index({ status: 1, createdAt: -1 });
tenantSchema.index({ status: 1, category: 1, name: 1 });

export const TenantModel = model<TenantAttrs>('Tenant', tenantSchema);
