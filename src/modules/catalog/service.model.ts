import { Schema, model, type HydratedDocument, type Types } from 'mongoose';
import { TENANT_CURRENCY_REGEX } from '../tenants/tenant.model';

export const SERVICE_SLUG_REGEX = /^[a-z0-9-]{2,60}$/;

function isMultipleOf15(value: number): boolean {
  return Number.isInteger(value) && value % 15 === 0;
}

export interface ServiceAttrs {
  tenantId: Types.ObjectId;
  name: string;
  slug: string;
  description?: string;
  category?: string;
  durationMinutes: number;
  beforeBufferMinutes: number;
  afterBufferMinutes: number;
  priceMinor: number;
  currency: string;
  minNoticeMinutes?: number;
  maxAdvanceBookingDays?: number;
  isActive: boolean;
  displayOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

export type ServiceDocument = HydratedDocument<ServiceAttrs>;

const serviceSchema = new Schema<ServiceAttrs>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: true,
      immutable: true,
    },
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
      match: SERVICE_SLUG_REGEX,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    category: {
      type: String,
      trim: true,
      maxlength: 60,
    },
    durationMinutes: {
      type: Number,
      required: true,
      min: 15,
      max: 480,
      validate: {
        validator: isMultipleOf15,
        message: 'durationMinutes must be an integer multiple of 15 between 15 and 480',
      },
    },
    beforeBufferMinutes: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      max: 120,
      validate: {
        validator: isMultipleOf15,
        message: 'beforeBufferMinutes must be an integer multiple of 15 between 0 and 120',
      },
    },
    afterBufferMinutes: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      max: 120,
      validate: {
        validator: isMultipleOf15,
        message: 'afterBufferMinutes must be an integer multiple of 15 between 0 and 120',
      },
    },
    priceMinor: {
      type: Number,
      required: true,
      min: 100,
      validate: {
        validator: Number.isInteger,
        message: 'priceMinor must be an integer >= 100 minor currency units',
      },
    },
    currency: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
      match: TENANT_CURRENCY_REGEX,
    },
    minNoticeMinutes: {
      type: Number,
      min: 0,
      max: 43_200,
      validate: {
        validator: Number.isInteger,
        message: 'minNoticeMinutes must be an integer',
      },
    },
    maxAdvanceBookingDays: {
      type: Number,
      min: 1,
      max: 365,
      validate: {
        validator: Number.isInteger,
        message: 'maxAdvanceBookingDays must be an integer',
      },
    },
    isActive: {
      type: Boolean,
      required: true,
      default: true,
    },
    displayOrder: {
      type: Number,
      required: true,
      default: 0,
      validate: {
        validator: Number.isInteger,
        message: 'displayOrder must be an integer',
      },
    },
  },
  {
    collection: 'services',
    strict: 'throw',
    timestamps: true,
  },
);

serviceSchema.index({ tenantId: 1, slug: 1 }, { unique: true });
serviceSchema.index({ tenantId: 1, isActive: 1, displayOrder: 1 });

export const ServiceModel = model<ServiceAttrs>('Service', serviceSchema);
