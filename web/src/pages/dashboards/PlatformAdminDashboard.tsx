import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, Building2, RefreshCw, ShieldCheck } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { ConfirmDialog, type ConfirmDialogPayload } from '../../components/ConfirmDialog';
import { useToast } from '../../components/Toast';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  Input,
  ResponsiveTableWrapper,
  Select,
  Skeleton,
  formatMoney,
} from '../../components/Ui';
import { ApiError, apiFetch, apiFetchPaginated } from '../../lib/api';
import { formatDateInZone } from '../../lib/format';
import { TENANT_CATEGORIES } from './admin/types';
import { getErrorMessage } from './admin/utils';

interface PlatformAnalytics {
  range: { fromUtc: string; toUtc: string };
  tenantsByStatus: {
    total: number;
    ACTIVE: number;
    SUSPENDED: number;
  };
  bookingsByStatus: {
    total: number;
    PENDING_PAYMENT: number;
    CONFIRMED: number;
    CANCELLED: number;
    EXPIRED: number;
    PAYMENT_FAILED: number;
    REFUND_PENDING: number;
    REFUNDED: number;
  };
  revenueByCurrency: Array<{
    currency: string;
    grossRevenueMinor: number;
    refundedAmountMinor: number;
    netRevenueMinor: number;
    capturedCount: number;
    refundCount: number;
  }>;
}

interface PlatformTenantItem {
  _id: string;
  name: string;
  slug: string;
  category: string;
  status: 'ACTIVE' | 'SUSPENDED';
  timezone: string;
  currency: string;
  createdAt: string;
}

interface ReadinessPayload {
  db: 'up' | 'down';
  redis: 'up' | 'fallback';
}

export function PlatformAdminDashboard() {
  const queryClient = useQueryClient();
  const toast = useToast();

  const [rangePreset, setRangePreset] = useState<'7d' | '30d' | '90d'>('30d');
  const [statusFilter, setStatusFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [page, setPage] = useState(1);

  const [pendingActionTenant, setPendingActionTenant] = useState<PlatformTenantItem | null>(
    null,
  );
  const [mutatingId, setMutatingId] = useState<string | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedQ(searchInput.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const rangeQs = useMemo(() => {
    const days = rangePreset === '7d' ? 7 : rangePreset === '90d' ? 90 : 30;
    const fromUtc = new Date(Date.now() - days * 86_400_000).toISOString();
    const toUtc = new Date().toISOString();
    return new URLSearchParams({ fromUtc, toUtc }).toString();
  }, [rangePreset]);

  const readinessQuery = useQuery({
    queryKey: ['platform', 'ready'],
    queryFn: async (): Promise<ReadinessPayload> => {
      try {
        return await apiFetch<ReadinessPayload>('/api/v1/ready', { skipAuth: true });
      } catch (err) {
        if (err instanceof ApiError && err.status === 503) {
          return { db: 'down', redis: 'fallback' };
        }
        throw err;
      }
    },
    staleTime: 10_000,
  });

  const analyticsQuery = useQuery({
    queryKey: ['platform', 'analytics', rangeQs],
    queryFn: () => apiFetch<PlatformAnalytics>(`/api/v1/platform/analytics?${rangeQs}`),
  });

  const tenantsQuery = useQuery({
    queryKey: ['platform', 'tenants', statusFilter, categoryFilter, debouncedQ, page],
    queryFn: () => {
      const params = new URLSearchParams({ page: String(page), limit: '20' });
      if (statusFilter) params.set('status', statusFilter);
      if (categoryFilter) params.set('category', categoryFilter);
      if (debouncedQ) params.set('q', debouncedQ);
      return apiFetchPaginated<PlatformTenantItem>(
        `/api/v1/platform/tenants?${params.toString()}`,
      );
    },
  });

  const updateStatusMutation = useMutation({
    mutationFn: ({
      tenantId,
      status,
      reason,
    }: {
      tenantId: string;
      status: 'ACTIVE' | 'SUSPENDED';
      reason: string;
    }) => {
      setMutatingId(tenantId);
      return apiFetch(`/api/v1/platform/tenants/${tenantId}/status`, {
        method: 'PATCH',
        body: { status, reason },
      });
    },
    onSuccess: (_data, vars) => {
      setPendingActionTenant(null);
      toast.success(
        vars.status === 'SUSPENDED' ? 'Tenant suspended.' : 'Tenant reactivated.',
      );
      void queryClient.invalidateQueries({ queryKey: ['platform'] });
    },
    onError: (err) => toast.error(getErrorMessage(err), 'Failed to update tenant status'),
    onSettled: () => setMutatingId(null),
  });

  const nextStatusForPending =
    pendingActionTenant?.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-50 text-[#0F766E]">
            <ShieldCheck className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
              Platform Super Admin
            </h1>
            <p className="text-sm text-slate-600">
              Global tenant directory, governance controls, system readiness, and GMV analytics.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1" role="group" aria-label="Analytics range">
            {(['7d', '30d', '90d'] as const).map((p) => (
              <Button
                key={p}
                variant={rangePreset === p ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => setRangePreset(p)}
              >
                {p}
              </Button>
            ))}
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void queryClient.invalidateQueries({ queryKey: ['platform'] })}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

      {/* System Readiness + Platform Analytics */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {/* System Readiness Card */}
        <Card>
          <CardContent className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-600">
                System Readiness
              </p>
              <Activity className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
            </div>
            {readinessQuery.isLoading ? (
              <Skeleton className="h-10 w-full" />
            ) : readinessQuery.error ? (
              <Badge variant="danger">Probe unreachable</Badge>
            ) : readinessQuery.data ? (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Badge variant={readinessQuery.data.db === 'up' ? 'success' : 'danger'}>
                  MongoDB: {readinessQuery.data.db.toUpperCase()}
                </Badge>
                <Badge variant={readinessQuery.data.redis === 'up' ? 'success' : 'warning'}>
                  Redis: {readinessQuery.data.redis.toUpperCase()}
                </Badge>
              </div>
            ) : null}
            <p className="text-xs text-slate-500">Live `/api/v1/ready` dependency status</p>
          </CardContent>
        </Card>

        {analyticsQuery.isLoading ? (
          Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-28 w-full rounded-xl" />
          ))
        ) : analyticsQuery.error ? (
          <div className="sm:col-span-3">
            <Alert variant="error">{getErrorMessage(analyticsQuery.error)}</Alert>
          </div>
        ) : analyticsQuery.data ? (
          <>
            <Card>
              <CardContent className="space-y-1">
                <p className="text-xs font-medium uppercase tracking-wide text-slate-600">
                  Tenants
                </p>
                <p className="font-display text-2xl font-bold text-slate-900 tabular-nums">
                  {analyticsQuery.data.tenantsByStatus.total}
                </p>
                <p className="text-xs text-slate-600 tabular-nums">
                  Active: {analyticsQuery.data.tenantsByStatus.ACTIVE} · Suspended:{' '}
                  {analyticsQuery.data.tenantsByStatus.SUSPENDED}
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="space-y-1">
                <p className="text-xs font-medium uppercase tracking-wide text-slate-600">
                  Platform Bookings ({rangePreset})
                </p>
                <p className="font-display text-2xl font-bold text-slate-900 tabular-nums">
                  {analyticsQuery.data.bookingsByStatus.total}
                </p>
                <p className="text-xs text-slate-600 tabular-nums">
                  Confirmed: {analyticsQuery.data.bookingsByStatus.CONFIRMED} · Refunded:{' '}
                  {analyticsQuery.data.bookingsByStatus.REFUNDED}
                </p>
              </CardContent>
            </Card>

            {analyticsQuery.data.revenueByCurrency.length > 0 ? (
              analyticsQuery.data.revenueByCurrency.map((rev) => (
                <Card key={rev.currency}>
                  <CardContent className="space-y-1">
                    <p className="text-xs font-medium uppercase tracking-wide text-slate-600">
                      Net GMV ({rev.currency})
                    </p>
                    <p className="font-display text-2xl font-bold text-slate-900 tabular-nums">
                      {formatMoney(rev.netRevenueMinor, rev.currency)}
                    </p>
                    <p className="text-xs text-slate-600 tabular-nums">
                      Gross: {formatMoney(rev.grossRevenueMinor, rev.currency)} ({rev.capturedCount}{' '}
                      captured)
                    </p>
                  </CardContent>
                </Card>
              ))
            ) : (
              <Card>
                <CardContent className="space-y-1">
                  <p className="text-xs font-medium uppercase tracking-wide text-slate-600">
                    Net GMV
                  </p>
                  <p className="font-display text-2xl font-bold text-slate-900 tabular-nums">
                    $0.00
                  </p>
                  <p className="text-xs text-slate-600">No captured payments in range</p>
                </CardContent>
              </Card>
            )}
          </>
        ) : null}
      </div>

      {/* Tenant Directory */}
      <Card>
        <CardHeader className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <CardTitle>All Tenants</CardTitle>
            <CardDescription>
              Search workspaces, filter by category or status, and enforce suspension controls.
            </CardDescription>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-3 lg:flex lg:items-center">
            <div className="w-full lg:w-56">
              <Input
                aria-label="Search tenants"
                placeholder="Search name or slug..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </div>
            <div className="w-full lg:w-44">
              <Select
                aria-label="Filter tenant category"
                value={categoryFilter}
                onChange={(e) => {
                  setCategoryFilter(e.target.value);
                  setPage(1);
                }}
                options={[{ value: '', label: 'All Categories' }, ...TENANT_CATEGORIES]}
              />
            </div>
            <div className="w-full lg:w-40">
              <Select
                aria-label="Filter tenant status"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                options={[
                  { value: '', label: 'All Statuses' },
                  { value: 'ACTIVE', label: 'Active' },
                  { value: 'SUSPENDED', label: 'Suspended' },
                ]}
              />
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {tenantsQuery.isLoading ? (
            <div className="space-y-2.5">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-14 w-full rounded-lg" />
              ))}
            </div>
          ) : tenantsQuery.error ? (
            <Alert variant="error">{getErrorMessage(tenantsQuery.error)}</Alert>
          ) : (tenantsQuery.data?.data.length ?? 0) === 0 ? (
            <EmptyState
              icon={<Building2 className="h-5 w-5" />}
              title="No tenants match your filters"
              description="Try clearing the search query or status filter."
            />
          ) : (
            <>
              <ResponsiveTableWrapper ariaLabel="Platform tenants directory">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs uppercase text-slate-600">
                      <th className="px-4 py-3">Business</th>
                      <th className="px-4 py-3">Category</th>
                      <th className="px-4 py-3">Locale</th>
                      <th className="px-4 py-3">Created</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Governance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {tenantsQuery.data?.data.map((tenant) => {
                      const rowBusy = mutatingId === tenant._id;
                      return (
                        <tr key={tenant._id} className="hover:bg-slate-50/60">
                          <td className="px-4 py-3">
                            <p className="font-semibold text-slate-900">{tenant.name}</p>
                            <p className="font-mono text-xs text-slate-500">/{tenant.slug}</p>
                          </td>
                          <td className="px-4 py-3">
                            <Badge variant="neutral">{tenant.category}</Badge>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-700">
                            <span className="font-mono">{tenant.timezone}</span> · {tenant.currency}
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-600 tabular-nums">
                            {formatDateInZone(tenant.createdAt, 'UTC')}
                          </td>
                          <td className="px-4 py-3">
                            <Badge variant={tenant.status === 'ACTIVE' ? 'success' : 'danger'}>
                              {tenant.status}
                            </Badge>
                          </td>
                          <td className="px-4 py-3 text-right">
                            <Button
                              variant={tenant.status === 'ACTIVE' ? 'danger' : 'secondary'}
                              size="sm"
                              loading={rowBusy && updateStatusMutation.isPending}
                              disabled={rowBusy}
                              onClick={() => setPendingActionTenant(tenant)}
                            >
                              {tenant.status === 'ACTIVE' ? 'Suspend' : 'Activate'}
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </ResponsiveTableWrapper>

              {tenantsQuery.data && tenantsQuery.data.meta.totalPages > 1 ? (
                <div className="flex items-center justify-between text-xs text-slate-600">
                  <span>
                    Page {tenantsQuery.data.meta.page} of {tenantsQuery.data.meta.totalPages} (
                    {tenantsQuery.data.meta.total} total)
                  </span>
                  <div className="flex gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                      Previous
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={page >= tenantsQuery.data.meta.totalPages}
                      onClick={() => setPage((p) => p + 1)}
                    >
                      Next
                    </Button>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>

      {/* Suspend / Activate ConfirmDialog */}
      <ConfirmDialog
        open={Boolean(pendingActionTenant)}
        onClose={() => setPendingActionTenant(null)}
        onConfirm={(payload: ConfirmDialogPayload) => {
          if (pendingActionTenant) {
            updateStatusMutation.mutate({
              tenantId: pendingActionTenant._id,
              status: nextStatusForPending,
              reason: payload.reason,
            });
          }
        }}
        loading={updateStatusMutation.isPending}
        title={
          pendingActionTenant
            ? `${
                nextStatusForPending === 'SUSPENDED' ? 'Suspend' : 'Reactivate'
              } ${pendingActionTenant.name}?`
            : 'Update tenant status?'
        }
        description={
          nextStatusForPending === 'SUSPENDED'
            ? 'Suspending a tenant immediately blocks public storefront access, new bookings, and tenant API operations.'
            : 'Reactivating restores public storefront visibility and booking capabilities.'
        }
        confirmLabel={
          nextStatusForPending === 'SUSPENDED' ? 'Suspend Tenant' : 'Activate Tenant'
        }
        variant={nextStatusForPending === 'SUSPENDED' ? 'danger' : 'primary'}
        showReason
        reasonLabel="Governance Reason"
        reasonPlaceholder="Enter audit reason (min 3 characters)..."
        reasonRequired
      />
    </div>
  );
}
