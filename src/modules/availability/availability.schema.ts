import { DateTime } from 'luxon';
import { z } from 'zod';
import { objectIdStringSchema, registry } from '../../core/http';
import { isValidIanaZone, isValidTickTime, parseTickTime } from '../../core/time';
import { TENANT_SLUG_REGEX, isReservedTenantSlug } from '../tenants/tenant.model';
import { AVAILABILITY_EXCEPTION_TYPES } from './availability-exception.model';
import { LOCAL_DATE_REGEX, type TimeWindow } from './availability-rule.model';

export const MAX_AVAILABILITY_RANGE_MS = 14 * 24 * 60 * 60 * 1000;

export const ianaTimezoneSchema = z
  .string()
  .trim()
  .refine((zone) => isValidIanaZone(zone), 'Must be a valid IANA timezone identifier');

export const localDateSchema = z
  .string()
  .trim()
  .regex(LOCAL_DATE_REGEX, 'Date must be in YYYY-MM-DD format')
  .refine((val) => {
    const dt = DateTime.fromISO(val, { zone: 'UTC' });
    return dt.isValid && dt.toISODate() === val;
  }, 'Invalid calendar date');

export const startTickTimeSchema = z
  .string()
  .trim()
  .refine(
    (val) => isValidTickTime(val, false),
    'startTime must be HH:mm on a 15-minute boundary (00:00..23:45)',
  );

export const endTickTimeSchema = z
  .string()
  .trim()
  .refine(
    (val) => isValidTickTime(val, true),
    'endTime must be HH:mm on a 15-minute boundary (00:15..24:00)',
  );

export const timeWindowDtoSchema = z
  .object({
    startTime: startTickTimeSchema,
    endTime: endTickTimeSchema,
  })
  .strict()
  .superRefine((val, ctx) => {
    const start = parseTickTime(val.startTime, false).totalMinutes;
    const end = parseTickTime(val.endTime, true).totalMinutes;
    if (end <= start) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endTime'],
        message: 'endTime must be strictly after startTime',
      });
    }
  });

function hasOverlappingWindows(windows: TimeWindow[]): boolean {
  if (windows.length <= 1) return false;
  const sorted = [...windows]
    .map((w) => ({
      start: parseTickTime(w.startTime, false).totalMinutes,
      end: parseTickTime(w.endTime, true).totalMinutes,
    }))
    .sort((a, b) => a.start - b.start);

  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i]!.start < sorted[i - 1]!.end) {
      return true;
    }
  }
  return false;
}

function dateRangesOverlap(
  aFrom: string | null | undefined,
  aTo: string | null | undefined,
  bFrom: string | null | undefined,
  bTo: string | null | undefined,
): boolean {
  const aIsSeasonal = Boolean(aFrom || aTo);
  const bIsSeasonal = Boolean(bFrom || bTo);
  if (!aIsSeasonal && !bIsSeasonal) return true;
  if (aIsSeasonal !== bIsSeasonal) return false;

  const startA = aFrom ?? '0000-01-01';
  const endA = aTo ?? '9999-12-31';
  const startB = bFrom ?? '0000-01-01';
  const endB = bTo ?? '9999-12-31';

  return startA <= endB && startB <= endA;
}

export const nonOverlappingWindowsSchema = z
  .array(timeWindowDtoSchema)
  .refine((windows) => !hasOverlappingWindows(windows), 'Time windows must not overlap');

export const availabilityRuleItemSchema = z
  .object({
    dayOfWeek: z.number().int().min(1).max(7),
    isWorkingDay: z.boolean().default(true),
    workingWindows: nonOverlappingWindowsSchema.default([]),
    breaks: nonOverlappingWindowsSchema.default([]),
    effectiveFrom: localDateSchema.nullable().optional(),
    effectiveTo: localDateSchema.nullable().optional(),
    isActive: z.boolean().default(true),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (!val.isWorkingDay && val.workingWindows.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['workingWindows'],
        message: 'workingWindows must be empty when isWorkingDay is false',
      });
    }
    if (val.effectiveFrom && val.effectiveTo && val.effectiveFrom > val.effectiveTo) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['effectiveTo'],
        message: 'effectiveTo must be on or after effectiveFrom',
      });
    }
  });

export const putAvailabilityRulesBodySchema = z
  .object({
    serviceId: objectIdStringSchema.nullable().optional(),
    rules: z.array(availabilityRuleItemSchema).max(50),
  })
  .strict()
  .superRefine((val, ctx) => {
    for (let i = 0; i < val.rules.length; i += 1) {
      for (let j = i + 1; j < val.rules.length; j += 1) {
        const a = val.rules[i]!;
        const b = val.rules[j]!;
        if (
          a.dayOfWeek === b.dayOfWeek &&
          a.isActive &&
          b.isActive &&
          dateRangesOverlap(a.effectiveFrom, a.effectiveTo, b.effectiveFrom, b.effectiveTo)
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['rules', j, 'dayOfWeek'],
            message: `Overlapping rule scope for dayOfWeek ${b.dayOfWeek}`,
          });
        }
      }
    }
  });

export const getAvailabilityRulesQuerySchema = z
  .object({
    serviceId: objectIdStringSchema.optional(),
  })
  .strict();

export const getAvailabilityExceptionsQuerySchema = z
  .object({
    fromLocal: localDateSchema.optional(),
    toLocal: localDateSchema.optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.fromLocal && val.toLocal && val.fromLocal > val.toLocal) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['toLocal'],
        message: 'toLocal must be on or after fromLocal',
      });
    }
  });

export const createAvailabilityExceptionBodySchema = z
  .object({
    dateLocal: localDateSchema,
    type: z.enum(AVAILABILITY_EXCEPTION_TYPES),
    windows: nonOverlappingWindowsSchema.default([]),
    reason: z.string().trim().min(1).max(200).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.type === 'HOLIDAY_CLOSED' && val.windows.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['windows'],
        message: 'HOLIDAY_CLOSED exceptions must not include windows',
      });
    }
    if (
      (val.type === 'BLOCKED_WINDOW' || val.type === 'CUSTOM_HOURS') &&
      val.windows.length === 0
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['windows'],
        message: `${val.type} exceptions require at least one time window`,
      });
    }
  });

export const publicAvailabilitySlugParamsSchema = z.object({
  tenantSlug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(TENANT_SLUG_REGEX, 'Slug must be 3-50 lowercase alphanumeric characters or hyphens')
    .refine((slug) => !isReservedTenantSlug(slug), 'Slug uses a reserved route keyword'),
});

export const publicAvailabilityQuerySchema = z
  .object({
    providerId: objectIdStringSchema,
    serviceId: objectIdStringSchema,
    fromUtc: z.string().datetime({ offset: true }),
    toUtc: z.string().datetime({ offset: true }),
  })
  .strict()
  .superRefine((val, ctx) => {
    const fromMs = Date.parse(val.fromUtc);
    const toMs = Date.parse(val.toUtc);
    if (!Number.isFinite(fromMs)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['fromUtc'],
        message: 'fromUtc must be a valid ISO-8601 timestamp',
      });
      return;
    }
    if (!Number.isFinite(toMs)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['toUtc'],
        message: 'toUtc must be a valid ISO-8601 timestamp',
      });
      return;
    }
    if (toMs <= fromMs) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['toUtc'],
        message: 'toUtc must be strictly after fromUtc',
      });
      return;
    }
    if (toMs - fromMs > MAX_AVAILABILITY_RANGE_MS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['toUtc'],
        message: 'Availability query range cannot exceed 14 days',
      });
    }
  });

export const providerAvailabilityParamsSchema = z.object({
  tenantId: objectIdStringSchema,
  providerId: objectIdStringSchema,
});

export const availabilityExceptionParamsSchema = z.object({
  tenantId: objectIdStringSchema,
  providerId: objectIdStringSchema,
  exceptionId: objectIdStringSchema,
});

export type PutAvailabilityRulesInput = z.infer<typeof putAvailabilityRulesBodySchema>;
export type GetAvailabilityRulesQuery = z.infer<typeof getAvailabilityRulesQuerySchema>;
export type GetAvailabilityExceptionsQuery = z.infer<typeof getAvailabilityExceptionsQuerySchema>;
export type CreateAvailabilityExceptionInput = z.infer<
  typeof createAvailabilityExceptionBodySchema
>;
export type PublicAvailabilityQuery = z.infer<typeof publicAvailabilityQuerySchema>;

let openApiRegistered = false;

export function registerAvailabilityOpenApi(): void {
  if (openApiRegistered) return;
  openApiRegistered = true;

  registry.registerPath({
    method: 'get',
    path: '/t/{tenantSlug}/availability',
    tags: ['Availability'],
    summary: 'Query bookable 15-minute UTC slots for a provider and service',
    request: {
      params: publicAvailabilitySlugParamsSchema,
      query: publicAvailabilityQuerySchema,
    },
    responses: {
      200: { description: 'Available slots computed in provider IANA timezone' },
      400: { description: 'Validation error' },
      404: { description: 'Tenant, provider, or service not found' },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/tenants/{tenantId}/providers/{providerId}/availability-rules',
    tags: ['Availability'],
    summary: 'List weekly availability rules for a provider',
    security: [{ bearerAuth: [] }],
    request: {
      params: providerAvailabilityParamsSchema,
      query: getAvailabilityRulesQuerySchema,
    },
    responses: {
      200: { description: 'Provider availability rules' },
      403: { description: 'Forbidden' },
      404: { description: 'Provider not found' },
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/tenants/{tenantId}/providers/{providerId}/availability-rules',
    tags: ['Availability'],
    summary: 'Atomically replace weekly availability rules for a provider scope',
    security: [{ bearerAuth: [] }],
    request: {
      params: providerAvailabilityParamsSchema,
      body: { content: { 'application/json': { schema: putAvailabilityRulesBodySchema } } },
    },
    responses: {
      200: { description: 'Updated provider availability rules' },
      400: { description: 'Validation error' },
      403: { description: 'Forbidden' },
      404: { description: 'Provider not found' },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/tenants/{tenantId}/providers/{providerId}/availability-exceptions',
    tags: ['Availability'],
    summary: 'List date-specific availability exceptions for a provider',
    security: [{ bearerAuth: [] }],
    request: {
      params: providerAvailabilityParamsSchema,
      query: getAvailabilityExceptionsQuerySchema,
    },
    responses: {
      200: { description: 'Provider availability exceptions' },
      403: { description: 'Forbidden' },
      404: { description: 'Provider not found' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/tenants/{tenantId}/providers/{providerId}/availability-exceptions',
    tags: ['Availability'],
    summary: 'Create a date-specific availability exception for a provider',
    security: [{ bearerAuth: [] }],
    request: {
      params: providerAvailabilityParamsSchema,
      body: { content: { 'application/json': { schema: createAvailabilityExceptionBodySchema } } },
    },
    responses: {
      201: { description: 'Created availability exception' },
      400: { description: 'Validation error' },
      403: { description: 'Forbidden' },
      404: { description: 'Provider not found' },
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/tenants/{tenantId}/providers/{providerId}/availability-exceptions/{exceptionId}',
    tags: ['Availability'],
    summary: 'Delete an availability exception for a provider',
    security: [{ bearerAuth: [] }],
    request: {
      params: availabilityExceptionParamsSchema,
    },
    responses: {
      204: { description: 'Deleted availability exception' },
      403: { description: 'Forbidden' },
      404: { description: 'Exception or provider not found' },
    },
  });
}
