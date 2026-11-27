import { z } from 'zod';
import { objectIdStringSchema, paginationQuerySchema, registry } from '../../core/http';
import { isAlignedTo15MinUtc } from '../../core/time';
import { PAYMENT_GATEWAYS } from '../tenants/tenant.model';
import { BOOKING_STATUSES } from './booking.model';

export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(8, 'Idempotency-Key must be at least 8 characters')
  .max(128, 'Idempotency-Key must be at most 128 characters');

export const utcIsoDateStringSchema = z
  .string()
  .trim()
  .datetime({ offset: true, message: 'Must be a valid ISO-8601 UTC timestamp' });

export const alignedServiceStartSchema = utcIsoDateStringSchema.refine(
  (value) => isAlignedTo15MinUtc(new Date(value)),
  'serviceStartUtc must be aligned to a 15-minute UTC boundary (:00, :15, :30, :45)',
);

export const createBookingBodySchema = z
  .object({
    providerId: objectIdStringSchema,
    serviceId: objectIdStringSchema,
    serviceStartUtc: alignedServiceStartSchema,
    gateway: z.enum(PAYMENT_GATEWAYS).optional(),
    notes: z.string().trim().max(500).optional(),
    customerId: objectIdStringSchema.optional(),
  })
  .strict();

export type CreateBookingBody = z.infer<typeof createBookingBodySchema>;

export const listBookingsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(BOOKING_STATUSES).optional(),
  fromUtc: utcIsoDateStringSchema.optional(),
  toUtc: utcIsoDateStringSchema.optional(),
  providerId: objectIdStringSchema.optional(),
  q: z.string().trim().max(100).optional(),
});

export type ListBookingsQuery = z.infer<typeof listBookingsQuerySchema>;

export const bookingIdParamsSchema = z.object({
  bookingId: objectIdStringSchema,
});

export const tenantIdParamsSchema = z.object({
  tenantId: objectIdStringSchema,
});

export const tenantBookingIdParamsSchema = z.object({
  tenantId: objectIdStringSchema,
  bookingId: objectIdStringSchema,
});

export const cancelBookingBodySchema = z
  .object({
    reason: z.string().trim().max(500).optional(),
    issueRefund: z.boolean().optional(),
  })
  .strict();

export type CancelBookingBody = z.infer<typeof cancelBookingBodySchema>;

export const rescheduleBookingBodySchema = z
  .object({
    serviceStartUtc: alignedServiceStartSchema,
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

export type RescheduleBookingBody = z.infer<typeof rescheduleBookingBodySchema>;

let openApiRegistered = false;

export function registerBookingOpenApi(): void {
  if (openApiRegistered) {
    return;
  }
  openApiRegistered = true;

  const idempotencyHeaderSchema = z.object({
    'idempotency-key': idempotencyKeySchema,
  });

  const standardJsonResponse = {
    200: { description: 'Success' },
    400: { description: 'Validation error' },
    401: { description: 'Unauthorized' },
    403: { description: 'Forbidden' },
    404: { description: 'Resource not found' },
  };

  registry.registerPath({
    method: 'post',
    path: '/tenants/{tenantId}/bookings',
    tags: ['Bookings'],
    summary: 'Create a concurrency-safe booking hold',
    security: [{ bearerAuth: [] }],
    request: {
      params: tenantIdParamsSchema,
      headers: idempotencyHeaderSchema,
      body: {
        content: {
          'application/json': {
            schema: createBookingBodySchema,
          },
        },
      },
    },
    responses: {
      201: { description: 'Booking hold created' },
      200: { description: 'Idempotent replay of existing booking hold' },
      400: { description: 'Validation error' },
      401: { description: 'Unauthorized' },
      403: { description: 'Forbidden' },
      409: { description: 'Slot claimed, unavailable, or idempotency key conflict' },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/tenants/{tenantId}/bookings',
    tags: ['Bookings'],
    summary: 'List bookings within a tenant',
    security: [{ bearerAuth: [] }],
    request: {
      params: tenantIdParamsSchema,
      query: listBookingsQuerySchema,
    },
    responses: standardJsonResponse,
  });

  registry.registerPath({
    method: 'get',
    path: '/tenants/{tenantId}/bookings/{bookingId}',
    tags: ['Bookings'],
    summary: 'Get a booking by ID within a tenant',
    security: [{ bearerAuth: [] }],
    request: {
      params: tenantBookingIdParamsSchema,
    },
    responses: standardJsonResponse,
  });

  registry.registerPath({
    method: 'post',
    path: '/tenants/{tenantId}/bookings/{bookingId}/cancel',
    tags: ['Bookings'],
    summary: 'Cancel a booking and release claimed slots',
    security: [{ bearerAuth: [] }],
    request: {
      params: tenantBookingIdParamsSchema,
      body: {
        content: {
          'application/json': {
            schema: cancelBookingBodySchema,
          },
        },
      },
    },
    responses: {
      ...standardJsonResponse,
      409: { description: 'Cancellation window closed or invalid state transition' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/tenants/{tenantId}/bookings/{bookingId}/reschedule',
    tags: ['Bookings'],
    summary: 'Atomically reschedule a booking to a new start time',
    security: [{ bearerAuth: [] }],
    request: {
      params: tenantBookingIdParamsSchema,
      body: {
        content: {
          'application/json': {
            schema: rescheduleBookingBodySchema,
          },
        },
      },
    },
    responses: {
      ...standardJsonResponse,
      409: {
        description:
          'Slot already claimed, unavailable, reschedule window closed, or invalid state transition',
      },
    },
  });

  // Also register header-scoped /bookings routes per API v1 contract
  registry.registerPath({
    method: 'post',
    path: '/bookings',
    tags: ['Bookings'],
    summary: 'Create a concurrency-safe booking hold (tenant resolved via header)',
    security: [{ bearerAuth: [] }],
    request: {
      headers: idempotencyHeaderSchema,
      body: {
        content: {
          'application/json': {
            schema: createBookingBodySchema,
          },
        },
      },
    },
    responses: {
      201: { description: 'Booking hold created' },
      200: { description: 'Idempotent replay of existing booking hold' },
      400: { description: 'Validation error' },
      401: { description: 'Unauthorized' },
      403: { description: 'Forbidden' },
      409: { description: 'Slot claimed, unavailable, or idempotency key conflict' },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/bookings',
    tags: ['Bookings'],
    summary: 'List bookings (tenant resolved via header)',
    security: [{ bearerAuth: [] }],
    request: {
      query: listBookingsQuerySchema,
    },
    responses: standardJsonResponse,
  });

  registry.registerPath({
    method: 'get',
    path: '/bookings/{bookingId}',
    tags: ['Bookings'],
    summary: 'Get booking by ID (tenant resolved via header)',
    security: [{ bearerAuth: [] }],
    request: {
      params: bookingIdParamsSchema,
    },
    responses: standardJsonResponse,
  });

  registry.registerPath({
    method: 'post',
    path: '/bookings/{bookingId}/cancel',
    tags: ['Bookings'],
    summary: 'Cancel a booking (tenant resolved via header)',
    security: [{ bearerAuth: [] }],
    request: {
      params: bookingIdParamsSchema,
      body: {
        content: {
          'application/json': {
            schema: cancelBookingBodySchema,
          },
        },
      },
    },
    responses: {
      ...standardJsonResponse,
      409: { description: 'Cancellation window closed or invalid state transition' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/bookings/{bookingId}/reschedule',
    tags: ['Bookings'],
    summary: 'Atomically reschedule a booking (tenant resolved via header)',
    security: [{ bearerAuth: [] }],
    request: {
      params: bookingIdParamsSchema,
      body: {
        content: {
          'application/json': {
            schema: rescheduleBookingBodySchema,
          },
        },
      },
    },
    responses: {
      ...standardJsonResponse,
      409: {
        description:
          'Slot already claimed, unavailable, reschedule window closed, or invalid state transition',
      },
    },
  });
}
