import { Router } from 'express';
import { Types } from 'mongoose';
import { trusted } from '../../core/db';
import {
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from '../../core/errors';
import {
  asyncHandler,
  getRequestId,
  sendPaginated,
  sendSuccess,
  validateRequest,
} from '../../core/http';
import { setSlotClaimReaderPort } from '../availability/availability.ports';
import { ProviderProfileModel } from '../catalog/provider-profile.model';
import { requireAuth } from '../identity/auth.middleware';
import { requireTenantRole, resolveTenantFromParamsOrHeader } from '../tenants/tenant.middleware';
import { executeHoldTransaction } from './booking-hold.engine';
import { cancelBooking, createSlotClaimReaderPort, rescheduleBooking } from './booking.lifecycle';
import { BookingModel } from './booking.model';
import {
  type CancelBookingBody,
  type CreateBookingBody,
  type ListBookingsQuery,
  type RescheduleBookingBody,
  bookingIdParamsSchema,
  cancelBookingBodySchema,
  createBookingBodySchema,
  idempotencyKeySchema,
  listBookingsQuerySchema,
  registerBookingOpenApi,
  rescheduleBookingBodySchema,
  tenantBookingIdParamsSchema,
  tenantIdParamsSchema,
} from './booking.schema';

registerBookingOpenApi();
setSlotClaimReaderPort(createSlotClaimReaderPort());

function escapeRegex(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractValidatedIdempotencyKey(rawHeader: string | undefined): string {
  const parsed = idempotencyKeySchema.safeParse(rawHeader);
  if (!parsed.success) {
    throw new ValidationError('Missing or invalid Idempotency-Key header', [
      {
        field: 'headers.idempotency-key',
        issue: parsed.error.issues[0]?.message ?? 'Must be 8-128 characters',
      },
    ]);
  }
  return parsed.data;
}

function mountBookingRoutes(router: Router, scopedByTenantParam: boolean): void {
  const basePath = scopedByTenantParam ? '/:tenantId/bookings' : '/';
  const itemPath = scopedByTenantParam ? '/:tenantId/bookings/:bookingId' : '/:bookingId';
  const cancelPath = scopedByTenantParam
    ? '/:tenantId/bookings/:bookingId/cancel'
    : '/:bookingId/cancel';
  const reschedulePath = scopedByTenantParam
    ? '/:tenantId/bookings/:bookingId/reschedule'
    : '/:bookingId/reschedule';

  router.post(
    basePath,
    requireAuth,
    validateRequest({
      ...(scopedByTenantParam ? { params: tenantIdParamsSchema } : {}),
      body: createBookingBodySchema,
    }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('CUSTOMER', 'TENANT_ADMIN'),
    asyncHandler(async (req, res) => {
      if (!req.tenant || !req.tenantMembership) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }

      const idempotencyKey = extractValidatedIdempotencyKey(req.header('idempotency-key'));
      const body = req.body as CreateBookingBody;

      if (body.gateway && !req.tenant.paymentConfig.enabledGateways.includes(body.gateway)) {
        throw new ValidationError(`Gateway ${body.gateway} is not enabled for this tenant`, [
          { field: 'gateway', issue: 'Unsupported or disabled payment gateway for this tenant' },
        ]);
      }

      if (req.tenantMembership.role === 'CUSTOMER' && body.customerId !== undefined) {
        throw new ValidationError('Customers cannot specify customerId on booking creation', [
          { field: 'customerId', issue: 'Only TENANT_ADMIN may specify walk-in customerId' },
        ]);
      }

      const targetCustomerId = body.customerId
        ? new Types.ObjectId(body.customerId)
        : req.tenantMembership.userId;

      const result = await executeHoldTransaction({
        tenantId: req.tenant._id,
        providerId: new Types.ObjectId(body.providerId),
        serviceId: new Types.ObjectId(body.serviceId),
        customerId: targetCustomerId,
        createdByUserId: req.tenantMembership.userId,
        actorRole: req.tenantMembership.role as 'CUSTOMER' | 'TENANT_ADMIN',
        serviceStartUtc: new Date(body.serviceStartUtc),
        idempotencyKey,
        notes: body.notes,
        correlationId: getRequestId(req, res),
      });

      sendSuccess(
        res,
        {
          booking: result.booking,
          idempotentReplay: result.isIdempotentReplay,
        },
        result.isIdempotentReplay ? 200 : 201,
      );
    }),
  );

  router.get(
    basePath,
    requireAuth,
    validateRequest({
      ...(scopedByTenantParam ? { params: tenantIdParamsSchema } : {}),
      query: listBookingsQuerySchema,
    }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN', 'PROVIDER', 'CUSTOMER'),
    asyncHandler(async (req, res) => {
      if (!req.tenant || !req.tenantMembership) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }

      const query = req.query as unknown as ListBookingsQuery;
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
      } else if (query.providerId) {
        filter.providerId = new Types.ObjectId(query.providerId);
      }

      if (query.status) {
        filter.status = query.status;
      }

      if (query.fromUtc || query.toUtc) {
        const dateFilter: Record<string, Date> = {};
        if (query.fromUtc) dateFilter.$gte = new Date(query.fromUtc);
        if (query.toUtc) dateFilter.$lt = new Date(query.toUtc);
        filter.serviceStartUtc = trusted(dateFilter);
      }

      if (query.q && query.q.length > 0) {
        const regex = new RegExp(escapeRegex(query.q), 'i');
        filter.$or = trusted([
          { bookingCode: trusted({ $regex: regex }) },
          { 'customerSnapshot.fullName': trusted({ $regex: regex }) },
          { 'customerSnapshot.email': trusted({ $regex: regex }) },
          { 'serviceSnapshot.name': trusted({ $regex: regex }) },
          { 'providerSnapshot.displayName': trusted({ $regex: regex }) },
        ]);
      }

      const [items, total] = await Promise.all([
        BookingModel.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
        BookingModel.countDocuments(filter),
      ]);

      sendPaginated(res, items, { page, limit, total });
    }),
  );

  router.get(
    itemPath,
    requireAuth,
    validateRequest({
      params: scopedByTenantParam ? tenantBookingIdParamsSchema : bookingIdParamsSchema,
    }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('TENANT_ADMIN', 'PROVIDER', 'CUSTOMER'),
    asyncHandler(async (req, res) => {
      if (!req.tenant || !req.tenantMembership) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }

      const bookingId = new Types.ObjectId(String(req.params.bookingId));
      const booking = await BookingModel.findOne({
        _id: bookingId,
        tenantId: req.tenant._id,
      }).lean();

      if (!booking) {
        throw new NotFoundError('RESOURCE_NOT_FOUND', 'Booking not found');
      }

      if (
        req.tenantMembership.role === 'CUSTOMER' &&
        !booking.customerId.equals(req.tenantMembership.userId)
      ) {
        throw new ForbiddenError('FORBIDDEN', 'You do not have permission to view this booking');
      }

      if (req.tenantMembership.role === 'PROVIDER') {
        const provider = await ProviderProfileModel.findOne({
          tenantId: req.tenant._id,
          userId: req.tenantMembership.userId,
        })
          .select('_id')
          .lean();
        if (!provider || !booking.providerId.equals(provider._id)) {
          throw new ForbiddenError('FORBIDDEN', 'You do not have permission to view this booking');
        }
      }

      sendSuccess(res, { booking });
    }),
  );

  router.post(
    cancelPath,
    requireAuth,
    validateRequest({
      params: scopedByTenantParam ? tenantBookingIdParamsSchema : bookingIdParamsSchema,
      body: cancelBookingBodySchema,
    }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('CUSTOMER', 'TENANT_ADMIN'),
    asyncHandler(async (req, res) => {
      if (!req.tenant || !req.tenantMembership) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }

      const bookingId = new Types.ObjectId(String(req.params.bookingId));
      const body = req.body as CancelBookingBody;

      const result = await cancelBooking({
        tenantId: req.tenant._id,
        bookingId,
        actorUserId: req.tenantMembership.userId,
        actorRole: req.tenantMembership.role as 'CUSTOMER' | 'TENANT_ADMIN',
        reason: body.reason,
        issueRefund: body.issueRefund,
        cancellationWindowMinutes: req.tenant.bookingSettings.cancellationWindowMinutes,
        tenantName: req.tenant.name,
        correlationId: getRequestId(req, res),
      });

      sendSuccess(res, {
        booking: result.booking,
        refundEligible: result.refundEligible,
      });
    }),
  );

  router.post(
    reschedulePath,
    requireAuth,
    validateRequest({
      params: scopedByTenantParam ? tenantBookingIdParamsSchema : bookingIdParamsSchema,
      body: rescheduleBookingBodySchema,
    }),
    resolveTenantFromParamsOrHeader,
    requireTenantRole('CUSTOMER', 'PROVIDER', 'TENANT_ADMIN'),
    asyncHandler(async (req, res) => {
      if (!req.tenant || !req.tenantMembership) {
        throw new UnauthorizedError('AUTH_TOKEN_EXPIRED', 'Authentication required');
      }

      const bookingId = new Types.ObjectId(String(req.params.bookingId));
      const body = req.body as RescheduleBookingBody;

      const result = await rescheduleBooking({
        tenantId: req.tenant._id,
        bookingId,
        actorUserId: req.tenantMembership.userId,
        actorRole: req.tenantMembership.role,
        serviceStartUtc: new Date(body.serviceStartUtc),
        reason: body.reason,
        cancellationWindowMinutes: req.tenant.bookingSettings.cancellationWindowMinutes,
        tenantName: req.tenant.name,
        correlationId: getRequestId(req, res),
      });

      sendSuccess(res, {
        booking: result.booking,
      });
    }),
  );
}

export function createTenantBookingRouter(): Router {
  const router = Router();
  mountBookingRoutes(router, true);
  return router;
}

export function createBookingRouter(): Router {
  const router = Router();
  mountBookingRoutes(router, false);
  return router;
}

export const tenantBookingRouter = createTenantBookingRouter();
export const bookingRouter = createBookingRouter();
