import { Schema, model, type HydratedDocument, type Types } from 'mongoose';
import { isValidIanaZone } from '../../core/time';

export const PROVIDER_SLUG_REGEX = /^[a-z0-9-]{2,60}$/;

export interface ProviderProfileAttrs {
  tenantId: Types.ObjectId;
  userId: Types.ObjectId;
  displayName: string;
  slug: string;
  bio?: string;
  specialty?: string;
  timezone: string;
  serviceIds: Types.ObjectId[];
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export type ProviderProfileDocument = HydratedDocument<ProviderProfileAttrs>;

const providerProfileSchema = new Schema<ProviderProfileAttrs>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: true,
      immutable: true,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
    displayName: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
    },
    slug: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      match: PROVIDER_SLUG_REGEX,
    },
    bio: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    specialty: {
      type: String,
      trim: true,
      maxlength: 100,
    },
    timezone: {
      type: String,
      required: true,
      trim: true,
      validate: {
        validator: (zone: string) => isValidIanaZone(zone),
        message: 'timezone must be a valid IANA timezone identifier',
      },
    },
    serviceIds: {
      type: [Schema.Types.ObjectId],
      ref: 'Service',
      required: true,
      default: [],
    },
    isActive: {
      type: Boolean,
      required: true,
      default: true,
    },
  },
  {
    collection: 'provider_profiles',
    strict: 'throw',
    timestamps: true,
  },
);

providerProfileSchema.index({ tenantId: 1, userId: 1 }, { unique: true });
providerProfileSchema.index({ tenantId: 1, slug: 1 }, { unique: true });
providerProfileSchema.index({ tenantId: 1, isActive: 1, serviceIds: 1 });

export const ProviderProfileModel = model<ProviderProfileAttrs>(
  'ProviderProfile',
  providerProfileSchema,
);
