import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, Download, Eye, RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  BookingDetailDrawer,
  RescheduleBookingDrawer,
} from '../../../components/BookingDrawers';
import { ConfirmDialog, type ConfirmDialogPayload } from '../../../components/ConfirmDialog';
import { useToast } from '../../../components/Toast';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Drawer,
  EmptyState,
  Input,
  ResponsiveTableWrapper,
  Select,
  Skeleton,
  Textarea,
  formatMoney,
} from '../../../components/Ui';
import { apiFetch, apiFetchPaginated } from '../../../lib/api';
import {
  downloadCsv,
  formatDateInZone,
  formatTimeInZone,
  getLocalDateKeyInZone,
} from '../../../lib/format';
import {
  BOOKING_STATUS_OPTIONS,
  type BookingItem,
  type ProviderItem,
  type ServiceItem,
  type TenantMemberItem,
} from './types';
import { getErrorMessage, newIdempotencyKey, statusBadgeVariant } from './utils';

interface BookingsTabProps {
  tenantId: string;
  tenantSlug: string;
  tenantTimezone: string;
  services: ServiceItem[];
  providers: ProviderItem[];
}

interface WalkinAvailabilityResponse {
  providerTimezone: string;
  slots: Array<{
    slotStartUtc: string;
    serviceEndUtc: string;
    localStartDisplay: string;
    localOffset: string;
  }>;
}

export function BookingsTab({
  tenantId,
  tenantSlug,
  tenantTimezone,
  services,
  providers,
}: BookingsTabProps) {
  const queryClient = useQueryClient();
  const toast = useToast();

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [providerFilter, setProviderFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [page, setPage] = useState(1);

  const [detailBooking, setDetailBooking] = useState<BookingItem | null>(null);
  const [rescheduleBooking, setRescheduleBooking] = useState<BookingItem | null>(null);
  const [cancellingBooking, setCancellingBooking] = useState<BookingItem | null>(null);
  const [mutatingId, setMutatingId] = useState<string | null>(null);

  // Debounce search query
  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedQ(searchInput.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const bookingsQuery = useQuery({
    queryKey: [
      'admin',
      tenantId,
      'bookings',
      debouncedQ,
      statusFilter,
      providerFilter,
      fromDate,
      toDate,
      page,
    ],
    enabled: Boolean(tenantId),
    queryFn: () => {
      const params = new URLSearchParams({ page: String(page), limit: '20' });
      if (debouncedQ) params.set('q', debouncedQ);
      if (statusFilter) params.set('status', statusFilter);
      if (providerFilter) params.set('providerId', providerFilter);
      if (fromDate) params.set('fromUtc', new Date(`${fromDate}T00:00:00.000Z`).toISOString());
      if (toDate) params.set('toUtc', new Date(`${toDate}T23:59:59.999Z`).toISOString());
      return apiFetchPaginated<BookingItem>(
        `/api/v1/tenants/${tenantId}/bookings?${params.toString()}`,
      );
    },
  });

  const cancelMutation = useMutation({
    mutationFn: ({
      bookingId,
      reason,
      issueRefund,
    }: {
      bookingId: string;
      reason: string;
      issueRefund: boolean;
    }) => {
      setMutatingId(bookingId);
      return apiFetch(`/api/v1/tenants/${tenantId}/bookings/${bookingId}/cancel`, {
        method: 'POST',
        body: {
          reason: reason || 'Cancelled by tenant administrator',
          issueRefund,
        },
      });
    },
    onSuccess: () => {
      setCancellingBooking(null);
      toast.success('Booking cancelled.');
      void queryClient.invalidateQueries({ queryKey: ['admin', tenantId] });
    },
    onError: (err) => toast.error(getErrorMessage(err), 'Failed to cancel booking'),
    onSettled: () => setMutatingId(null),
  });

  // Walk-in Booking Modal State
  const [walkinOpen, setWalkinOpen] = useState(false);
  const activeServices = useMemo(() => services.filter((s) => s.isActive), [services]);
  const activeProviders = useMemo(() => providers.filter((p) => p.isActive), [providers]);

  const [walkinServiceId, setWalkinServiceId] = useState('');
  const [walkinProviderId, setWalkinProviderId] = useState('');
  const [walkinDate, setWalkinDate] = useState(() =>
    getLocalDateKeyInZone(new Date(), tenantTimezone),
  );
  const [walkinSlotUtc, setWalkinSlotUtc] = useState('');
  const [walkinCustomerId, setWalkinCustomerId] = useState('');
  const [walkinNotes, setWalkinNotes] = useState('');
  const [walkinError, setWalkinError] = useState<string | null>(null);

  const membersForWalkinQuery = useQuery({
    queryKey: ['admin', tenantId, 'members', 'walkin-customers'],
    enabled: walkinOpen && Boolean(tenantId),
    queryFn: () =>
      apiFetchPaginated<TenantMemberItem>(
        `/api/v1/tenants/${tenantId}/members?status=ACTIVE&limit=100`,
      ),
  });

  const eligibleProvidersForService = useMemo(() => {
    if (!walkinServiceId) return activeProviders;
    return activeProviders.filter((p) => p.serviceIds.includes(walkinServiceId));
  }, [activeProviders, walkinServiceId]);

  useEffect(() => {
    if (walkinOpen) {
      const firstSvc = activeServices[0]?._id ?? '';
      setWalkinServiceId(firstSvc);
      const firstProv =
        activeProviders.find((p) => !firstSvc || p.serviceIds.includes(firstSvc))?._id ?? '';
      setWalkinProviderId(firstProv);
      setWalkinDate(getLocalDateKeyInZone(new Date(), tenantTimezone));
      setWalkinSlotUtc('');
      setWalkinCustomerId('');
      setWalkinNotes('');
      setWalkinError(null);
    }
  }, [walkinOpen, activeServices, activeProviders, tenantTimezone]);

  const selectedWalkinProvider = useMemo(
    () => activeProviders.find((p) => p._id === walkinProviderId) ?? null,
    [activeProviders, walkinProviderId],
  );
  const walkinZone = selectedWalkinProvider?.timezone || tenantTimezone || 'UTC';

  const walkinSlotsQuery = useQuery({
    queryKey: [
      'walkin-availability',
      tenantSlug,
      walkinProviderId,
      walkinServiceId,
      walkinDate,
    ],
    enabled: Boolean(walkinOpen && tenantSlug && walkinProviderId && walkinServiceId && walkinDate),
    queryFn: () => {
      const baseMs = Date.parse(`${walkinDate}T00:00:00.000Z`);
      const fromUtc = new Date(baseMs - 14 * 3_600_000).toISOString();
      const toUtc = new Date(baseMs + 38 * 3_600_000).toISOString();
      const params = new URLSearchParams({
        providerId: walkinProviderId,
        serviceId: walkinServiceId,
        fromUtc,
        toUtc,
      });
      return apiFetch<WalkinAvailabilityResponse>(
        `/api/v1/t/${tenantSlug}/availability?${params.toString()}`,
      );
    },
  });

  const walkinDaySlots = useMemo(() => {
    const raw = walkinSlotsQuery.data?.slots ?? [];
    const tz = walkinSlotsQuery.data?.providerTimezone || walkinZone;
    return raw.filter((s) => getLocalDateKeyInZone(s.slotStartUtc, tz) === walkinDate);
  }, [walkinSlotsQuery.data, walkinZone, walkinDate]);

  const createWalkinMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ booking: BookingItem }>(`/api/v1/tenants/${tenantId}/bookings`, {
        method: 'POST',
        idempotencyKey: newIdempotencyKey('walkin'),
        body: {
          providerId: walkinProviderId,
          serviceId: walkinServiceId,
          serviceStartUtc: walkinSlotUtc,
          ...(walkinCustomerId ? { customerId: walkinCustomerId } : {}),
          ...(walkinNotes.trim() ? { notes: walkinNotes.trim() } : {}),
        },
      }),
    onSuccess: (res) => {
      toast.success(`Walk-in hold created (${res.booking.bookingCode}).`);
      setWalkinOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['admin', tenantId] });
    },
    onError: (err) => {
      const msg = getErrorMessage(err);
      setWalkinError(msg);
      toast.error(msg, 'Walk-in booking failed');
    },
  });

  const handleWalkinSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!walkinSlotUtc) {
      setWalkinError('Please select an available time slot.');
      return;
    }
    setWalkinError(null);
    createWalkinMutation.mutate();
  };

  const handleExportCsv = () => {
    const items = bookingsQuery.data?.data ?? [];
    downloadCsv(
      `${tenantSlug}-bookings-page-${page}.csv`,
      [
        'Booking Code',
        'Status',
        'Service',
        'Provider',
        'Customer Name',
        'Customer Email',
        'Start (Local)',
        'End (Local)',
        'Timezone',
        'Total',
        'Refunded',
        'Currency',
      ],
      items.map((b) => {
        const tz = b.providerTimezone || tenantTimezone;
        return [
          b.bookingCode,
          b.status,
          b.serviceSnapshot.name,
          b.providerSnapshot.displayName,
          b.customerSnapshot.fullName,
          b.customerSnapshot.email,
          `${formatDateInZone(b.serviceStartUtc, tz)} ${formatTimeInZone(b.serviceStartUtc, tz)}`,
          formatTimeInZone(b.serviceEndUtc, tz),
          tz,
          formatMoney(b.pricing.totalMinor, b.pricing.currency),
          formatMoney(b.pricing.refundedMinor, b.pricing.currency),
          b.pricing.currency,
        ];
      }),
    );
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle>Bookings</CardTitle>
            <CardDescription>
              Search, inspect, reschedule, cancel, or create walk-in appointments.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={(bookingsQuery.data?.data.length ?? 0) === 0}
              onClick={handleExportCsv}
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Export CSV
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                void queryClient.invalidateQueries({
                  queryKey: ['admin', tenantId, 'bookings'],
                })
              }
              aria-label="Refresh bookings"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
            </Button>
            <Button size="sm" onClick={() => setWalkinOpen(true)}>
              <CalendarPlus className="h-4 w-4" aria-hidden="true" />
              Walk-in Booking
            </Button>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {/* Filters */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <Input
              label="Search"
              placeholder="Code, customer, service..."
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
            <Select
              label="Status"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              options={BOOKING_STATUS_OPTIONS}
            />
            <Select
              label="Provider"
              value={providerFilter}
              onChange={(e) => {
                setProviderFilter(e.target.value);
                setPage(1);
              }}
              options={[
                { value: '', label: 'All Providers' },
                ...providers.map((p) => ({ value: p._id, label: p.displayName })),
              ]}
            />
            <Input
              label="From Date (UTC)"
              type="date"
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setPage(1);
              }}
            />
            <Input
              label="To Date (UTC)"
              type="date"
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setPage(1);
              }}
            />
          </div>

          {bookingsQuery.isLoading ? (
            <div className="space-y-2.5">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-14 w-full rounded-lg" />
              ))}
            </div>
          ) : bookingsQuery.error ? (
            <Alert variant="error">{getErrorMessage(bookingsQuery.error)}</Alert>
          ) : (bookingsQuery.data?.data.length ?? 0) === 0 ? (
            <EmptyState
              icon={<CalendarPlus className="h-5 w-5" />}
              title="No bookings found"
              description="No bookings match the current search or date filter."
              action={
                <Button size="sm" onClick={() => setWalkinOpen(true)}>
                  Create Walk-in Booking
                </Button>
              }
            />
          ) : (
            <>
              <ResponsiveTableWrapper ariaLabel="Bookings table">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs uppercase text-slate-600">
                      <th className="px-4 py-3">Booking</th>
                      <th className="px-4 py-3">Service &amp; Provider</th>
                      <th className="px-4 py-3">Customer</th>
                      <th className="px-4 py-3">Schedule</th>
                      <th className="px-4 py-3 text-right">Amount</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {bookingsQuery.data?.data.map((b) => {
                      const tz = b.providerTimezone || tenantTimezone;
                      const canMutate =
                        b.status === 'PENDING_PAYMENT' || b.status === 'CONFIRMED';
                      const rowBusy = mutatingId === b._id;
                      return (
                        <tr key={b._id} className="hover:bg-slate-50/60">
                          <td className="px-4 py-3 font-mono text-xs font-semibold text-slate-900">
                            {b.bookingCode}
                          </td>
                          <td className="px-4 py-3">
                            <p className="font-medium text-slate-900">{b.serviceSnapshot.name}</p>
                            <p className="text-xs text-slate-600">
                              {b.providerSnapshot.displayName}
                            </p>
                          </td>
                          <td className="px-4 py-3">
                            <p className="font-medium text-slate-900">
                              {b.customerSnapshot.fullName}
                            </p>
                            <p className="text-xs text-slate-600">{b.customerSnapshot.email}</p>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-700 tabular-nums">
                            <p className="font-medium text-slate-900">
                              {formatDateInZone(b.serviceStartUtc, tz)}
                            </p>
                            <p>
                              {formatTimeInZone(b.serviceStartUtc, tz)} –{' '}
                              {formatTimeInZone(b.serviceEndUtc, tz)}
                            </p>
                          </td>
                          <td className="px-4 py-3 text-right font-semibold text-slate-900 tabular-nums">
                            {formatMoney(b.pricing.totalMinor, b.pricing.currency)}
                          </td>
                          <td className="px-4 py-3">
                            <Badge variant={statusBadgeVariant(b.status)}>{b.status}</Badge>
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex justify-end gap-1.5">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => setDetailBooking(b)}
                                aria-label={`Inspect booking ${b.bookingCode}`}
                              >
                                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                                View
                              </Button>
                              {canMutate ? (
                                <>
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => setRescheduleBooking(b)}
                                  >
                                    Reschedule
                                  </Button>
                                  <Button
                                    variant="danger"
                                    size="sm"
                                    loading={rowBusy && cancelMutation.isPending}
                                    disabled={rowBusy}
                                    onClick={() => setCancellingBooking(b)}
                                  >
                                    Cancel
                                  </Button>
                                </>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </ResponsiveTableWrapper>

              {bookingsQuery.data && bookingsQuery.data.meta.totalPages > 1 ? (
                <div className="flex items-center justify-between text-xs text-slate-600">
                  <span>
                    Page {bookingsQuery.data.meta.page} of {bookingsQuery.data.meta.totalPages} (
                    {bookingsQuery.data.meta.total} total)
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
                      disabled={page >= bookingsQuery.data.meta.totalPages}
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

      {/* Detail Drawer */}
      <BookingDetailDrawer
        booking={detailBooking}
        timezone={tenantTimezone}
        onClose={() => setDetailBooking(null)}
        onReschedule={(b) => setRescheduleBooking(b)}
        onCancel={(b) => setCancellingBooking(b)}
      />

      {/* Reschedule Drawer */}
      <RescheduleBookingDrawer
        booking={rescheduleBooking}
        tenantId={tenantId}
        tenantSlug={tenantSlug}
        fallbackTimezone={tenantTimezone}
        onClose={() => setRescheduleBooking(null)}
        invalidateKeys={[['admin', tenantId]]}
      />

      {/* Cancel Booking ConfirmDialog */}
      <ConfirmDialog
        open={Boolean(cancellingBooking)}
        onClose={() => setCancellingBooking(null)}
        onConfirm={(payload: ConfirmDialogPayload) => {
          if (cancellingBooking) {
            cancelMutation.mutate({
              bookingId: cancellingBooking._id,
              reason: payload.reason,
              issueRefund: payload.checked,
            });
          }
        }}
        loading={cancelMutation.isPending}
        title={
          cancellingBooking
            ? `Cancel booking ${cancellingBooking.bookingCode}?`
            : 'Cancel booking?'
        }
        description="This immediately releases the claimed time slots so other customers can book them."
        confirmLabel="Cancel Booking"
        variant="danger"
        showReason
        reasonLabel="Cancellation Reason"
        reasonPlaceholder="Schedule conflict, customer request, etc."
        initialReason="Cancelled by tenant administrator"
        checkboxLabel="Issue full refund if payment was captured"
        checkboxDescription="Automatically triggers a gateway refund for confirmed paid bookings."
        initialChecked
      />

      {/* Create Walk-in Booking Drawer */}
      <Drawer
        open={walkinOpen}
        onClose={() => setWalkinOpen(false)}
        title="Create Walk-in Booking"
        description="Reserve a concurrency-safe booking hold for a walk-in or phone customer."
        size="md"
      >
        <form onSubmit={handleWalkinSubmit} className="space-y-4">
          {walkinError ? <Alert variant="error">{walkinError}</Alert> : null}

          <Select
            label="Service"
            value={walkinServiceId}
            onChange={(e) => {
              const nextSvc = e.target.value;
              setWalkinServiceId(nextSvc);
              setWalkinSlotUtc('');
              const matchingProv = activeProviders.find((p) => p.serviceIds.includes(nextSvc));
              if (matchingProv && !matchingProv._id.includes(walkinProviderId)) {
                setWalkinProviderId(matchingProv._id);
              }
            }}
            required
          >
            <option value="">Select active service...</option>
            {activeServices.map((s) => (
              <option key={s._id} value={s._id}>
                {s.name} ({s.durationMinutes}m · {formatMoney(s.priceMinor, s.currency)})
              </option>
            ))}
          </Select>

          <Select
            label="Provider"
            value={walkinProviderId}
            onChange={(e) => {
              setWalkinProviderId(e.target.value);
              setWalkinSlotUtc('');
            }}
            required
          >
            <option value="">Select provider...</option>
            {eligibleProvidersForService.map((p) => (
              <option key={p._id} value={p._id}>
                {p.displayName} ({p.timezone})
              </option>
            ))}
          </Select>

          <Input
            label={`Appointment Date (${walkinZone})`}
            type="date"
            min={getLocalDateKeyInZone(new Date(), walkinZone) || undefined}
            value={walkinDate}
            onChange={(e) => {
              setWalkinDate(e.target.value);
              setWalkinSlotUtc('');
            }}
            required
          />

          <div>
            <p className="mb-2 text-sm font-medium text-slate-800">Available Slots</p>
            {!walkinServiceId || !walkinProviderId ? (
              <p className="text-xs text-slate-500">Select a service and provider first.</p>
            ) : walkinSlotsQuery.isLoading ? (
              <div className="grid grid-cols-3 gap-2">
                {Array.from({ length: 6 }).map((_, i) => (
                  <Skeleton key={i} className="h-9 w-full rounded-lg" />
                ))}
              </div>
            ) : walkinSlotsQuery.error ? (
              <Alert variant="error">{getErrorMessage(walkinSlotsQuery.error)}</Alert>
            ) : walkinDaySlots.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-300 p-4 text-center text-xs text-slate-600">
                No slots open on {walkinDate}.
              </p>
            ) : (
              <div className="grid max-h-48 grid-cols-3 gap-2 overflow-y-auto pr-1">
                {walkinDaySlots.map((slot) => {
                  const active = walkinSlotUtc === slot.slotStartUtc;
                  return (
                    <button
                      key={slot.slotStartUtc}
                      type="button"
                      onClick={() => {
                        setWalkinSlotUtc(slot.slotStartUtc);
                        if (walkinError) setWalkinError(null);
                      }}
                      className={`rounded-lg border px-2.5 py-2 text-xs font-medium tabular-nums transition-colors ${
                        active
                          ? 'border-[#0F766E] bg-[#0F766E] text-white'
                          : 'border-slate-200 bg-white text-slate-800 hover:border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      {formatTimeInZone(slot.slotStartUtc, walkinZone)}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <Select
            label="Customer Account (optional)"
            value={walkinCustomerId}
            onChange={(e) => setWalkinCustomerId(e.target.value)}
            hint="Leave default to book under your admin walk-in account, or select a workspace member."
          >
            <option value="">Walk-in (Admin on behalf of guest)</option>
            {membersForWalkinQuery.data?.data.map((m) => (
              <option key={m._id} value={m.userId}>
                {m.user?.fullName ?? m.userId} ({m.user?.email ?? m.role})
              </option>
            ))}
          </Select>

          <Textarea
            label="Notes (optional)"
            placeholder="Walk-in guest name, phone, or special instructions..."
            value={walkinNotes}
            onChange={(e) => setWalkinNotes(e.target.value)}
            rows={2}
          />

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setWalkinOpen(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              loading={createWalkinMutation.isPending}
              disabled={!walkinSlotUtc}
            >
              Create Hold
            </Button>
          </div>
        </form>
      </Drawer>
    </div>
  );
}
