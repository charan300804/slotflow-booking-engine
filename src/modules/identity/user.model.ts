import { Schema, model, type HydratedDocument } from 'mongoose';

export const USER_STATUSES = ['PENDING_INVITE', 'ACTIVE', 'SUSPENDED'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const PLATFORM_ROLES = ['STANDARD', 'PLATFORM_SUPER_ADMIN'] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];

export interface UserAttrs {
  email: string;
  passwordHash?: string;
  fullName: string;
  phone?: string;
  platformRole: PlatformRole;
  status: UserStatus;
  emailVerified: boolean;
  lastLoginAt?: Date;
  passwordChangedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type UserDocument = HydratedDocument<UserAttrs>;

const userSchema = new Schema<UserAttrs>(
  {
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      maxlength: 320,
      match: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
    },
    passwordHash: {
      type: String,
      select: false,
      required: function (this: { status?: UserStatus }): boolean {
        return this.status !== 'PENDING_INVITE';
      },
    },
    fullName: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
    },
    phone: {
      type: String,
      trim: true,
      match: /^\+[1-9]\d{6,14}$/,
    },
    platformRole: {
      type: String,
      enum: PLATFORM_ROLES,
      required: true,
      default: 'STANDARD',
    },
    status: {
      type: String,
      enum: USER_STATUSES,
      required: true,
      default: 'ACTIVE',
    },
    emailVerified: {
      type: Boolean,
      required: true,
      default: false,
    },
    lastLoginAt: {
      type: Date,
    },
    passwordChangedAt: {
      type: Date,
    },
  },
  {
    collection: 'users',
    strict: 'throw',
    timestamps: true,
    toJSON: {
      transform(_doc, ret: Record<string, unknown>) {
        delete ret.passwordHash;
        delete ret.__v;
        return ret;
      },
    },
  },
);

userSchema.index({ email: 1 }, { unique: true });

export const UserModel = model<UserAttrs>('User', userSchema);
