import { Schema, model, type HydratedDocument, type Types } from 'mongoose';
import { LOCAL_DATE_REGEX, type TimeWindow, timeWindowSchema } from './availability-rule.model';

export const AVAILABILITY_EXCEPTION_TYPES = [
  'HOLIDAY_CLOSED',
  'BLOCKED_WINDOW',
  'CUSTOM_HOURS',
] as const;

export type AvailabilityExceptionType = (typeof AVAILABILITY_EXCEPTION_TYPES)[number];

export interface AvailabilityExceptionAttrs {
  tenantId: Types.ObjectId;
  providerId: Types.ObjectId;
  dateLocal: string;
  type: AvailabilityExceptionType;
  windows: TimeWindow[];
  reason?: string;
  createdByUserId: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
}

export type AvailabilityExceptionDocument = HydratedDocument<AvailabilityExceptionAttrs>;

const availabilityExceptionSchema = new Schema<AvailabilityExceptionAttrs>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: true,
      immutable: true,
    },
    providerId: {
      type: Schema.Types.ObjectId,
      ref: 'ProviderProfile',
      required: true,
      immutable: true,
    },
    dateLocal: {
      type: String,
      required: true,
      trim: true,
      match: LOCAL_DATE_REGEX,
    },
    type: {
      type: String,
      enum: AVAILABILITY_EXCEPTION_TYPES,
      required: true,
    },
    windows: {
      type: [timeWindowSchema],
      required: true,
      default: () => [],
      validate: {
        validator(this: AvailabilityExceptionAttrs, windows: TimeWindow[]) {
          if (this.type === 'HOLIDAY_CLOSED') {
            return Array.isArray(windows) && windows.length === 0;
          }
          return Array.isArray(windows) && windows.length > 0;
        },
        message:
          'HOLIDAY_CLOSED must have empty windows; BLOCKED_WINDOW and CUSTOM_HOURS require at least one window',
      },
    },
    reason: {
      type: String,
      trim: true,
      maxlength: 200,
    },
    createdByUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
  },
  {
    collection: 'availability_exceptions',
    strict: 'throw',
    timestamps: true,
  },
);

availabilityExceptionSchema.index({ tenantId: 1, providerId: 1, dateLocal: 1 });

export const AvailabilityExceptionModel = model<AvailabilityExceptionAttrs>(
  'AvailabilityException',
  availabilityExceptionSchema,
);
