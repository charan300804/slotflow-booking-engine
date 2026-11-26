import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { ApiError, apiFetch, apiFetchPaginated } from '../../lib/api';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Select,
  Spinner,
  formatMoney,
} from '../../components/Ui';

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

function getErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    return err.message;
  }
  return err instanceof Error ? err.message : 'Request failed';
}

export function PlatformAdminDashboard() {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [actionMessage, setActionMessage] = useState<{
    variant: 'success' | 'error';
    text: string;
  } | null>(null);

  const analyticsQuery = useQuery({
    queryKey: ['platform', 'analytics'],
    queryFn: () => apiFetch<PlatformAnalytics>('/api/v1/platform/analytics'),
  });

  const tenantsQuery = useQuery({
    queryKey: ['platform', 'tenants', statusFilter, searchQuery],
    queryFn: () => {
      const params = new URLSearchParams({ limit: '50' });
      if (statusFilter) params.set('status', statusFilter);
      if (searchQuery.trim()) params.set('q', searchQuery.trim());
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
    }) =>
      apiFetch(`/api/v1/platform/tenants/${tenantId}/status`, {
        method: 'PATCH',
        body: { status, reason },
      }),
    onSuccess: () => {
      setActionMessage({ variant: 'success', text: 'Tenant status updated.' });
      void queryClient.invalidateQueries({ queryKey: ['platform'] });
    },
    onError: (err) => setActionMessage({ variant: 'error', text: getErrorMessage(err) }),
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2.5">
          <ShieldCheck className="h-6 w-6 text-blue-700" aria-hidden="true" />
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Platform Super Admin
            </h1>
            <p className="text-sm text-slate-600">
              Global tenant directory, governance controls, and platform-wide GMV analytics.
            </p>
          </div>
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

      {actionMessage ? <Alert variant={actionMessage.variant}>{actionMessage.text}</Alert> : null}

      {/* Platform Analytics */}
      {analyticsQuery.isLoading ? (
        <div className="flex justify-center py-8">
          <Spinner size="lg" />
        </div>
      ) : analyticsQuery.error ? (
        <Alert variant="error">{getErrorMessage(analyticsQuery.error)}</Alert>
      ) : analyticsQuery.data ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardContent className="space-y-1">
              <p className="text-xs font-medium uppercase text-slate-500">Tenants</p>
              <p className="text-2xl font-bold text-slate-900">
                {analyticsQuery.data.tenantsByStatus.total}
              </p>
              <p className="text-xs text-slate-600">
                Active: {analyticsQuery.data.tenantsByStatus.ACTIVE} • Suspended:{' '}
                {analyticsQuery.data.tenantsByStatus.SUSPENDED}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="space-y-1">
              <p className="text-xs font-medium uppercase text-slate-500">Platform Bookings</p>
              <p className="text-2xl font-bold text-slate-900">
                {analyticsQuery.data.bookingsByStatus.total}
              </p>
              <p className="text-xs text-slate-600">
                Confirmed: {analyticsQuery.data.bookingsByStatus.CONFIRMED} • Refunded:{' '}
                {analyticsQuery.data.bookingsByStatus.REFUNDED}
              </p>
            </CardContent>
          </Card>

          {analyticsQuery.data.revenueByCurrency.map((rev) => (
            <Card key={rev.currency}>
              <CardContent className="space-y-1">
                <p className="text-xs font-medium uppercase text-slate-500">
                  Net GMV ({rev.currency})
                </p>
                <p className="text-2xl font-bold text-slate-900">
                  {formatMoney(rev.netRevenueMinor, rev.currency)}
                </p>
                <p className="text-xs text-slate-600">
                  Gross: {formatMoney(rev.grossRevenueMinor, rev.currency)} ({rev.capturedCount}{' '}
                  captured)
                </p>
              </CardContent>
            </Card>
          ))}
        </div>
      ) : null}

      {/* Tenant Directory */}
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <CardTitle>All Tenants</CardTitle>
          <div className="flex flex-wrap gap-2">
            <Input
              aria-label="Search tenants"
              placeholder="Search name or slug..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-52"
            />
            <Select
              aria-label="Filter tenant status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              options={[
                { value: '', label: 'All Statuses' },
                { value: 'ACTIVE', label: 'Active' },
                { value: 'SUSPENDED', label: 'Suspended' },
              ]}
              className="w-40"
            />
          </div>
        </CardHeader>
        <CardContent>
          {tenantsQuery.isLoading ? (
            <Spinner />
          ) : (tenantsQuery.data?.data.length ?? 0) === 0 ? (
            <p className="text-sm text-slate-500">No tenants match the current filter.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {tenantsQuery.data?.data.map((tenant) => {
                const nextStatus = tenant.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
                return (
                  <div
                    key={tenant._id}
                    className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-900">{tenant.name}</span>
                        <Badge variant={tenant.status === 'ACTIVE' ? 'success' : 'danger'}>
                          {tenant.status}
                        </Badge>
                        <Badge variant="neutral">{tenant.category}</Badge>
                      </div>
                      <p className="text-xs text-slate-500">
                        /{tenant.slug} • {tenant.timezone} • {tenant.currency}
                      </p>
                    </div>
                    <Button
                      variant={tenant.status === 'ACTIVE' ? 'danger' : 'secondary'}
                      size="sm"
                      loading={updateStatusMutation.isPending}
                      onClick={() =>
                        updateStatusMutation.mutate({
                          tenantId: tenant._id,
                          status: nextStatus,
                          reason:
                            nextStatus === 'SUSPENDED'
                              ? 'Suspended by platform administrator'
                              : 'Reactivated by platform administrator',
                        })
                      }
                    >
                      {tenant.status === 'ACTIVE' ? 'Suspend' : 'Activate'}
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
