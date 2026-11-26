import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, CreditCard, ExternalLink, XCircle } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Alert,
  Badge,
  type BadgeVariant,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Select,
  Spinner,
  formatMoney,
} from '../../components/Ui';
import { ApiError, apiFetch, apiFetchPaginated } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import {
  type BookingDto,
  type BookingStatus,
  type PaymentDto,
  type PaymentStatus,
} from './types';

function bookingBadgeVariant(status: BookingStatus): BadgeVariant {
  switch (status) {
    case 'CONFIRMED':
      return 'success';
    case 'PENDING_PAYMENT':
    case 'REFUND_PENDING':
      return 'warning';
    case 'CANCELLED':
    case 'EXPIRED':
    case 'PAYMENT_FAILED':
      return 'danger';
    case 'REFUNDED':
      return 'info';
    default:
      return 'neutral';
  }
}

function paymentBadgeVariant(status: PaymentStatus): BadgeVariant {
  switch (status) {
    case 'CAPTURED':
    case 'AUTHORIZED':
      return 'success';
    case 'CREATED':
    case 'PENDING':
    case 'REFUND_PENDING':
      return 'warning';
    case 'FAILED':
      return 'danger';
    case 'REFUNDED':
      return 'info';
    default:
      return 'neutral';
  }
}

export function CustomerDashboardPage() {
  const { memberships } = useAuth();
  const queryClient = useQueryClient();
  const activeMemberships = useMemo(
    () => memberships.filter((m) => m.status === 'ACTIVE'),
    [memberships],
  );

  const [selectedTenantId, setSelectedTenantId] = useState<string>('ALL');
  const [tab, setTab] = useState<'bookings' | 'payments'>('bookings');
  const [cancelError, setCancelError] = useState<string | null>(null);

  const targetMemberships = useMemo(() => {
    if (selectedTenantId === 'ALL') return activeMemberships;
    return activeMemberships.filter((m) => m.tenantId === selectedTenantId);
  }, [activeMemberships, selectedTenantId]);

  const tenantNameById = useMemo(() => {
    const map = new Map<string, { name: string; slug: string }>();
    for (const m of activeMemberships) {
      map.set(m.tenantId, { name: m.tenantName, slug: m.tenantSlug });
    }
    return map;
  }, [activeMemberships]);

  const bookingsQuery = useQuery({
    queryKey: ['bookings', 'customer', selectedTenantId, activeMemberships.map((m) => m.tenantId)],
    enabled: targetMemberships.length > 0,
    queryFn: async () => {
      const results = await Promise.all(
        targetMemberships.map((m) =>
          apiFetchPaginated<BookingDto>(`/api/v1/tenants/${m.tenantId}/bookings?limit=50`),
        ),
      );
      return results
        .flatMap((r) => r.data)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    },
  });

  const paymentsQuery = useQuery({
    queryKey: ['payments', 'customer', selectedTenantId, activeMemberships.map((m) => m.tenantId)],
    enabled: targetMemberships.length > 0,
    queryFn: async () => {
      const results = await Promise.all(
        targetMemberships.map((m) =>
          apiFetchPaginated<PaymentDto>('/api/v1/payments?limit=50', {
            tenantId: m.tenantId,
          }),
        ),
      );
      return results
        .flatMap((r) => r.data)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    },
  });

  const cancelMutation = useMutation({
    mutationFn: async ({ tenantId, bookingId }: { tenantId: string; bookingId: string }) => {
      setCancelError(null);
      return apiFetch<{ booking: BookingDto }>(
        `/api/v1/tenants/${tenantId}/bookings/${bookingId}/cancel`,
        {
          method: 'POST',
          body: { reason: 'Cancelled by customer from dashboard' },
        },
      );
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['bookings', 'customer'] });
      void queryClient.invalidateQueries({ queryKey: ['payments', 'customer'] });
    },
    onError: (err) => {
      setCancelError(err instanceof ApiError ? err.message : 'Unable to cancel booking.');
    },
  });

  const bookings = bookingsQuery.data ?? [];
  const payments = paymentsQuery.data ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">My Bookings &amp; Payments</h1>
          <p className="mt-1 text-sm text-slate-600">
            Track upcoming appointments, cancel eligible bookings, and review payment receipts.
          </p>
        </div>

        <div className="w-full sm:w-64">
          <Select
            label="Workspace Filter"
            value={selectedTenantId}
            onChange={(e) => setSelectedTenantId(e.target.value)}
            options={[
              { value: 'ALL', label: 'All Joined Workspaces' },
              ...activeMemberships.map((m) => ({
                value: m.tenantId,
                label: m.tenantName,
              })),
            ]}
          />
        </div>
      </div>

      <div className="flex gap-2 border-b border-slate-200 pb-2">
        <Button
          variant={tab === 'bookings' ? 'primary' : 'ghost'}
          size="sm"
          onClick={() => setTab('bookings')}
        >
          <CalendarClock className="h-4 w-4" aria-hidden="true" />
          <span>Bookings ({bookings.length})</span>
        </Button>
        <Button
          variant={tab === 'payments' ? 'primary' : 'ghost'}
          size="sm"
          onClick={() => setTab('payments')}
        >
          <CreditCard className="h-4 w-4" aria-hidden="true" />
          <span>Payment History ({payments.length})</span>
        </Button>
      </div>

      {cancelError ? (
        <Alert variant="error" title="Cancellation failed">
          {cancelError}
        </Alert>
      ) : null}

      {activeMemberships.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <CalendarClock className="h-10 w-10 text-slate-400" aria-hidden="true" />
            <h2 className="text-base font-semibold text-slate-900">No bookings yet</h2>
            <p className="max-w-md text-sm text-slate-600">
              Discover a business and book your first appointment to see it here.
            </p>
            <Link to="/discover">
              <Button>Discover Businesses</Button>
            </Link>
          </CardContent>
        </Card>
      ) : tab === 'bookings' ? (
        bookingsQuery.isLoading ? (
          <div className="flex justify-center py-14">
            <Spinner size="lg" />
          </div>
        ) : bookingsQuery.isError ? (
          <Alert variant="error" title="Failed to load bookings">
            {bookingsQuery.error instanceof ApiError
              ? bookingsQuery.error.message
              : 'Could not fetch your bookings.'}
          </Alert>
        ) : bookings.length === 0 ? (
          <Card>
            <CardContent className="py-12 text-center text-sm text-slate-600">
              No bookings found for the selected workspace.
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-3">
            {bookings.map((booking) => {
              const tenantInfo = tenantNameById.get(booking.tenantId);
              const canCancel =
                booking.status === 'PENDING_PAYMENT' || booking.status === 'CONFIRMED';

              return (
                <Card key={booking._id}>
                  <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <CardTitle className="text-base">{booking.serviceSnapshot.name}</CardTitle>
                      <Badge variant={bookingBadgeVariant(booking.status)}>{booking.status}</Badge>
                    </div>
                    <span className="font-mono text-xs text-slate-500">{booking.bookingCode}</span>
                  </CardHeader>
                  <CardContent className="flex flex-col justify-between gap-4 py-4 sm:flex-row sm:items-center">
                    <div className="space-y-1 text-sm text-slate-600">
                      <p>
                        Provider: <strong className="text-slate-900">{booking.providerSnapshot.displayName}</strong>
                        {tenantInfo ? (
                          <>
                            {' · '}
                            <Link
                              to={`/t/${tenantInfo.slug}`}
                              className="inline-flex items-center gap-1 text-blue-700 hover:underline"
                            >
                              <span>{tenantInfo.name}</span>
                              <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </Link>
                          </>
                        ) : null}
                      </p>
                      <p className="text-xs">
                        Starts: {new Date(booking.serviceStartUtc).toLocaleString()} ({booking.providerTimezone})
                      </p>
                      <p className="text-xs">
                        Duration: {booking.serviceSnapshot.durationMinutes} min · Total:{' '}
                        <strong>
                          {formatMoney(booking.pricing.totalMinor, booking.pricing.currency)}
                        </strong>
                      </p>
                    </div>

                    {canCancel ? (
                      <Button
                        variant="danger"
                        size="sm"
                        loading={
                          cancelMutation.isPending &&
                          cancelMutation.variables?.bookingId === booking._id
                        }
                        onClick={() =>
                          cancelMutation.mutate({
                            tenantId: booking.tenantId,
                            bookingId: booking._id,
                          })
                        }
                      >
                        <XCircle className="h-4 w-4" aria-hidden="true" />
                        <span>Cancel Booking</span>
                      </Button>
                    ) : null}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )
      ) : paymentsQuery.isLoading ? (
        <div className="flex justify-center py-14">
          <Spinner size="lg" />
        </div>
      ) : paymentsQuery.isError ? (
        <Alert variant="error" title="Failed to load payment history">
          {paymentsQuery.error instanceof ApiError
            ? paymentsQuery.error.message
            : 'Could not fetch payment records.'}
        </Alert>
      ) : payments.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-slate-600">
            No payment records found for the selected workspace.
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {payments.map((payment) => {
            const tenantInfo = tenantNameById.get(payment.tenantId);
            return (
              <Card key={payment._id}>
                <CardContent className="flex flex-col justify-between gap-3 p-5 sm:flex-row sm:items-center">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-900">
                        {formatMoney(payment.amountMinor, payment.currency)}
                      </span>
                      <Badge variant={paymentBadgeVariant(payment.status)}>{payment.status}</Badge>
                      <Badge variant="neutral">{payment.gateway}</Badge>
                    </div>
                    <p className="text-xs text-slate-600">
                      {tenantInfo ? `${tenantInfo.name} · ` : ''}
                      Created {new Date(payment.createdAt).toLocaleString()}
                    </p>
                    {payment.refundedAmountMinor > 0 ? (
                      <p className="text-xs text-blue-700">
                        Refunded: {formatMoney(payment.refundedAmountMinor, payment.currency)}
                      </p>
                    ) : null}
                  </div>
                  <div className="text-xs text-slate-500">
                    {payment.gatewayOrderId ? (
                      <div>Order: {payment.gatewayOrderId}</div>
                    ) : null}
                    {payment.gatewayPaymentIntentId ? (
                      <div>Intent: {payment.gatewayPaymentIntentId}</div>
                    ) : null}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
