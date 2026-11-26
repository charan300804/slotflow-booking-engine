import { Router } from 'express';
import { Types } from 'mongoose';
import { trusted } from '../../core/db';
import { ForbiddenError, NotFoundError, UnauthorizedError } from '../../core/errors';
import {
  asyncHandler,
  getRequestId,
  sendPaginated,
  sendSuccess,
  validateRequest,
} from '../../core/http';
import { BookingModel } from '../booking/booking.model';
import { ProviderProfileModel } from '../catalog/provider-profile.model';
import { requireAuth } from '../identity/auth.middleware';
import { requireTenantRole, resolveTenantFromParamsOrHeader } from '../tenants/tenant.middleware';
import { PaymentModel } from './payment.model';
import {
  type CreatePaymentSessionBody,
  type ListPaymentsQuery,
  type ListReconciliationsQuery,
  type RefundPaymentBody,
  type ResolveReconciliationBody,
  bookingIdParamsSchema,
  createPaymentSessionBodySchema,
  listPaymentsQuerySchema,
  listReconciliationsQuerySchema,
  paymentIdParamsSchema,
  refundPaymentBodySchema,
  registerPaymentsOpenApi,
  resolveReconciliationBodySchema,
  tenantBookingIdParamsSchema,
  tenantIdParamsSchema,
  tenantPaymentIdParamsSchema,
} from './payments.schema';
import {
  createOrResumePaymentSession,
  initiateManualRefund,
  resolveReconciliation,
} from './payments.service';

registerPaymentsOpenApi();

export function createBookingPaymentSessionRouter(): Router {
  const router = Router();

  router.post(
    '/:bookingId/payment-session',
    requireAuth,
    validateRequest({
      params: bookingIdParamsSchema,
      body: createPaymentSessionBodySchema,
    }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('CUSTOMER', 'TENANT_ADMIN'),
    asyncHandler(async (req, res) => {
      if (!req.tenant || !req.tenantMembership) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }

      const bookingId = new Types.ObjectId(String(req.params.bookingId));
      const body = req.body as CreatePaymentSessionBody;

      const result = await createOrResumePaymentSession({
        tenantId: req.tenant._id,
        bookingId,
        actorUserId: req.tenantMembership.userId,
        actorRole: req.tenantMembership.role as 'CUSTOMER' | 'TENANT_ADMIN',
        requestedGateway: body.gateway,
        enabledGateways: req.tenant.paymentConfig.enabledGateways,
        defaultGateway: req.tenant.paymentConfig.defaultGateway,
      });

      sendSuccess(res, {
        booking: result.booking,
        payment: result.payment,
        paymentSession: result.paymentSession,
      });
    }),
  );

  return router;
}

function mountPaymentItemAndRefundRoutes(router: Router, scopedByTenantParam: boolean): void {
  const listPath = scopedByTenantParam ? '/:tenantId/payments' : '/';
  const itemPath = scopedByTenantParam ? '/:tenantId/payments/:paymentId' : '/:paymentId';
  const refundPath = scopedByTenantParam
    ? '/:tenantId/payments/:paymentId/refund'
    : '/:paymentId/refund';

  router.get(
    listPath,
    requireAuth,
    validateRequest({
      ...(scopedByTenantParam ? { params: tenantIdParamsSchema } : {}),
      query: listPaymentsQuerySchema,
    }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole(
      ...(scopedByTenantParam
        ? (['TENANT_ADMIN'] as const)
        : (['TENANT_ADMIN', 'PROVIDER', 'CUSTOMER'] as const)),
    ),
    asyncHandler(async (req, res) => {
      if (!req.tenant || !req.tenantMembership) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }

      const query = req.query as unknown as ListPaymentsQuery;
      const page = query.page ?? 1;
      const limit = query.limit ?? 20;
      const skip = (page - 1) * limit;

      const filter: Record<string, unknown> = {
        tenantId: req.tenant._id,
      };

      if (req.tenantMembership.role === 'CUSTOMER') {
        filter.customerId = req.tenantMembership.userId;
      } else if (req.tenantMembership.role === 'PROVIDER') {
        const provider = await ProviderProfileModel.findOne({
          tenantId: req.tenant._id,
          userId: req.tenantMembership.userId,
        })
          .select('_id')
          .lean();
        if (!provider) {
          sendPaginated(res, [], { page, limit, total: 0 });
          return;
        }
        filter.providerId = provider._id;
      }

      if (query.status) filter.status = query.status;
      if (query.gateway) filter.gateway = query.gateway;
      if (query.bookingId) filter.bookingId = new Types.ObjectId(query.bookingId);
      if (query.reconciliationStatus) filter.reconciliationStatus = query.reconciliationStatus;

      const [items, total] = await Promise.all([
        PaymentModel.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
        PaymentModel.countDocuments(filter),
      ]);

      sendPaginated(res, items, { page, limit, total });
    }),
  );

  router.get(
    itemPath,
    requireAuth,
    validateRequest({
      params: scopedByTenantParam ? tenantPaymentIdParamsSchema : paymentIdParamsSchema,
    }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN', 'PROVIDER', 'CUSTOMER'),
    asyncHandler(async (req, res) => {
      if (!req.tenant || !req.tenantMembership) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }

      const paymentId = new Types.ObjectId(String(req.params.paymentId));
      const payment = await PaymentModel.findOne({
        _id: paymentId,
        tenantId: req.tenant._id,
      }).lean();

      if (!payment) {
        throw new NotFoundError('RESOURCE_NOT_FOUND', 'Payment not found');
      }

      if (
        req.tenantMembership.role === 'CUSTOMER' &&
        !payment.customerId.equals(req.tenantMembership.userId)
      ) {
        throw new ForbiddenError('FORBIDDEN', 'You do not have permission to view this payment');
      }

      if (req.tenantMembership.role === 'PROVIDER') {
        const provider = await ProviderProfileModel.findOne({
          tenantId: req.tenant._id,
          userId: req.tenantMembership.userId,
        })
          .select('_id')
          .lean();
        if (!provider || !payment.providerId.equals(provider._id)) {
          throw new ForbiddenError('FORBIDDEN', 'You do not have permission to view this payment');
        }
      }

      sendSuccess(res, { payment });
    }),
  );

  router.post(
    refundPath,
    requireAuth,
    validateRequest({
      params: scopedByTenantParam ? tenantPaymentIdParamsSchema : paymentIdParamsSchema,
      body: refundPaymentBodySchema,
    }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN'),
    asyncHandler(async (req, res) => {
      if (!req.tenant || !req.tenantMembership) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }

      const paymentId = new Types.ObjectId(String(req.params.paymentId));
      const body = req.body as RefundPaymentBody;
      const idempotencyKey = req.header('idempotency-key')?.trim() || undefined;

      const payment = await initiateManualRefund({
        tenantId: req.tenant._id,
        paymentId,
        actorUserId: req.tenantMembership.userId,
        reason: body.reason,
        amountMinor: body.amountMinor,
        idempotencyKey,
        correlationId: getRequestId(req, res),
      });

      sendSuccess(res, { payment });
    }),
  );
}

export function createPaymentsRouter(): Router {
  const router = Router();
  mountPaymentItemAndRefundRoutes(router, false);
  return router;
}

export function createTenantPaymentsRouter(): Router {
  const router = Router();
  mountPaymentItemAndRefundRoutes(router, true);

  router.get(
    '/:tenantId/reconciliations',
    requireAuth,
    validateRequest({
      params: tenantIdParamsSchema,
      query: listReconciliationsQuerySchema,
    }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN'),
    asyncHandler(async (req, res) => {
      if (!req.tenant) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }

      const query = req.query as unknown as ListReconciliationsQuery;
      const page = query.page ?? 1;
      const limit = query.limit ?? 20;
      const skip = (page - 1) * limit;

      const filter: Record<string, unknown> = {
        tenantId: req.tenant._id,
        'reconciliation.status': query.status ?? trusted({ $ne: 'NONE' }),
      };

      const [items, total] = await Promise.all([
        BookingModel.find(filter).sort({ updatedAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
        BookingModel.countDocuments(filter),
      ]);

      sendPaginated(res, items, { page, limit, total });
    }),
  );

  router.post(
    '/:tenantId/reconciliations/:bookingId/resolve',
    requireAuth,
    validateRequest({
      params: tenantBookingIdParamsSchema,
      body: resolveReconciliationBodySchema,
    }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN'),
    asyncHandler(async (req, res) => {
      if (!req.tenant || !req.tenantMembership) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }

      const bookingId = new Types.ObjectId(String(req.params.bookingId));
      const body = req.body as ResolveReconciliationBody;

      const booking = await resolveReconciliation({
        tenantId: req.tenant._id,
        bookingId,
        actorUserId: req.tenantMembership.userId,
        resolutionNotes: body.resolutionNotes,
        correlationId: getRequestId(req, res),
      });

      sendSuccess(res, { booking });
    }),
  );

  return router;
}

export const bookingPaymentSessionRouter = createBookingPaymentSessionRouter();
export const paymentsRouter = createPaymentsRouter();
export const tenantPaymentsRouter = createTenantPaymentsRouter();
