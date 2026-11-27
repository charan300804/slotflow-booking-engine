import { useQuery } from '@tanstack/react-query';
import { Calendar, Download, TrendingUp } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  ResponsiveTableWrapper,
  Select,
  Skeleton,
  formatMoney,
} from '../../../components/Ui';
import { apiFetch } from '../../../lib/api';
import { downloadCsv } from '../../../lib/format';
import type { ProviderItem, TenantAnalyticsOverview } from './types';
import { getErrorMessage } from './utils';

type RangePreset = '7d' | '30d' | '90d' | 'custom';
type ChartMetric = 'revenue' | 'bookings';

interface OverviewTabProps {
  tenantId: string;
  tenantSlug: string;
  defaultCurrency: string;
  providers: ProviderItem[];
}

function daysAgoIso(days: number): string {
  const d = new Date(Date.now() - days * 86_400_000);
  return d.toISOString();
}

function toDateInputValue(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function OverviewTab({
  tenantId,
  tenantSlug,
  defaultCurrency,
  providers,
}: OverviewTabProps) {
  const [preset, setPreset] = useState<RangePreset>('30d');
  const [customFrom, setCustomFrom] = useState(() =>
    toDateInputValue(new Date(Date.now() - 30 * 86_400_000)),
  );
  const [customTo, setCustomTo] = useState(() => toDateInputValue(new Date()));
  const [currencyFilter, setCurrencyFilter] = useState('');
  const [providerIdFilter, setProviderIdFilter] = useState('');
  const [chartMetric, setChartMetric] = useState<ChartMetric>('revenue');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const rangeParams = useMemo(() => {
    const params = new URLSearchParams();
    if (preset === 'custom') {
      if (customFrom) {
        params.set('fromUtc', new Date(`${customFrom}T00:00:00.000Z`).toISOString());
      }
      if (customTo) {
        params.set('toUtc', new Date(`${customTo}T23:59:59.999Z`).toISOString());
      }
    } else {
      const days = preset === '7d' ? 7 : preset === '90d' ? 90 : 30;
      params.set('fromUtc', daysAgoIso(days));
      params.set('toUtc', new Date().toISOString());
    }
    if (currencyFilter.trim()) {
      params.set('currency', currencyFilter.trim().toUpperCase());
    }
    if (providerIdFilter) {
      params.set('providerId', providerIdFilter);
    }
    return params.toString();
  }, [preset, customFrom, customTo, currencyFilter, providerIdFilter]);

  const analyticsQuery = useQuery({
    queryKey: ['admin', tenantId, 'analytics', rangeParams],
    enabled: Boolean(tenantId),
    queryFn: () =>
      apiFetch<TenantAnalyticsOverview>(
        `/api/v1/tenants/${tenantId}/analytics/overview?${rangeParams}`,
      ),
  });

  const data = analyticsQuery.data;

  const activeChartCurrency = useMemo(() => {
    if (currencyFilter.trim()) return currencyFilter.trim().toUpperCase();
    return data?.revenueByCurrency[0]?.currency ?? defaultCurrency ?? 'USD';
  }, [currencyFilter, data?.revenueByCurrency, defaultCurrency]);

  const chartSeries = useMemo(() => {
    if (!data) return [];
    return data.dailySeries.map((d) => {
      const rev = d.revenueByCurrency.find((r) => r.currency === activeChartCurrency);
      return {
        date: d.date,
        bookingsTotal: d.bookingsTotal,
        bookingsConfirmed: d.bookingsConfirmed,
        bookingsCancelled: d.bookingsCancelled,
        netRevenueMinor: rev?.netRevenueMinor ?? 0,
      };
    });
  }, [data, activeChartCurrency]);

  const maxChartValue = useMemo(() => {
    if (chartSeries.length === 0) return 1;
    if (chartMetric === 'revenue') {
      const maxRev = Math.max(...chartSeries.map((p) => Math.max(0, p.netRevenueMinor)), 0);
      return maxRev > 0 ? maxRev : 100;
    }
    const maxB = Math.max(...chartSeries.map((p) => p.bookingsTotal), 0);
    return maxB > 0 ? maxB : 1;
  }, [chartSeries, chartMetric]);

  const statusBreakdown = useMemo(() => {
    if (!data) return [];
    const total = Math.max(1, data.bookingsByStatus.total);
    return [
      {
        key: 'CONFIRMED',
        label: 'Confirmed',
        count: data.bookingsByStatus.CONFIRMED,
        pct: Math.round((data.bookingsByStatus.CONFIRMED / total) * 100),
        barClass: 'bg-emerald-600',
      },
      {
        key: 'PENDING_PAYMENT',
        label: 'Pending Payment',
        count: data.bookingsByStatus.PENDING_PAYMENT,
        pct: Math.round((data.bookingsByStatus.PENDING_PAYMENT / total) * 100),
        barClass: 'bg-amber-500',
      },
      {
        key: 'CANCELLED',
        label: 'Cancelled',
        count: data.bookingsByStatus.CANCELLED,
        pct: Math.round((data.bookingsByStatus.CANCELLED / total) * 100),
        barClass: 'bg-rose-500',
      },
      {
        key: 'EXPIRED',
        label: 'Expired Holds',
        count: data.bookingsByStatus.EXPIRED,
        pct: Math.round((data.bookingsByStatus.EXPIRED / total) * 100),
        barClass: 'bg-slate-400',
      },
      {
        key: 'REFUNDED',
        label: 'Refunded',
        count: data.bookingsByStatus.REFUNDED + data.bookingsByStatus.REFUND_PENDING,
        pct: Math.round(
          ((data.bookingsByStatus.REFUNDED + data.bookingsByStatus.REFUND_PENDING) / total) * 100,
        ),
        barClass: 'bg-teal-600',
      },
      {
        key: 'PAYMENT_FAILED',
        label: 'Payment Failed',
        count: data.bookingsByStatus.PAYMENT_FAILED,
        pct: Math.round((data.bookingsByStatus.PAYMENT_FAILED / total) * 100),
        barClass: 'bg-rose-700',
      },
    ];
  }, [data]);

  const handleExportDailyCsv = () => {
    if (!data) return;
    downloadCsv(
      `${tenantSlug}-analytics-daily.csv`,
      ['Date (UTC)', 'Total Bookings', 'Confirmed', 'Cancelled', 'Expired', 'Net Revenue'],
      data.dailySeries.map((d) => [
        d.date,
        d.bookingsTotal,
        d.bookingsConfirmed,
        d.bookingsCancelled,
        d.bookingsExpired,
        d.revenueByCurrency.length > 0
          ? d.revenueByCurrency.map((r) => formatMoney(r.netRevenueMinor, r.currency)).join('; ')
          : '0',
      ]),
    );
  };

  return (
    <div className="space-y-6">
      {/* Filter Bar */}
      <Card>
        <CardContent className="flex flex-col gap-3 py-4 lg:flex-row lg:items-end lg:justify-between">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Date range">
            {(
              [
                { id: '7d', label: 'Last 7 days' },
                { id: '30d', label: 'Last 30 days' },
                { id: '90d', label: 'Last 90 days' },
                { id: 'custom', label: 'Custom' },
              ] as const
            ).map((p) => (
              <Button
                key={p.id}
                variant={preset === p.id ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => setPreset(p.id)}
              >
                <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                {p.label}
              </Button>
            ))}
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-end">
            {preset === 'custom' ? (
              <>
                <div className="w-full sm:w-40">
                  <Input
                    label="From"
                    type="date"
                    value={customFrom}
                    onChange={(e) => setCustomFrom(e.target.value)}
                  />
                </div>
                <div className="w-full sm:w-40">
                  <Input
                    label="To"
                    type="date"
                    value={customTo}
                    onChange={(e) => setCustomTo(e.target.value)}
                  />
                </div>
              </>
            ) : null}

            <div className="w-full sm:w-48">
              <Select
                label="Provider"
                value={providerIdFilter}
                onChange={(e) => setProviderIdFilter(e.target.value)}
                options={[
                  { value: '', label: 'All Providers' },
                  ...providers.map((p) => ({ value: p._id, label: p.displayName })),
                ]}
              />
            </div>

            <div className="w-full sm:w-32">
              <Input
                label="Currency"
                placeholder={defaultCurrency}
                maxLength={3}
                value={currencyFilter}
                onChange={(e) => setCurrencyFilter(e.target.value.toUpperCase())}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {analyticsQuery.isLoading ? (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-28 w-full rounded-xl" />
            ))}
          </div>
          <Skeleton className="h-72 w-full rounded-xl" />
        </div>
      ) : analyticsQuery.error ? (
        <Alert variant="error">{getErrorMessage(analyticsQuery.error)}</Alert>
      ) : data ? (
        <>
          {/* KPI Cards */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {data.revenueByCurrency.length > 0 ? (
              data.revenueByCurrency.map((rev) => (
                <Card key={rev.currency}>
                  <CardContent className="space-y-1">
                    <p className="text-xs font-medium uppercase tracking-wide text-slate-600">
                      Net Revenue ({rev.currency})
                    </p>
                    <p className="font-display text-2xl font-bold text-slate-900 tabular-nums">
                      {formatMoney(rev.netRevenueMinor, rev.currency)}
                    </p>
                    <p className="text-xs text-slate-600 tabular-nums">
                      Gross: {formatMoney(rev.grossRevenueMinor, rev.currency)} · Refunded:{' '}
                      {formatMoney(rev.refundedAmountMinor, rev.currency)}
                    </p>
                  </CardContent>
                </Card>
              ))
            ) : (
              <Card>
                <CardContent className="space-y-1">
                  <p className="text-xs font-medium uppercase tracking-wide text-slate-600">
                    Net Revenue ({activeChartCurrency})
                  </p>
                  <p className="font-display text-2xl font-bold text-slate-900 tabular-nums">
                    {formatMoney(0, activeChartCurrency)}
                  </p>
                  <p className="text-xs text-slate-600">No captured payments in range</p>
                </CardContent>
              </Card>
            )}

            <Card>
              <CardContent className="space-y-1">
                <p className="text-xs font-medium uppercase tracking-wide text-slate-600">
                  Total Bookings
                </p>
                <p className="font-display text-2xl font-bold text-slate-900 tabular-nums">
                  {data.bookingsByStatus.total}
                </p>
                <p className="text-xs text-slate-600 tabular-nums">
                  Confirmed: {data.bookingsByStatus.CONFIRMED} · Pending:{' '}
                  {data.bookingsByStatus.PENDING_PAYMENT}
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="space-y-1">
                <p className="text-xs font-medium uppercase tracking-wide text-slate-600">
                  Conversion Rate
                </p>
                <p className="font-display text-2xl font-bold text-slate-900 tabular-nums">
                  {data.bookingsByStatus.total > 0
                    ? `${Math.round(
                        (data.bookingsByStatus.CONFIRMED / data.bookingsByStatus.total) * 100,
                      )}%`
                    : '0%'}
                </p>
                <p className="text-xs text-slate-600 tabular-nums">
                  {data.bookingsByStatus.CONFIRMED} of {data.bookingsByStatus.total} bookings
                  confirmed
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="space-y-1">
                <p className="text-xs font-medium uppercase tracking-wide text-slate-600">
                  Cancellations &amp; Expired
                </p>
                <p className="font-display text-2xl font-bold text-slate-900 tabular-nums">
                  {data.bookingsByStatus.CANCELLED + data.bookingsByStatus.EXPIRED}
                </p>
                <p className="text-xs text-slate-600 tabular-nums">
                  Cancelled: {data.bookingsByStatus.CANCELLED} · Expired:{' '}
                  {data.bookingsByStatus.EXPIRED}
                </p>
              </CardContent>
            </Card>
          </div>

          {/* Chart & Status Breakdown */}
          <div className="grid gap-6 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <TrendingUp className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                    <span>
                      {chartMetric === 'revenue'
                        ? `Daily Net Revenue (${activeChartCurrency})`
                        : 'Daily Bookings Volume'}
                    </span>
                  </CardTitle>
                  <CardDescription>
                    UTC daily trend across {chartSeries.length} day
                    {chartSeries.length === 1 ? '' : 's'}
                  </CardDescription>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    variant={chartMetric === 'revenue' ? 'primary' : 'secondary'}
                    size="sm"
                    onClick={() => setChartMetric('revenue')}
                  >
                    Revenue
                  </Button>
                  <Button
                    variant={chartMetric === 'bookings' ? 'primary' : 'secondary'}
                    size="sm"
                    onClick={() => setChartMetric('bookings')}
                  >
                    Bookings
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                {chartSeries.length === 0 ? (
                  <p className="py-12 text-center text-sm text-slate-500">
                    No activity recorded in this date range.
                  </p>
                ) : (
                  <div className="space-y-3">
                    <div className="relative h-56 w-full">
                      <svg
                        viewBox="0 0 640 200"
                        className="h-full w-full overflow-visible"
                        role="img"
                        aria-label={
                          chartMetric === 'revenue'
                            ? 'Daily net revenue bar chart'
                            : 'Daily bookings volume bar chart'
                        }
                      >
                        {[0, 0.25, 0.5, 0.75, 1].map((tick) => {
                          const y = 175 - tick * 150;
                          return (
                            <line
                              key={tick}
                              x1="0"
                              y1={y}
                              x2="640"
                              y2={y}
                              stroke="#E2E8F0"
                              strokeDasharray={tick === 0 ? undefined : '3 3'}
                            />
                          );
                        })}

                        {chartSeries.map((point, idx) => {
                          const slotWidth = 640 / chartSeries.length;
                          const barWidth = Math.max(4, Math.min(28, slotWidth * 0.65));
                          const x = idx * slotWidth + (slotWidth - barWidth) / 2;

                          if (chartMetric === 'revenue') {
                            const val = Math.max(0, point.netRevenueMinor);
                            const h = (val / maxChartValue) * 150;
                            const y = 175 - h;
                            return (
                              <g
                                key={point.date}
                                onMouseEnter={() => setHoveredIdx(idx)}
                                onMouseLeave={() => setHoveredIdx(null)}
                              >
                                <rect
                                  x={idx * slotWidth}
                                  y={15}
                                  width={slotWidth}
                                  height={160}
                                  fill="transparent"
                                />
                                <rect
                                  x={x}
                                  y={h > 0 ? y : 173}
                                  width={barWidth}
                                  height={h > 0 ? h : 2}
                                  rx={3}
                                  fill={hoveredIdx === idx ? '#115E59' : '#0F766E'}
                                />
                              </g>
                            );
                          }

                          const totalH = (point.bookingsTotal / maxChartValue) * 150;
                          const confirmedH = (point.bookingsConfirmed / maxChartValue) * 150;
                          return (
                            <g
                              key={point.date}
                              onMouseEnter={() => setHoveredIdx(idx)}
                              onMouseLeave={() => setHoveredIdx(null)}
                            >
                              <rect
                                x={idx * slotWidth}
                                y={15}
                                width={slotWidth}
                                height={160}
                                fill="transparent"
                              />
                              <rect
                                x={x}
                                y={totalH > 0 ? 175 - totalH : 173}
                                width={barWidth}
                                height={totalH > 0 ? totalH : 2}
                                rx={3}
                                fill="#CBD5E1"
                              />
                              {confirmedH > 0 ? (
                                <rect
                                  x={x}
                                  y={175 - confirmedH}
                                  width={barWidth}
                                  height={confirmedH}
                                  rx={3}
                                  fill={hoveredIdx === idx ? '#115E59' : '#0F766E'}
                                />
                              ) : null}
                            </g>
                          );
                        })}
                      </svg>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 text-xs text-slate-600">
                      <span className="font-mono">
                        {chartSeries[0]?.date} — {chartSeries[chartSeries.length - 1]?.date}
                      </span>
                      {hoveredIdx !== null && chartSeries[hoveredIdx] ? (
                        <span className="font-medium text-slate-900 tabular-nums">
                          {chartSeries[hoveredIdx].date}:{' '}
                          {formatMoney(
                            chartSeries[hoveredIdx].netRevenueMinor,
                            activeChartCurrency,
                          )}{' '}
                          · {chartSeries[hoveredIdx].bookingsConfirmed} confirmed /{' '}
                          {chartSeries[hoveredIdx].bookingsTotal} total
                        </span>
                      ) : chartMetric === 'bookings' ? (
                        <span className="flex items-center gap-3">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="h-2.5 w-2.5 rounded-xs bg-[#0F766E]" />
                            Confirmed
                          </span>
                          <span className="inline-flex items-center gap-1.5">
                            <span className="h-2.5 w-2.5 rounded-xs bg-slate-300" />
                            Total
                          </span>
                        </span>
                      ) : (
                        <span>Hover bars to inspect daily figures</span>
                      )}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Status Breakdown */}
            <Card>
              <CardHeader>
                <CardTitle>Booking Status Mix</CardTitle>
                <CardDescription>Distribution across selected range</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3.5">
                {statusBreakdown.map((item) => (
                  <div key={item.key} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-800">{item.label}</span>
                      <span className="font-mono text-slate-600 tabular-nums">
                        {item.count} ({item.pct}%)
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                      <div
                        className={`h-full rounded-full transition-all ${item.barClass}`}
                        style={{ width: `${Math.min(100, item.pct)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          </div>

          {/* Top Services & Providers */}
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Top Services</CardTitle>
              </CardHeader>
              <CardContent>
                {data.topServices.length === 0 ? (
                  <p className="text-sm text-slate-500">No service bookings in this range.</p>
                ) : (
                  <ResponsiveTableWrapper ariaLabel="Top services">
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50/70 text-xs uppercase text-slate-600">
                          <th className="px-4 py-2.5">Service</th>
                          <th className="px-4 py-2.5 text-right">Confirmed</th>
                          <th className="px-4 py-2.5 text-right">Revenue</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {data.topServices.map((s) => (
                          <tr key={`${s.serviceId}-${s.currency}`}>
                            <td className="px-4 py-2.5 font-medium text-slate-900">
                              {s.serviceName}
                            </td>
                            <td className="px-4 py-2.5 text-right text-slate-600 tabular-nums">
                              {s.confirmedCount} / {s.bookingCount}
                            </td>
                            <td className="px-4 py-2.5 text-right font-semibold text-slate-900 tabular-nums">
                              {formatMoney(s.revenueMinor, s.currency)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </ResponsiveTableWrapper>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Top Providers</CardTitle>
              </CardHeader>
              <CardContent>
                {data.topProviders.length === 0 ? (
                  <p className="text-sm text-slate-500">No provider bookings in this range.</p>
                ) : (
                  <ResponsiveTableWrapper ariaLabel="Top providers">
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50/70 text-xs uppercase text-slate-600">
                          <th className="px-4 py-2.5">Provider</th>
                          <th className="px-4 py-2.5 text-right">Confirmed</th>
                          <th className="px-4 py-2.5 text-right">Net Revenue</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {data.topProviders.map((p) => (
                          <tr key={`${p.providerId}-${p.currency}`}>
                            <td className="px-4 py-2.5 font-medium text-slate-900">
                              {p.providerName}
                            </td>
                            <td className="px-4 py-2.5 text-right text-slate-600 tabular-nums">
                              {p.confirmedCount} / {p.bookingCount}
                            </td>
                            <td className="px-4 py-2.5 text-right font-semibold text-slate-900 tabular-nums">
                              {formatMoney(p.netRevenueMinor, p.currency)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </ResponsiveTableWrapper>
                )}
              </CardContent>
            </Card>
          </div>

          {/* Daily Breakdown Table */}
          <Card>
            <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <CardTitle>Daily Breakdown</CardTitle>
                <CardDescription>Showing recent UTC daily totals in range</CardDescription>
              </div>
              <Button variant="secondary" size="sm" onClick={handleExportDailyCsv}>
                <Download className="h-4 w-4" aria-hidden="true" />
                Export CSV
              </Button>
            </CardHeader>
            <CardContent>
              <ResponsiveTableWrapper ariaLabel="Daily analytics breakdown">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs uppercase text-slate-600">
                      <th className="px-4 py-2.5">Date (UTC)</th>
                      <th className="px-4 py-2.5 text-right">Total</th>
                      <th className="px-4 py-2.5 text-right">Confirmed</th>
                      <th className="px-4 py-2.5 text-right">Cancelled</th>
                      <th className="px-4 py-2.5 text-right">Expired</th>
                      <th className="px-4 py-2.5 text-right">Net Revenue</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.dailySeries.slice(-14).map((d) => (
                      <tr key={d.date}>
                        <td className="px-4 py-2.5 font-mono text-xs font-medium text-slate-900">
                          {d.date}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums">{d.bookingsTotal}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums">
                          {d.bookingsConfirmed}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums">
                          {d.bookingsCancelled}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums">
                          {d.bookingsExpired}
                        </td>
                        <td className="px-4 py-2.5 text-right font-medium text-slate-900 tabular-nums">
                          {d.revenueByCurrency.length > 0
                            ? d.revenueByCurrency
                                .map((r) => formatMoney(r.netRevenueMinor, r.currency))
                                .join(', ')
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ResponsiveTableWrapper>
            </CardContent>
          </Card>
        </>
      ) : null}
    </div>
  );
}
