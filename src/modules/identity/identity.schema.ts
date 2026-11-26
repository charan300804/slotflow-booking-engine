import { z } from 'zod';
import { ValidationError } from '../../core/errors';
import { registry } from '../../core/http';
import { PLATFORM_ROLES, USER_STATUSES } from './user.model';

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('Must be a valid email address')
  .max(320, 'Email must be at most 320 characters');

export const fullNameSchema = z
  .string()
  .trim()
  .min(2, 'Full name must be at least 2 characters')
  .max(100, 'Full name must be at most 100 characters');

export const phoneE164Schema = z
  .string()
  .trim()
  .regex(/^\+[1-9]\d{6,14}$/, 'Phone must be in E.164 format (e.g. +14155552671)');

export const optionalTenantSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9-]{3,50}$/, 'Invalid tenant slug format');

export const strongPasswordSchema = z
  .string()
  .min(12, 'Password must be at least 12 characters long')
  .max(128, 'Password must be at most 128 characters long')
  .refine((val) => val === val.trim(), 'Password cannot have leading or trailing whitespace')
  .refine((val) => /[a-z]/.test(val), 'Password must contain at least one lowercase letter')
  .refine((val) => /[A-Z]/.test(val), 'Password must contain at least one uppercase letter')
  .refine((val) => /\d/.test(val), 'Password must contain at least one digit')
  .refine(
    (val) => /[^A-Za-z0-9\s]/.test(val),
    'Password must contain at least one special character',
  );

export function doesPasswordMatchEmailLocalPart(password: string, email: string): boolean {
  const atIndex = email.indexOf('@');
  if (atIndex <= 0) {
    return false;
  }
  const localPart = email.slice(0, atIndex).trim().toLowerCase();
  if (localPart.length === 0) {
    return false;
  }
  return password.trim().toLowerCase() === localPart;
}

export function assertPasswordNotMatchingEmail(
  password: string,
  email: string,
  fieldName = 'password',
): void {
  if (doesPasswordMatchEmailLocalPart(password, email)) {
    throw new ValidationError('Password cannot match email local-part', [
      { field: fieldName, issue: 'Password cannot match your email username' },
    ]);
  }
}

export const registerBodySchema = z
  .object({
    email: emailSchema,
    password: strongPasswordSchema,
    fullName: fullNameSchema,
    phone: phoneE164Schema.optional(),
    tenantSlug: optionalTenantSlugSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (doesPasswordMatchEmailLocalPart(data.password, data.email)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['password'],
        message: 'Password cannot match email local-part',
      });
    }
  })
  .openapi('RegisterRequest');

export type RegisterBodyDto = z.infer<typeof registerBodySchema>;

export const loginBodySchema = z
  .object({
    email: emailSchema,
    password: z.string().min(1, 'Password is required').max(128, 'Password too long'),
    tenantSlug: optionalTenantSlugSchema.optional(),
  })
  .strict()
  .openapi('LoginRequest');

export type LoginBodyDto = z.infer<typeof loginBodySchema>;

export const forgotPasswordBodySchema = z
  .object({
    email: emailSchema,
  })
  .strict()
  .openapi('ForgotPasswordRequest');

export type ForgotPasswordBodyDto = z.infer<typeof forgotPasswordBodySchema>;

export const resetPasswordBodySchema = z
  .object({
    token: z.string().trim().min(10, 'Reset token is required').max(2048),
    newPassword: strongPasswordSchema,
  })
  .strict()
  .openapi('ResetPasswordRequest');

export type ResetPasswordBodyDto = z.infer<typeof resetPasswordBodySchema>;

export const changePasswordBodySchema = z
  .object({
    currentPassword: z
      .string()
      .min(1, 'Current password is required')
      .max(128, 'Current password too long'),
    newPassword: strongPasswordSchema,
  })
  .strict()
  .openapi('ChangePasswordRequest');

export type ChangePasswordBodyDto = z.infer<typeof changePasswordBodySchema>;

export const acceptInvitationBodySchema = z
  .object({
    token: z.string().trim().min(10, 'Invitation token is required').max(2048),
    fullName: z.string().trim().max(100).optional(),
    password: z.string().max(128).optional(),
  })
  .strict()
  .openapi('AcceptInvitationRequest');

export type AcceptInvitationBodyDto = z.infer<typeof acceptInvitationBodySchema>;

export const userSummaryDtoSchema = z
  .object({
    id: z.string(),
    email: z.string().email(),
    fullName: z.string(),
    phone: z.string().optional(),
    platformRole: z.enum(PLATFORM_ROLES),
    status: z.enum(USER_STATUSES),
    emailVerified: z.boolean(),
    lastLoginAt: z.string().datetime().optional(),
    createdAt: z.string().datetime(),
  })
  .openapi('UserSummary');

export const membershipSummaryDtoSchema = z
  .object({
    membershipId: z.string().optional(),
    tenantId: z.string(),
    tenantSlug: z.string(),
    tenantName: z.string(),
    role: z.enum(['TENANT_ADMIN', 'PROVIDER', 'CUSTOMER']),
    status: z.enum(['ACTIVE', 'INVITED', 'SUSPENDED']),
  })
  .openapi('UserMembershipSummary');

function envelopeOf<T extends z.ZodTypeAny>(schema: T) {
  return z.object({
    success: z.literal(true),
    data: schema,
    requestId: z.string(),
  });
}

const authSessionDataSchema = z.object({
  user: userSummaryDtoSchema,
  accessToken: z.string(),
  memberships: z.array(membershipSummaryDtoSchema),
});

const refreshDataSchema = z.object({
  accessToken: z.string(),
});

const csrfDataSchema = z.object({
  csrfToken: z.string(),
});

const meDataSchema = z.object({
  user: userSummaryDtoSchema,
  memberships: z.array(membershipSummaryDtoSchema),
});

const messageDataSchema = z.object({
  message: z.string(),
});

const acceptInvitationDataSchema = z.object({
  user: userSummaryDtoSchema,
  membership: membershipSummaryDtoSchema,
  memberships: z.array(membershipSummaryDtoSchema),
  accessToken: z.string().optional(),
});

let openApiRegistered = false;

export function registerIdentityOpenApi(): void {
  if (openApiRegistered) {
    return;
  }
  openApiRegistered = true;

  registry.registerPath({
    method: 'post',
    path: '/auth/register',
    tags: ['Auth'],
    summary: 'Register a new user account',
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: registerBodySchema } },
      },
    },
    responses: {
      201: {
        description: 'Account created with access token and session cookies',
        content: { 'application/json': { schema: envelopeOf(authSessionDataSchema) } },
      },
      400: { description: 'Validation error' },
      409: { description: 'Email already registered' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/auth/login',
    tags: ['Auth'],
    summary: 'Authenticate with email and password',
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: loginBodySchema } },
      },
    },
    responses: {
      200: {
        description: 'Authenticated with access token and session cookies',
        content: { 'application/json': { schema: envelopeOf(authSessionDataSchema) } },
      },
      401: { description: 'Invalid credentials' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/auth/refresh',
    tags: ['Auth'],
    summary: 'Rotate refresh token and issue a fresh short-lived access JWT',
    responses: {
      200: {
        description: 'Rotated refresh token cookie and returned new access token',
        content: { 'application/json': { schema: envelopeOf(refreshDataSchema) } },
      },
      401: { description: 'Invalid, expired, or reused refresh token' },
      403: { description: 'CSRF origin or token validation failed' },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/auth/csrf',
    tags: ['Auth'],
    summary: 'Bootstrap CSRF double-submit cookie',
    responses: {
      200: {
        description: 'CSRF token set in cookie and returned in body',
        content: { 'application/json': { schema: envelopeOf(csrfDataSchema) } },
      },
      403: { description: 'Disallowed Origin or Referer' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/auth/logout',
    tags: ['Auth'],
    summary: 'Revoke current refresh token family and clear cookies',
    responses: {
      204: { description: 'Logged out' },
      403: { description: 'CSRF validation failed' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/auth/logout-all',
    tags: ['Auth'],
    summary: 'Revoke all refresh sessions and invalidate active JWTs for the caller',
    security: [{ bearerAuth: [] }],
    responses: {
      204: { description: 'All sessions revoked' },
      401: { description: 'Unauthorized' },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/auth/me',
    tags: ['Auth'],
    summary: 'Get authenticated user profile and tenant memberships',
    security: [{ bearerAuth: [] }],
    responses: {
      200: {
        description: 'Authenticated user and memberships',
        content: { 'application/json': { schema: envelopeOf(meDataSchema) } },
      },
      401: { description: 'Unauthorized' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/auth/forgot-password',
    tags: ['Auth'],
    summary: 'Request password reset email',
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: forgotPasswordBodySchema } },
      },
    },
    responses: {
      202: {
        description: 'Uniform acknowledgement regardless of email existence',
        content: { 'application/json': { schema: envelopeOf(messageDataSchema) } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/auth/reset-password',
    tags: ['Auth'],
    summary: 'Complete password reset using single-use action token',
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: resetPasswordBodySchema } },
      },
    },
    responses: {
      200: {
        description: 'Password updated and all sessions revoked',
        content: { 'application/json': { schema: envelopeOf(messageDataSchema) } },
      },
      400: { description: 'Weak password validation failure' },
      401: { description: 'Invalid, expired, or already used token' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/auth/change-password',
    tags: ['Auth'],
    summary: 'Change authenticated user password and revoke all refresh sessions',
    security: [{ bearerAuth: [] }],
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: changePasswordBodySchema } },
      },
    },
    responses: {
      200: {
        description: 'Password changed and all sessions revoked',
        content: { 'application/json': { schema: envelopeOf(messageDataSchema) } },
      },
      400: { description: 'Weak password validation failure' },
      401: { description: 'Unauthorized or wrong current password' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/auth/invitations/accept',
    tags: ['Auth'],
    summary: 'Accept a tenant staff invitation',
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: acceptInvitationBodySchema } },
      },
    },
    responses: {
      200: {
        description: 'Invitation accepted and membership activated',
        content: { 'application/json': { schema: envelopeOf(acceptInvitationDataSchema) } },
      },
      400: { description: 'Validation error' },
      401: { description: 'Invalid or expired invitation token' },
      403: { description: 'Caller does not match invited user or account is suspended' },
      409: { description: 'Invitation already accepted or no longer pending' },
    },
  });
}

registerIdentityOpenApi();
