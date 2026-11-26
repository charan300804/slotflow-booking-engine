import { z } from 'zod';
import { objectIdStringSchema, paginationQuerySchema, registry } from '../../core/http';
import { RECONCILIATION_STATUSES } from '../booking/booking.model';
import {
  PAYMENT_GATEWAYS,
  PAYMENT_RECONCILIATION_STATUSES,
  PAYMENT_STATUSES,
} from './payment.model';

export const paymentIdParamsSchema = z.object({
  paymentId: objectIdStringSchema,
});

export const tenantPaymentIdParamsSchema = z.object({
  tenantId: objectIdStringSchema,
  paymentId: objectIdStringSchema,
});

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

export const createPaymentSessionBodySchema = z
  .object({
    gateway: z.enum(PAYMENT_GATEWAYS).optional(),
  })
  .strict();

export type CreatePaymentSessionBody = z.infer<typeof createPaymentSessionBodySchema>;

export const listPaymentsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(PAYMENT_STATUSES).optional(),
  gateway: z.enum(PAYMENT_GATEWAYS).optional(),
  bookingId: objectIdStringSchema.optional(),
  reconciliationStatus: z.enum(PAYMENT_RECONCILIATION_STATUSES).optional(),
});

export type ListPaymentsQuery = z.infer<typeof listPaymentsQuerySchema>;

export const refundPaymentBodySchema = z
  .object({
    reason: z.string().trim().min(3, 'Refund reason must be at least 3 characters').max(500),
    amountMinor: z.number().int().positive().optional(),
  })
  .strict();

export type RefundPaymentBody = z.infer<typeof refundPaymentBodySchema>;

export const listReconciliationsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(RECONCILIATION_STATUSES).optional(),
});

export type ListReconciliationsQuery = z.infer<typeof listReconciliationsQuerySchema>;

export const resolveReconciliationBodySchema = z
  .object({
    resolutionNotes: z
      .string()
      .trim()
      .min(3, 'resolutionNotes must be at least 3 characters')
      .max(1000),
  })
  .strict();

export type ResolveReconciliationBody = z.infer<typeof resolveReconciliationBodySchema>;

let openApiRegistered = false;

export function registerPaymentsOpenApi(): void {
  if (openApiRegistered) {
    return;
  }
  openApiRegistered = true;

  const standardAuthResponses = {
    200: { description: 'Success' },
    400: { description: 'Validation error' },
    401: { description: 'Unauthorized' },
    403: { description: 'Forbidden' },
    404: { description: 'Resource not found' },
  };

  registry.registerPath({
    method: 'post',
    path: '/webhooks/stripe',
    tags: ['Webhooks'],
    summary: 'Receive signed Stripe webhook events (raw JSON body)',
    responses: {
      200: { description: 'Webhook received and processed/deduplicated' },
      400: { description: 'Invalid Stripe-Signature or malformed payload' },
      503: { description: 'Concurrent duplicate webhook currently in flight' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/webhooks/razorpay',
    tags: ['Webhooks'],
    summary: 'Receive signed Razorpay webhook events (raw JSON body)',
    responses: {
      200: { description: 'Webhook received and processed/deduplicated' },
      400: { description: 'Invalid X-Razorpay-Signature or malformed payload' },
      503: { description: 'Concurrent duplicate webhook currently in flight' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/bookings/{bookingId}/payment-session',
    tags: ['Payments'],
    summary: 'Create or resume a payment session for an active PENDING_PAYMENT booking hold',
    security: [{ bearerAuth: [] }],
    request: {
      params: bookingIdParamsSchema,
      body: {
        content: {
          'application/json': {
            schema: createPaymentSessionBodySchema,
          },
        },
      },
    },
    responses: {
      ...standardAuthResponses,
      409: { description: 'Hold expired or invalid payment state transition' },
      502: { description: 'Payment gateway unavailable' },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/payments',
    tags: ['Payments'],
    summary: 'List payment history for the authenticated customer (or tenant-scoped)',
    security: [{ bearerAuth: [] }],
    request: {
      query: listPaymentsQuerySchema,
    },
    responses: standardAuthResponses,
  });

  registry.registerPath({
    method: 'get',
    path: '/payments/{paymentId}',
    tags: ['Payments'],
    summary: 'Get payment details (tenant resolved via header)',
    security: [{ bearerAuth: [] }],
    request: {
      params: paymentIdParamsSchema,
    },
    responses: standardAuthResponses,
  });

  registry.registerPath({
    method: 'post',
    path: '/payments/{paymentId}/refund',
    tags: ['Payments'],
    summary: 'Initiate a full refund for a captured payment (TENANT_ADMIN)',
    security: [{ bearerAuth: [] }],
    request: {
      params: paymentIdParamsSchema,
      body: {
        content: {
          'application/json': {
            schema: refundPaymentBodySchema,
          },
        },
      },
    },
    responses: {
      ...standardAuthResponses,
      409: { description: 'Invalid payment state for refund' },
      502: { description: 'Gateway refund call failed (recoverable via sweep)' },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/tenants/{tenantId}/payments',
    tags: ['Payments'],
    summary: 'List payments within a tenant (TENANT_ADMIN)',
    security: [{ bearerAuth: [] }],
    request: {
      params: tenantIdParamsSchema,
      query: listPaymentsQuerySchema,
    },
    responses: standardAuthResponses,
  });

  registry.registerPath({
    method: 'get',
    path: '/tenants/{tenantId}/payments/{paymentId}',
    tags: ['Payments'],
    summary: 'Get payment details within a tenant',
    security: [{ bearerAuth: [] }],
    request: {
      params: tenantPaymentIdParamsSchema,
    },
    responses: standardAuthResponses,
  });

  registry.registerPath({
    method: 'post',
    path: '/tenants/{tenantId}/payments/{paymentId}/refund',
    tags: ['Payments'],
    summary: 'Initiate a full refund for a captured payment within a tenant (TENANT_ADMIN)',
    security: [{ bearerAuth: [] }],
    request: {
      params: tenantPaymentIdParamsSchema,
      body: {
        content: {
          'application/json': {
            schema: refundPaymentBodySchema,
          },
        },
      },
    },
    responses: {
      ...standardAuthResponses,
      409: { description: 'Invalid payment state for refund' },
      502: { description: 'Gateway refund call failed (recoverable via sweep)' },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/tenants/{tenantId}/reconciliations',
    tags: ['Payments'],
    summary: 'List late-payment reconciliation incidents for a tenant (TENANT_ADMIN)',
    security: [{ bearerAuth: [] }],
    request: {
      params: tenantIdParamsSchema,
      query: listReconciliationsQuerySchema,
    },
    responses: standardAuthResponses,
  });

  registry.registerPath({
    method: 'post',
    path: '/tenants/{tenantId}/reconciliations/{bookingId}/resolve',
    tags: ['Payments'],
    summary: 'Manually resolve a MANUAL_ACTION_REQUIRED reconciliation incident (TENANT_ADMIN)',
    security: [{ bearerAuth: [] }],
    request: {
      params: tenantBookingIdParamsSchema,
      body: {
        content: {
          'application/json': {
            schema: resolveReconciliationBodySchema,
          },
        },
      },
    },
    responses: {
      ...standardAuthResponses,
      409: { description: 'Reconciliation is not in MANUAL_ACTION_REQUIRED state' },
    },
  });
}
