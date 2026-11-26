import { Schema, model, type HydratedDocument, type Types } from 'mongoose';
import { isValidTickTime, parseTickTime } from '../../core/time';

export interface TimeWindow {
  startTime: string;
  endTime: string;
}

export interface AvailabilityRuleAttrs {
  tenantId: Types.ObjectId;
  providerId: Types.ObjectId;
  serviceId?: Types.ObjectId | null;
  dayOfWeek: number;
  isWorkingDay: boolean;
  workingWindows: TimeWindow[];
  breaks: TimeWindow[];
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
  isActive: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export type AvailabilityRuleDocument = HydratedDocument<AvailabilityRuleAttrs>;

export const LOCAL_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export const timeWindowSchema = new Schema<TimeWindow>(
  {
    startTime: {
      type: String,
      required: true,
      trim: true,
      validate: {
        validator: (value: string) => isValidTickTime(value, false),
        message: 'startTime must be HH:mm on a 15-minute boundary (00:00..23:45)',
      },
    },
    endTime: {
      type: String,
      required: true,
      trim: true,
      validate: {
        validator: (value: string) => isValidTickTime(value, true),
        message: 'endTime must be HH:mm on a 15-minute boundary (00:15..24:00)',
      },
    },
  },
  {
    _id: false,
    strict: 'throw',
  },
);

timeWindowSchema.path('endTime').validate({
  validator(this: TimeWindow, endTime: string) {
    if (
      !this.startTime ||
      !isValidTickTime(this.startTime, false) ||
      !isValidTickTime(endTime, true)
    ) {
      return false;
    }
    return (
      parseTickTime(endTime, true).totalMinutes > parseTickTime(this.startTime, false).totalMinutes
    );
  },
  message: 'endTime must be strictly after startTime',
});

const availabilityRuleSchema = new Schema<AvailabilityRuleAttrs>(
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
    serviceId: {
      type: Schema.Types.ObjectId,
      ref: 'Service',
      default: null,
    },
    dayOfWeek: {
      type: Number,
      required: true,
      min: 1,
      max: 7,
      validate: {
        validator: (v: number) => Number.isInteger(v) && v >= 1 && v <= 7,
        message: 'dayOfWeek must be an integer between 1 (Monday) and 7 (Sunday)',
      },
    },
    isWorkingDay: {
      type: Boolean,
      required: true,
      default: true,
    },
    workingWindows: {
      type: [timeWindowSchema],
      required: true,
      default: () => [],
    },
    breaks: {
      type: [timeWindowSchema],
      required: true,
      default: () => [],
    },
    effectiveFrom: {
      type: String,
      trim: true,
      match: LOCAL_DATE_REGEX,
      default: null,
    },
    effectiveTo: {
      type: String,
      trim: true,
      match: LOCAL_DATE_REGEX,
      default: null,
    },
    isActive: {
      type: Boolean,
      required: true,
      default: true,
    },
  },
  {
    collection: 'availability_rules',
    strict: 'throw',
    timestamps: true,
  },
);

availabilityRuleSchema.index({
  tenantId: 1,
  providerId: 1,
  isActive: 1,
  dayOfWeek: 1,
  serviceId: 1,
});

export const AvailabilityRuleModel = model<AvailabilityRuleAttrs>(
  'AvailabilityRule',
  availabilityRuleSchema,
);
