import { type ClientSession, Types } from 'mongoose';
import { runInTransaction, trusted } from '../../core/db';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../core/errors';
import {
  SLOT_GRID_MS,
  formatLocalDisplay,
  getLocalDateRange,
  isAlignedTo15MinUtc,
} from '../../core/time';
import type { AuditActorRole } from '../audit/audit-log.model';
import { recordAudit } from '../audit/audit.service';
import { ProviderProfileModel } from '../catalog/provider-profile.model';
import { ServiceModel } from '../catalog/service.model';
import { TenantModel } from '../tenants/tenant.model';
import {
  type AvailabilityExceptionAttrs,
  AvailabilityExceptionModel,
} from './availability-exception.model';
import { type AvailabilityRuleAttrs, AvailabilityRuleModel } from './availability-rule.model';
import {
  computeWorkingIntervalsForDate,
  isWindowCoveredByIntervals,
  mergeUtcIntervals,
} from './availability.intervals';
import { type SlotClaimReaderPort, getSlotClaimReaderPort } from './availability.ports';
import {
  type CreateAvailabilityExceptionInput,
  type GetAvailabilityExceptionsQuery,
  MAX_AVAILABILITY_RANGE_MS,
  type PutAvailabilityRulesInput,
} from './availability.schema';

export interface GetAvailableSlotsInput {
  tenantId: Types.ObjectId;
  providerId: Types.ObjectId;
  serviceId: Types.ObjectId;
  fromUtc: Date;
  toUtc: Date;
  now?: Date;
  occupiedSlotStarts?: Set<number> | number[];
  slotClaimReader?: SlotClaimReaderPort;
}

export interface AvailableSlotDto {
  slotStartUtc: string;
  serviceEndUtc: string;
  localStartDisplay: string;
  localOffset: string;
}

export interface GetAvailableSlotsResult {
  providerTimezone: string;
  slots: AvailableSlotDto[];
}

export interface AssertWindowBookableInput {
  tenantId: Types.ObjectId;
  providerId: Types.ObjectId;
  serviceId: Types.ObjectId;
  serviceStartUtc: Date;
  effectiveStartUtc: Date;
  effectiveEndUtc: Date;
  providerTimezone?: string;
  minNoticeMinutes?: number;
  maxAdvanceBookingDays?: number;
  now?: Date;
  session: ClientSession;
}

export interface AvailabilityAuditContext {
  actorUserId: Types.ObjectId;
  actorRole: AuditActorRole;
  correlationId?: string;
}

function toOccupiedMsSet(input?: Set<number> | number[]): Set<number> {
  if (!input) return new Set<number>();
  return input instanceof Set ? new Set<number>(input) : new Set<number>(input);
}

function hasClaimCollision(
  effectiveStartMs: number,
  effectiveEndMs: number,
  occupiedMs: Set<number>,
): boolean {
  const firstSlotMs = Math.floor(effectiveStartMs / SLOT_GRID_MS) * SLOT_GRID_MS;
  const endBoundaryMs = Math.ceil(effectiveEndMs / SLOT_GRID_MS) * SLOT_GRID_MS;
  for (let t = firstSlotMs; t < endBoundaryMs; t += SLOT_GRID_MS) {
    if (occupiedMs.has(t)) {
      return true;
    }
  }
  return false;
}

export async function getAvailableSlots(
  input: GetAvailableSlotsInput,
): Promise<GetAvailableSlotsResult> {
  const { tenantId, providerId, serviceId, fromUtc, toUtc } = input;

  if (
    !(fromUtc instanceof Date) ||
    Number.isNaN(fromUtc.getTime()) ||
    !(toUtc instanceof Date) ||
    Number.isNaN(toUtc.getTime()) ||
    toUtc.getTime() <= fromUtc.getTime()
  ) {
    throw new ValidationError('Invalid availability query time range');
  }
  if (toUtc.getTime() - fromUtc.getTime() > MAX_AVAILABILITY_RANGE_MS) {
    throw new ValidationError('Availability query range cannot exceed 14 days');
  }

  const [tenant, provider, service] = await Promise.all([
    TenantModel.findById(tenantId).lean(),
    ProviderProfileModel.findOne({ _id: providerId, tenantId, isActive: true }).lean(),
    ServiceModel.findOne({ _id: serviceId, tenantId, isActive: true }).lean(),
  ]);

  if (!tenant) {
    throw new NotFoundError('TENANT_NOT_FOUND', 'Tenant workspace not found');
  }
  if (tenant.status !== 'ACTIVE') {
    throw new ForbiddenError('TENANT_SUSPENDED', 'Tenant workspace is currently suspended');
  }
  if (!provider) {
    throw new NotFoundError('RESOURCE_NOT_FOUND', 'Active provider profile not found');
  }
  if (!service) {
    throw new NotFoundError('RESOURCE_NOT_FOUND', 'Active service not found');
  }

  if (!provider.serviceIds.some((id) => id.equals(serviceId))) {
    return { providerTimezone: provider.timezone, slots: [] };
  }

  const now = input.now ?? new Date();
  const effectiveMinNoticeMinutes =
    service.minNoticeMinutes ?? tenant.bookingSettings.minNoticeMinutes;
  const effectiveMaxAdvanceDays =
    service.maxAdvanceBookingDays ?? tenant.bookingSettings.maxAdvanceBookingDays;

  const minBookableMs = now.getTime() + effectiveMinNoticeMinutes * 60_000;
  const maxBookableMs = now.getTime() + effectiveMaxAdvanceDays * 24 * 60 * 60_000;

  const localDates = getLocalDateRange(fromUtc, toUtc, provider.timezone, 1);
  const firstLocalDate = localDates[0]!;
  const lastLocalDate = localDates[localDates.length - 1]!;

  const [rules, exceptions] = await Promise.all([
    AvailabilityRuleModel.find({
      tenantId,
      providerId,
      isActive: true,
      $or: trusted([{ serviceId: null }, { serviceId }]),
    }).lean(),
    AvailabilityExceptionModel.find({
      tenantId,
      providerId,
      dateLocal: trusted({ $gte: firstLocalDate, $lte: lastLocalDate }),
    }).lean(),
  ]);

  const dailyIntervals = localDates.flatMap((dateLocal) =>
    computeWorkingIntervalsForDate(dateLocal, provider.timezone, rules, exceptions, serviceId),
  );
  const workingIntervals = mergeUtcIntervals(dailyIntervals);

  if (workingIntervals.length === 0) {
    return { providerTimezone: provider.timezone, slots: [] };
  }

  const occupiedMs = toOccupiedMsSet(input.occupiedSlotStarts);
  if (input.occupiedSlotStarts === undefined) {
    const claimReader = input.slotClaimReader ?? getSlotClaimReaderPort();
    if (claimReader) {
      const paddedStart = new Date(
        fromUtc.getTime() - service.beforeBufferMinutes * 60_000 - SLOT_GRID_MS,
      );
      const paddedEnd = new Date(
        toUtc.getTime() +
          (service.durationMinutes + service.afterBufferMinutes) * 60_000 +
          SLOT_GRID_MS,
      );
      const claims = await claimReader.findActiveClaimsInRange(
        tenantId,
        providerId,
        paddedStart,
        paddedEnd,
      );
      const nowMs = now.getTime();
      for (const claim of claims) {
        const isBlocking =
          claim.status === 'CONFIRMED' ||
          (claim.status === 'HELD' && claim.expiresAt != null && claim.expiresAt.getTime() > nowMs);
        if (isBlocking) {
          occupiedMs.add(claim.slotStartUtc.getTime());
        }
      }
    }
  }

  const firstCandidateMs = Math.ceil(fromUtc.getTime() / SLOT_GRID_MS) * SLOT_GRID_MS;
  const endLimitMs = toUtc.getTime();
  const beforeBufferMs = service.beforeBufferMinutes * 60_000;
  const durationMs = service.durationMinutes * 60_000;
  const afterBufferMs = service.afterBufferMinutes * 60_000;

  const slots: AvailableSlotDto[] = [];

  for (let t = firstCandidateMs; t < endLimitMs; t += SLOT_GRID_MS) {
    if (t < minBookableMs || t > maxBookableMs) {
      continue;
    }

    const effectiveStartMs = t - beforeBufferMs;
    const serviceEndMs = t + durationMs;
    const effectiveEndMs = serviceEndMs + afterBufferMs;

    if (
      !isWindowCoveredByIntervals(
        new Date(effectiveStartMs),
        new Date(effectiveEndMs),
        workingIntervals,
      )
    ) {
      continue;
    }

    if (hasClaimCollision(effectiveStartMs, effectiveEndMs, occupiedMs)) {
      continue;
    }

    const startDate = new Date(t);
    const { localStartDisplay, localOffset } = formatLocalDisplay(startDate, provider.timezone);
    slots.push({
      slotStartUtc: startDate.toISOString(),
      serviceEndUtc: new Date(serviceEndMs).toISOString(),
      localStartDisplay,
      localOffset,
    });
  }

  return {
    providerTimezone: provider.timezone,
    slots,
  };
}

export async function assertWindowBookableInTx(input: AssertWindowBookableInput): Promise<void> {
  const {
    tenantId,
    providerId,
    serviceId,
    serviceStartUtc,
    effectiveStartUtc,
    effectiveEndUtc,
    session,
  } = input;

  if (!isAlignedTo15MinUtc(serviceStartUtc)) {
    throw new ValidationError('serviceStartUtc must be aligned to a 15-minute UTC boundary');
  }

  let providerTimezone = input.providerTimezone;
  let minNoticeMinutes = input.minNoticeMinutes;
  let maxAdvanceBookingDays = input.maxAdvanceBookingDays;

  if (
    providerTimezone === undefined ||
    minNoticeMinutes === undefined ||
    maxAdvanceBookingDays === undefined
  ) {
    const tenant = await TenantModel.findById(tenantId).session(session).lean();
    const provider = await ProviderProfileModel.findOne({
      _id: providerId,
      tenantId,
      isActive: true,
    })
      .session(session)
      .lean();
    const service = await ServiceModel.findOne({ _id: serviceId, tenantId, isActive: true })
      .session(session)
      .lean();

    if (!tenant || tenant.status !== 'ACTIVE' || !provider || !service) {
      throw new ConflictError(
        'SLOT_NOT_AVAILABLE',
        'Provider, service, or tenant is not active for booking',
      );
    }
    if (!provider.serviceIds.some((id) => id.equals(serviceId))) {
      throw new ConflictError(
        'SLOT_NOT_AVAILABLE',
        'Provider is not configured to offer the requested service',
      );
    }
    providerTimezone = provider.timezone;
    minNoticeMinutes = service.minNoticeMinutes ?? tenant.bookingSettings.minNoticeMinutes;
    maxAdvanceBookingDays =
      service.maxAdvanceBookingDays ?? tenant.bookingSettings.maxAdvanceBookingDays;
  }

  const now = input.now ?? new Date();
  const minBookableMs = now.getTime() + minNoticeMinutes * 60_000;
  const maxBookableMs = now.getTime() + maxAdvanceBookingDays * 24 * 60 * 60_000;

  if (serviceStartUtc.getTime() < minBookableMs || serviceStartUtc.getTime() > maxBookableMs) {
    throw new ConflictError(
      'SLOT_NOT_AVAILABLE',
      'Requested slot is outside the allowed booking notice or advance horizon',
    );
  }

  const localDates = getLocalDateRange(effectiveStartUtc, effectiveEndUtc, providerTimezone, 1);
  const firstLocalDate = localDates[0]!;
  const lastLocalDate = localDates[localDates.length - 1]!;

  const rules = await AvailabilityRuleModel.find({
    tenantId,
    providerId,
    isActive: true,
    $or: trusted([{ serviceId: null }, { serviceId }]),
  })
    .session(session)
    .lean();
  const exceptions = await AvailabilityExceptionModel.find({
    tenantId,
    providerId,
    dateLocal: trusted({ $gte: firstLocalDate, $lte: lastLocalDate }),
  })
    .session(session)
    .lean();

  const dailyIntervals = localDates.flatMap((dateLocal) =>
    computeWorkingIntervalsForDate(dateLocal, providerTimezone, rules, exceptions, serviceId),
  );
  const workingIntervals = mergeUtcIntervals(dailyIntervals);

  if (!isWindowCoveredByIntervals(effectiveStartUtc, effectiveEndUtc, workingIntervals)) {
    throw new ConflictError(
      'SLOT_NOT_AVAILABLE',
      'Requested booking window is outside provider working availability',
    );
  }
}

export async function assertProviderOwnershipOrAdmin(
  tenantId: Types.ObjectId,
  providerId: Types.ObjectId,
  actorUserId: string,
  actorRole: string,
): Promise<void> {
  const provider = await ProviderProfileModel.findOne({ _id: providerId, tenantId }).lean();
  if (!provider) {
    throw new NotFoundError('RESOURCE_NOT_FOUND', 'Provider profile not found');
  }
  if (actorRole === 'PROVIDER' && !provider.userId.equals(actorUserId)) {
    throw new ForbiddenError('FORBIDDEN', 'Providers may only manage their own availability');
  }
}

export async function listAvailabilityRules(
  tenantId: Types.ObjectId,
  providerId: Types.ObjectId,
  serviceId?: string,
): Promise<AvailabilityRuleAttrs[]> {
  const filter: Record<string, unknown> = { tenantId, providerId };
  if (serviceId) {
    filter.serviceId = new Types.ObjectId(serviceId);
  }
  return AvailabilityRuleModel.find(filter).sort({ dayOfWeek: 1, serviceId: 1 }).lean();
}

export async function replaceAvailabilityRules(
  tenantId: Types.ObjectId,
  providerId: Types.ObjectId,
  input: PutAvailabilityRulesInput,
  auditCtx: AvailabilityAuditContext,
): Promise<AvailabilityRuleAttrs[]> {
  const scopeServiceId = input.serviceId ? new Types.ObjectId(input.serviceId) : null;

  return runInTransaction(async (session) => {
    if (scopeServiceId) {
      const service = await ServiceModel.findOne({ _id: scopeServiceId, tenantId })
        .session(session)
        .lean();
      if (!service) {
        throw new NotFoundError('RESOURCE_NOT_FOUND', 'Service not found in tenant');
      }
    }

    await AvailabilityRuleModel.deleteMany({
      tenantId,
      providerId,
      serviceId: scopeServiceId,
    }).session(session);

    const docsToInsert = input.rules.map((r) => ({
      tenantId,
      providerId,
      serviceId: scopeServiceId,
      dayOfWeek: r.dayOfWeek,
      isWorkingDay: r.isWorkingDay,
      workingWindows: r.workingWindows,
      breaks: r.breaks,
      effectiveFrom: r.effectiveFrom ?? null,
      effectiveTo: r.effectiveTo ?? null,
      isActive: r.isActive,
    }));

    const inserted =
      docsToInsert.length > 0
        ? await AvailabilityRuleModel.insertMany(docsToInsert, { session })
        : [];

    await recordAudit(
      {
        tenantId,
        actorUserId: auditCtx.actorUserId,
        actorRole: auditCtx.actorRole,
        action: 'AVAILABILITY_RULES_UPDATED',
        resourceType: 'AvailabilityRule',
        resourceId: providerId.toString(),
        correlationId: auditCtx.correlationId,
        metadata: {
          serviceId: scopeServiceId?.toString() ?? null,
          ruleCount: inserted.length,
        },
      },
      session,
    );

    return inserted.map((doc) => doc.toObject());
  });
}

export async function listAvailabilityExceptions(
  tenantId: Types.ObjectId,
  providerId: Types.ObjectId,
  query: GetAvailabilityExceptionsQuery,
): Promise<AvailabilityExceptionAttrs[]> {
  const filter: Record<string, unknown> = { tenantId, providerId };
  if (query.fromLocal || query.toLocal) {
    const dateRange: Record<string, string> = {};
    if (query.fromLocal) dateRange.$gte = query.fromLocal;
    if (query.toLocal) dateRange.$lte = query.toLocal;
    filter.dateLocal = trusted(dateRange);
  }
  return AvailabilityExceptionModel.find(filter).sort({ dateLocal: 1, createdAt: 1 }).lean();
}

export async function createAvailabilityException(
  tenantId: Types.ObjectId,
  providerId: Types.ObjectId,
  input: CreateAvailabilityExceptionInput,
  auditCtx: AvailabilityAuditContext,
): Promise<AvailabilityExceptionAttrs> {
  return runInTransaction(async (session) => {
    const [created] = await AvailabilityExceptionModel.create(
      [
        {
          tenantId,
          providerId,
          dateLocal: input.dateLocal,
          type: input.type,
          windows: input.windows,
          ...(input.reason ? { reason: input.reason } : {}),
          createdByUserId: auditCtx.actorUserId,
        },
      ],
      { session },
    );

    await recordAudit(
      {
        tenantId,
        actorUserId: auditCtx.actorUserId,
        actorRole: auditCtx.actorRole,
        action: 'AVAILABILITY_EXCEPTION_CREATED',
        resourceType: 'AvailabilityException',
        resourceId: created!._id.toString(),
        correlationId: auditCtx.correlationId,
        metadata: {
          providerId: providerId.toString(),
          dateLocal: input.dateLocal,
          type: input.type,
        },
      },
      session,
    );

    return created!.toObject();
  });
}

export async function deleteAvailabilityException(
  tenantId: Types.ObjectId,
  providerId: Types.ObjectId,
  exceptionId: Types.ObjectId,
  auditCtx: AvailabilityAuditContext,
): Promise<void> {
  await runInTransaction(async (session) => {
    const deleted = await AvailabilityExceptionModel.findOneAndDelete({
      _id: exceptionId,
      tenantId,
      providerId,
    })
      .session(session)
      .lean();

    if (!deleted) {
      throw new NotFoundError('RESOURCE_NOT_FOUND', 'Availability exception not found');
    }

    await recordAudit(
      {
        tenantId,
        actorUserId: auditCtx.actorUserId,
        actorRole: auditCtx.actorRole,
        action: 'AVAILABILITY_EXCEPTION_DELETED',
        resourceType: 'AvailabilityException',
        resourceId: exceptionId.toString(),
        correlationId: auditCtx.correlationId,
        metadata: {
          providerId: providerId.toString(),
          dateLocal: deleted.dateLocal,
          type: deleted.type,
        },
      },
      session,
    );
  });
}
