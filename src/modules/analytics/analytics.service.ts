import { type PipelineStage, Types } from 'mongoose';
import { trusted } from '../../core/db';
import { NotFoundError, ValidationError } from '../../core/errors';
import { BOOKING_STATUSES, BookingModel, type BookingStatus } from '../booking/booking.model';
import { PaymentModel } from '../payments/payment.model';
import { TENANT_STATUSES, TenantModel, type TenantStatus } from '../tenants/tenant.model';
import type {
  BookingStatusCounts,
  CurrencyRevenueMetric,
  DailyAnalyticsPoint,
  PlatformAnalyticsQuery,
  PlatformAnalyticsResponse,
  TenantAnalyticsOverviewResponse,
  TenantAnalyticsQuery,
  TenantStatusCounts,
  TopProviderMetric,
  TopServiceMetric,
} from './analytics.schema';

const MAX_RANGE_DAYS = 366;
const DEFAULT_RANGE_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

interface ResolvedUtcRange {
  from: Date;
  to: Date;
}

function resolveUtcRange(query: {
  fromUtc?: string;
  toUtc?: string;
  from?: string;
  to?: string;
}): ResolvedUtcRange {
  const rawFrom = query.fromUtc ?? query.from;
  const rawTo = query.toUtc ?? query.to;

  const to = rawTo ? new Date(rawTo) : new Date();
  if (Number.isNaN(to.getTime())) {
    throw new ValidationError('Invalid toUtc date', [
      { field: 'query.toUtc', issue: 'Must be a valid ISO-8601 date-time string' },
    ]);
  }

  const from = rawFrom
    ? new Date(rawFrom)
    : new Date(to.getTime() - DEFAULT_RANGE_DAYS * MS_PER_DAY);
  if (Number.isNaN(from.getTime())) {
    throw new ValidationError('Invalid fromUtc date', [
      { field: 'query.fromUtc', issue: 'Must be a valid ISO-8601 date-time string' },
    ]);
  }

  if (from.getTime() >= to.getTime()) {
    throw new ValidationError('fromUtc must be strictly earlier than toUtc', [
      { field: 'query.fromUtc', issue: 'Must be before toUtc' },
    ]);
  }

  if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * MS_PER_DAY) {
    throw new ValidationError(`Date range cannot exceed ${MAX_RANGE_DAYS} days`, [
      { field: 'query.toUtc', issue: `Range exceeds ${MAX_RANGE_DAYS} days` },
    ]);
  }

  return { from, to };
}

function createEmptyBookingStatusCounts(): BookingStatusCounts {
  return {
    total: 0,
    PENDING_PAYMENT: 0,
    CONFIRMED: 0,
    CANCELLED: 0,
    EXPIRED: 0,
    PAYMENT_FAILED: 0,
    REFUND_PENDING: 0,
    REFUNDED: 0,
  };
}

function buildBookingStatusCounts(
  rows: Array<{ _id: BookingStatus; count: number }>,
): BookingStatusCounts {
  const counts = createEmptyBookingStatusCounts();
  for (const row of rows) {
    if (BOOKING_STATUSES.includes(row._id)) {
      counts[row._id] = row.count;
      counts.total += row.count;
    }
  }
  return counts;
}

function createEmptyTenantStatusCounts(): TenantStatusCounts {
  return {
    total: 0,
    ACTIVE: 0,
    SUSPENDED: 0,
  };
}

function buildTenantStatusCounts(
  rows: Array<{ _id: TenantStatus; count: number }>,
): TenantStatusCounts {
  const counts = createEmptyTenantStatusCounts();
  for (const row of rows) {
    if (TENANT_STATUSES.includes(row._id)) {
      counts[row._id] = row.count;
      counts.total += row.count;
    }
  }
  return counts;
}

function mergeCurrencyRevenue(
  capturedRows: Array<{ _id: string; grossRevenueMinor: number; capturedCount: number }>,
  refundRows: Array<{ _id: string; refundedAmountMinor: number; refundCount: number }>,
): CurrencyRevenueMetric[] {
  const map = new Map<string, CurrencyRevenueMetric>();

  for (const row of capturedRows) {
    map.set(row._id, {
      currency: row._id,
      grossRevenueMinor: row.grossRevenueMinor,
      refundedAmountMinor: 0,
      netRevenueMinor: row.grossRevenueMinor,
      capturedCount: row.capturedCount,
      refundCount: 0,
    });
  }

  for (const row of refundRows) {
    const existing = map.get(row._id);
    if (existing) {
      existing.refundedAmountMinor = row.refundedAmountMinor;
      existing.netRevenueMinor = existing.grossRevenueMinor - row.refundedAmountMinor;
      existing.refundCount = row.refundCount;
    } else {
      map.set(row._id, {
        currency: row._id,
        grossRevenueMinor: 0,
        refundedAmountMinor: row.refundedAmountMinor,
        netRevenueMinor: -row.refundedAmountMinor,
        capturedCount: 0,
        refundCount: row.refundCount,
      });
    }
  }

  return Array.from(map.values()).sort((a, b) => a.currency.localeCompare(b.currency));
}

function enumerateUtcDates(from: Date, to: Date): string[] {
  const dates: string[] = [];
  const cursor = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  const endDayMs = Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate());
  const inclusiveEndMs =
    to.getUTCHours() === 0 &&
    to.getUTCMinutes() === 0 &&
    to.getUTCSeconds() === 0 &&
    to.getUTCMilliseconds() === 0
      ? endDayMs - MS_PER_DAY
      : endDayMs;

  while (cursor.getTime() <= inclusiveEndMs) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

interface BookingFacetResult {
  byStatus: Array<{ _id: BookingStatus; count: number }>;
  topServices: Array<{
    _id: { serviceId: Types.ObjectId; currency: string };
    serviceName: string;
    bookingCount: number;
    confirmedCount: number;
    revenueMinor: number;
  }>;
  topProviders: Array<{
    _id: { providerId: Types.ObjectId; currency: string };
    providerName: string;
    bookingCount: number;
    confirmedCount: number;
    revenueMinor: number;
  }>;
  dailyBookings: Array<{
    _id: string;
    bookingsTotal: number;
    bookingsConfirmed: number;
    bookingsCancelled: number;
    bookingsExpired: number;
  }>;
}

interface PaymentCapturedFacetResult {
  byCurrency: Array<{ _id: string; grossRevenueMinor: number; capturedCount: number }>;
  byProvider: Array<{
    _id: { providerId: Types.ObjectId; currency: string };
    grossRevenueMinor: number;
    capturedCount: number;
  }>;
  daily: Array<{
    _id: { date: string; currency: string };
    grossRevenueMinor: number;
    capturedCount: number;
  }>;
}

interface PaymentRefundedFacetResult {
  byCurrency: Array<{ _id: string; refundedAmountMinor: number; refundCount: number }>;
  byProvider: Array<{
    _id: { providerId: Types.ObjectId; currency: string };
    refundedAmountMinor: number;
    refundCount: number;
  }>;
  daily: Array<{
    _id: { date: string; currency: string };
    refundedAmountMinor: number;
    refundCount: number;
  }>;
}

export async function getTenantAnalyticsOverview(
  tenantId: Types.ObjectId,
  query: TenantAnalyticsQuery,
): Promise<TenantAnalyticsOverviewResponse> {
  const { from, to } = resolveUtcRange(query);

  const tenant = await TenantModel.findById(tenantId).select('_id').lean();
  if (!tenant) {
    throw new NotFoundError('TENANT_NOT_FOUND', 'Tenant workspace not found');
  }

  const topLimit = query.topLimit ?? 10;
  const providerObjectId = query.providerId ? new Types.ObjectId(query.providerId) : undefined;
  const currencyFilter = query.currency;

  const bookingMatch = trusted({
    tenantId,
    ...(providerObjectId ? { providerId: providerObjectId } : {}),
    ...(currencyFilter ? { 'pricing.currency': currencyFilter } : {}),
    createdAt: { $gte: from, $lt: to },
  });

  const bookingPipeline: PipelineStage[] = [
    { $match: bookingMatch },
    {
      $facet: trusted({
        byStatus: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
        topServices: [
          {
            $group: {
              _id: { serviceId: '$serviceId', currency: '$pricing.currency' },
              serviceName: { $first: '$serviceSnapshot.name' },
              bookingCount: { $sum: 1 },
              confirmedCount: { $sum: { $cond: [{ $ne: ['$confirmedAt', null] }, 1, 0] } },
              revenueMinor: {
                $sum: { $cond: [{ $ne: ['$confirmedAt', null] }, '$pricing.totalMinor', 0] },
              },
            },
          },
          { $sort: { revenueMinor: -1, bookingCount: -1 } },
          { $limit: topLimit },
        ],
        topProviders: [
          {
            $group: {
              _id: { providerId: '$providerId', currency: '$pricing.currency' },
              providerName: { $first: '$providerSnapshot.displayName' },
              bookingCount: { $sum: 1 },
              confirmedCount: { $sum: { $cond: [{ $ne: ['$confirmedAt', null] }, 1, 0] } },
              revenueMinor: {
                $sum: { $cond: [{ $ne: ['$confirmedAt', null] }, '$pricing.totalMinor', 0] },
              },
            },
          },
          { $sort: { revenueMinor: -1, bookingCount: -1 } },
          { $limit: topLimit },
        ],
        dailyBookings: [
          {
            $group: {
              _id: { $dateToString: { date: '$createdAt', format: '%Y-%m-%d', timezone: 'UTC' } },
              bookingsTotal: { $sum: 1 },
              bookingsConfirmed: { $sum: { $cond: [{ $ne: ['$confirmedAt', null] }, 1, 0] } },
              bookingsCancelled: {
                $sum: { $cond: [{ $eq: ['$status', 'CANCELLED'] }, 1, 0] },
              },
              bookingsExpired: { $sum: { $cond: [{ $eq: ['$status', 'EXPIRED'] }, 1, 0] } },
            },
          },
          { $sort: { _id: 1 } },
        ],
      }),
    },
  ];

  const capturedMatch = trusted({
    tenantId,
    ...(providerObjectId ? { providerId: providerObjectId } : {}),
    ...(currencyFilter ? { currency: currencyFilter } : {}),
    status: { $in: ['CAPTURED', 'REFUND_PENDING', 'REFUNDED'] },
    reconciliationStatus: 'NONE',
    capturedAt: { $gte: from, $lt: to },
  });

  const capturedPipeline: PipelineStage[] = [
    { $match: capturedMatch },
    {
      $facet: trusted({
        byCurrency: [
          {
            $group: {
              _id: '$currency',
              grossRevenueMinor: { $sum: '$amountMinor' },
              capturedCount: { $sum: 1 },
            },
          },
        ],
        byProvider: [
          {
            $group: {
              _id: { providerId: '$providerId', currency: '$currency' },
              grossRevenueMinor: { $sum: '$amountMinor' },
              capturedCount: { $sum: 1 },
            },
          },
        ],
        daily: [
          {
            $group: {
              _id: {
                date: {
                  $dateToString: { date: '$capturedAt', format: '%Y-%m-%d', timezone: 'UTC' },
                },
                currency: '$currency',
              },
              grossRevenueMinor: { $sum: '$amountMinor' },
              capturedCount: { $sum: 1 },
            },
          },
        ],
      }),
    },
  ];

  const refundedMatch = trusted({
    tenantId,
    ...(providerObjectId ? { providerId: providerObjectId } : {}),
    ...(currencyFilter ? { currency: currencyFilter } : {}),
    status: 'REFUNDED',
    refundedAt: { $gte: from, $lt: to },
  });

  const refundedPipeline: PipelineStage[] = [
    { $match: refundedMatch },
    {
      $facet: trusted({
        byCurrency: [
          {
            $group: {
              _id: '$currency',
              refundedAmountMinor: { $sum: '$refundedAmountMinor' },
              refundCount: { $sum: 1 },
            },
          },
        ],
        byProvider: [
          {
            $group: {
              _id: { providerId: '$providerId', currency: '$currency' },
              refundedAmountMinor: { $sum: '$refundedAmountMinor' },
              refundCount: { $sum: 1 },
            },
          },
        ],
        daily: [
          {
            $group: {
              _id: {
                date: {
                  $dateToString: { date: '$refundedAt', format: '%Y-%m-%d', timezone: 'UTC' },
                },
                currency: '$currency',
              },
              refundedAmountMinor: { $sum: '$refundedAmountMinor' },
              refundCount: { $sum: 1 },
            },
          },
        ],
      }),
    },
  ];

  const [bookingFacets, capturedFacets, refundedFacets] = await Promise.all([
    BookingModel.aggregate<BookingFacetResult>(bookingPipeline).allowDiskUse(false),
    PaymentModel.aggregate<PaymentCapturedFacetResult>(capturedPipeline).allowDiskUse(false),
    PaymentModel.aggregate<PaymentRefundedFacetResult>(refundedPipeline).allowDiskUse(false),
  ]);

  const bookingData = bookingFacets[0] ?? {
    byStatus: [],
    topServices: [],
    topProviders: [],
    dailyBookings: [],
  };
  const capturedData = capturedFacets[0] ?? { byCurrency: [], byProvider: [], daily: [] };
  const refundedData = refundedFacets[0] ?? { byCurrency: [], byProvider: [], daily: [] };

  const revenueByCurrency = mergeCurrencyRevenue(capturedData.byCurrency, refundedData.byCurrency);
  const bookingsByStatus = buildBookingStatusCounts(bookingData.byStatus);

  const topServices: TopServiceMetric[] = bookingData.topServices.map((row) => ({
    serviceId: row._id.serviceId.toString(),
    serviceName: row.serviceName,
    currency: row._id.currency,
    bookingCount: row.bookingCount,
    confirmedCount: row.confirmedCount,
    revenueMinor: row.revenueMinor,
  }));

  const providerCapturedMap = new Map<string, number>();
  for (const row of capturedData.byProvider) {
    providerCapturedMap.set(
      `${row._id.providerId.toString()}:${row._id.currency}`,
      row.grossRevenueMinor,
    );
  }

  const providerRefundMap = new Map<string, number>();
  for (const row of refundedData.byProvider) {
    providerRefundMap.set(
      `${row._id.providerId.toString()}:${row._id.currency}`,
      row.refundedAmountMinor,
    );
  }

  const topProviders: TopProviderMetric[] = bookingData.topProviders
    .map((row) => {
      const pid = row._id.providerId.toString();
      const key = `${pid}:${row._id.currency}`;
      const grossRevenueMinor = providerCapturedMap.get(key) ?? 0;
      const refundedAmountMinor = providerRefundMap.get(key) ?? 0;
      return {
        providerId: pid,
        providerName: row.providerName,
        currency: row._id.currency,
        bookingCount: row.bookingCount,
        confirmedCount: row.confirmedCount,
        grossRevenueMinor,
        refundedAmountMinor,
        netRevenueMinor: grossRevenueMinor - refundedAmountMinor,
      };
    })
    .sort((a, b) => b.netRevenueMinor - a.netRevenueMinor || b.bookingCount - a.bookingCount);

  const dailyBookingMap = new Map(bookingData.dailyBookings.map((row) => [row._id, row]));

  const dailyCapturedMap = new Map<
    string,
    Array<{ _id: string; grossRevenueMinor: number; capturedCount: number }>
  >();
  for (const row of capturedData.daily) {
    const list = dailyCapturedMap.get(row._id.date) ?? [];
    list.push({
      _id: row._id.currency,
      grossRevenueMinor: row.grossRevenueMinor,
      capturedCount: row.capturedCount,
    });
    dailyCapturedMap.set(row._id.date, list);
  }

  const dailyRefundedMap = new Map<
    string,
    Array<{ _id: string; refundedAmountMinor: number; refundCount: number }>
  >();
  for (const row of refundedData.daily) {
    const list = dailyRefundedMap.get(row._id.date) ?? [];
    list.push({
      _id: row._id.currency,
      refundedAmountMinor: row.refundedAmountMinor,
      refundCount: row.refundCount,
    });
    dailyRefundedMap.set(row._id.date, list);
  }

  const dailySeries: DailyAnalyticsPoint[] = enumerateUtcDates(from, to).map((date) => {
    const bookingDay = dailyBookingMap.get(date);
    return {
      date,
      bookingsTotal: bookingDay?.bookingsTotal ?? 0,
      bookingsConfirmed: bookingDay?.bookingsConfirmed ?? 0,
      bookingsCancelled: bookingDay?.bookingsCancelled ?? 0,
      bookingsExpired: bookingDay?.bookingsExpired ?? 0,
      revenueByCurrency: mergeCurrencyRevenue(
        dailyCapturedMap.get(date) ?? [],
        dailyRefundedMap.get(date) ?? [],
      ),
    };
  });

  return {
    tenantId: tenantId.toString(),
    range: {
      fromUtc: from.toISOString(),
      toUtc: to.toISOString(),
    },
    revenueByCurrency,
    bookingsByStatus,
    topServices,
    topProviders,
    dailySeries,
  };
}

export async function getPlatformAnalytics(
  query: PlatformAnalyticsQuery,
): Promise<PlatformAnalyticsResponse> {
  const { from, to } = resolveUtcRange(query);
  const currencyFilter = query.currency;

  const [tenantRows, bookingRows, capturedRows, refundedRows] = await Promise.all([
    TenantModel.aggregate<{ _id: TenantStatus; count: number }>([
      { $group: trusted({ _id: '$status', count: { $sum: 1 } }) },
    ]).allowDiskUse(false),
    BookingModel.aggregate<{ _id: BookingStatus; count: number }>([
      {
        $match: trusted({
          ...(currencyFilter ? { 'pricing.currency': currencyFilter } : {}),
          createdAt: { $gte: from, $lt: to },
        }),
      },
      { $group: trusted({ _id: '$status', count: { $sum: 1 } }) },
    ]).allowDiskUse(false),
    PaymentModel.aggregate<{ _id: string; grossRevenueMinor: number; capturedCount: number }>([
      {
        $match: trusted({
          ...(currencyFilter ? { currency: currencyFilter } : {}),
          status: { $in: ['CAPTURED', 'REFUND_PENDING', 'REFUNDED'] },
          reconciliationStatus: 'NONE',
          capturedAt: { $gte: from, $lt: to },
        }),
      },
      {
        $group: trusted({
          _id: '$currency',
          grossRevenueMinor: { $sum: '$amountMinor' },
          capturedCount: { $sum: 1 },
        }),
      },
    ]).allowDiskUse(false),
    PaymentModel.aggregate<{ _id: string; refundedAmountMinor: number; refundCount: number }>([
      {
        $match: trusted({
          ...(currencyFilter ? { currency: currencyFilter } : {}),
          status: 'REFUNDED',
          refundedAt: { $gte: from, $lt: to },
        }),
      },
      {
        $group: trusted({
          _id: '$currency',
          refundedAmountMinor: { $sum: '$refundedAmountMinor' },
          refundCount: { $sum: 1 },
        }),
      },
    ]).allowDiskUse(false),
  ]);

  return {
    range: {
      fromUtc: from.toISOString(),
      toUtc: to.toISOString(),
    },
    tenantsByStatus: buildTenantStatusCounts(tenantRows),
    bookingsByStatus: buildBookingStatusCounts(bookingRows),
    revenueByCurrency: mergeCurrencyRevenue(capturedRows, refundedRows),
  };
}
