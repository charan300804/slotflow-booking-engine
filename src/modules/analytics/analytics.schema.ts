import { z } from 'zod';
import { objectIdStringSchema, registry } from '../../core/http';
import { BOOKING_STATUSES } from '../booking/booking.model';
import { TENANT_STATUSES } from '../tenants/tenant.model';

const ISO_CURRENCY_REGEX = /^[A-Z]{3}$/;

export const tenantIdParamsSchema = z.object({
  tenantId: objectIdStringSchema,
});

const isoDateTimeStringSchema = z.string().datetime({ offset: true });

export const analyticsDateRangeQuerySchema = z.object({
  fromUtc: isoDateTimeStringSchema.optional(),
  toUtc: isoDateTimeStringSchema.optional(),
  from: isoDateTimeStringSchema.optional(),
  to: isoDateTimeStringSchema.optional(),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(ISO_CURRENCY_REGEX, 'currency must be a 3-letter ISO 4217 code')
    .optional(),
});

export const tenantAnalyticsQuerySchema = analyticsDateRangeQuerySchema.extend({
  providerId: objectIdStringSchema.optional(),
  topLimit: z.coerce.number().int().min(1).max(50).default(10),
});

export type TenantAnalyticsQuery = z.infer<typeof tenantAnalyticsQuerySchema>;

export const platformAnalyticsQuerySchema = analyticsDateRangeQuerySchema;

export type PlatformAnalyticsQuery = z.infer<typeof platformAnalyticsQuerySchema>;

export const currencyRevenueSchema = z.object({
  currency: z.string(),
  grossRevenueMinor: z.number().int(),
  refundedAmountMinor: z.number().int(),
  netRevenueMinor: z.number().int(),
  capturedCount: z.number().int(),
  refundCount: z.number().int(),
});

export type CurrencyRevenueMetric = z.infer<typeof currencyRevenueSchema>;

export const bookingStatusCountsSchema = z.object({
  total: z.number().int(),
  PENDING_PAYMENT: z.number().int(),
  CONFIRMED: z.number().int(),
  CANCELLED: z.number().int(),
  EXPIRED: z.number().int(),
  PAYMENT_FAILED: z.number().int(),
  REFUND_PENDING: z.number().int(),
  REFUNDED: z.number().int(),
});

export type BookingStatusCounts = z.infer<typeof bookingStatusCountsSchema>;

export const topServiceMetricSchema = z.object({
  serviceId: z.string(),
  serviceName: z.string(),
  currency: z.string(),
  bookingCount: z.number().int(),
  confirmedCount: z.number().int(),
  revenueMinor: z.number().int(),
});

export type TopServiceMetric = z.infer<typeof topServiceMetricSchema>;

export const topProviderMetricSchema = z.object({
  providerId: z.string(),
  providerName: z.string(),
  currency: z.string(),
  bookingCount: z.number().int(),
  confirmedCount: z.number().int(),
  grossRevenueMinor: z.number().int(),
  refundedAmountMinor: z.number().int(),
  netRevenueMinor: z.number().int(),
});

export type TopProviderMetric = z.infer<typeof topProviderMetricSchema>;

export const dailyAnalyticsPointSchema = z.object({
  date: z.string(),
  bookingsTotal: z.number().int(),
  bookingsConfirmed: z.number().int(),
  bookingsCancelled: z.number().int(),
  bookingsExpired: z.number().int(),
  revenueByCurrency: z.array(currencyRevenueSchema),
});

export type DailyAnalyticsPoint = z.infer<typeof dailyAnalyticsPointSchema>;

export const tenantAnalyticsOverviewResponseSchema = z.object({
  tenantId: z.string(),
  range: z.object({
    fromUtc: z.string(),
    toUtc: z.string(),
  }),
  revenueByCurrency: z.array(currencyRevenueSchema),
  bookingsByStatus: bookingStatusCountsSchema,
  topServices: z.array(topServiceMetricSchema),
  topProviders: z.array(topProviderMetricSchema),
  dailySeries: z.array(dailyAnalyticsPointSchema),
});

export type TenantAnalyticsOverviewResponse = z.infer<typeof tenantAnalyticsOverviewResponseSchema>;

export const tenantStatusCountsSchema = z.object({
  total: z.number().int(),
  ACTIVE: z.number().int(),
  SUSPENDED: z.number().int(),
});

export type TenantStatusCounts = z.infer<typeof tenantStatusCountsSchema>;

export const platformAnalyticsResponseSchema = z.object({
  range: z.object({
    fromUtc: z.string(),
    toUtc: z.string(),
  }),
  tenantsByStatus: tenantStatusCountsSchema,
  bookingsByStatus: bookingStatusCountsSchema,
  revenueByCurrency: z.array(currencyRevenueSchema),
});

export type PlatformAnalyticsResponse = z.infer<typeof platformAnalyticsResponseSchema>;

export const ALLOWED_BOOKING_STATUS_KEYS = BOOKING_STATUSES;
export const ALLOWED_TENANT_STATUS_KEYS = TENANT_STATUSES;

let openApiRegistered = false;

export function registerAnalyticsOpenApi(): void {
  if (openApiRegistered) {
    return;
  }
  openApiRegistered = true;

  registry.registerPath({
    method: 'get',
    path: '/tenants/{tenantId}/analytics/overview',
    tags: ['Analytics'],
    summary:
      'Get tenant revenue, booking status breakdown, top services/providers, and daily series',
    security: [{ bearerAuth: [] }],
    request: {
      params: tenantIdParamsSchema,
      query: tenantAnalyticsQuerySchema,
    },
    responses: {
      200: {
        description: 'Tenant analytics overview',
        content: {
          'application/json': {
            schema: z.object({
              success: z.literal(true),
              data: tenantAnalyticsOverviewResponseSchema,
              requestId: z.string(),
            }),
          },
        },
      },
      400: { description: 'Validation error (invalid date range or parameters)' },
      401: { description: 'Unauthorized' },
      403: { description: 'Forbidden (TENANT_ADMIN role required)' },
      404: { description: 'Tenant not found' },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/platform/analytics',
    tags: ['Platform', 'Analytics'],
    summary: 'Get platform-wide tenant, booking, and GMV analytics',
    security: [{ bearerAuth: [] }],
    request: {
      query: platformAnalyticsQuerySchema,
    },
    responses: {
      200: {
        description: 'Platform-wide analytics overview',
        content: {
          'application/json': {
            schema: z.object({
              success: z.literal(true),
              data: platformAnalyticsResponseSchema,
              requestId: z.string(),
            }),
          },
        },
      },
      400: { description: 'Validation error (invalid date range or parameters)' },
      401: { description: 'Unauthorized' },
      403: { description: 'Forbidden (PLATFORM_SUPER_ADMIN role required)' },
    },
  });
}
