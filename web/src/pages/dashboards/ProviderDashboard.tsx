import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CalendarClock,
  CalendarDays,
  CreditCard,
  Download,
  Eye,
  RefreshCw,
  Save,
  UserCog,
} from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { AvailabilityEditor } from '../../components/AvailabilityEditor';
import {
  BookingDetailDrawer,
  RescheduleBookingDrawer,
} from '../../components/BookingDrawers';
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
  Tabs,
  Textarea,
  formatMoney,
  type TabItem,
} from '../../components/Ui';
import { apiFetch, apiFetchPaginated } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import {
  downloadCsv,
  formatDateInZone,
  formatDateTimeInZone,
  formatTimeInZone,
  getLocalDateKeyInZone,
} from '../../lib/format';
import { bindSocketReconnectInvalidation, getOrCreateSocket } from '../../lib/socket';
import {
  BOOKING_STATUS_OPTIONS,
  PAYMENT_STATUS_OPTIONS,
  type BookingItem,
  type PaymentItem,
  type ProviderItem,
} from './admin/types';
import { COMMON_TIMEZONES, getErrorMessage, statusBadgeVariant } from './admin/utils';

type ProviderTab = 'schedule' | 'profile' | 'availability' | 'earnings';
type AgendaWindow = 'today' | 'week' | 'all';

export function ProviderDashboard() {
  const { user, memberships, activeTenantId } = useAuth();
  const queryClient = useQueryClient();
  const toast = useToast();

  const providerMemberships = useMemo(
    () =>
      memberships.filter(
        (m) => (m.role === 'PROVIDER' || m.role === 'TENANT_ADMIN') && m.status === 'ACTIVE',
      ),
    [memberships],
  );

  const activeProviderMembership = useMemo(() => {
    if (activeTenantId) {
      const match = providerMemberships.find((m) => m.tenantId === activeTenantId);
      if (match) return match;
    }
    return providerMemberships[0] ?? null;
  }, [activeTenantId, providerMemberships]);

  const selectedTenantId = activeProviderMembership?.tenantId ?? null;
  const selectedTenantSlug = activeProviderMembership?.tenantSlug ?? '';
  const isTenantAdmin = activeProviderMembership?.role === 'TENANT_ADMIN';

  const [activeTab, setActiveTab] = useState<ProviderTab>('schedule');
  const [selectedProviderId, setSelectedProviderId] = useState<string>('');

  const providersQuery = useQuery({
    queryKey: ['provider-dashboard', selectedTenantId, 'providers'],
    enabled: Boolean(selectedTenantId),
    queryFn: () =>
      apiFetchPaginated<ProviderItem>(
        `/api/v1/tenants/${selectedTenantId}/providers?limit=100`,
      ),
  });

  const allProviders = providersQuery.data?.data ?? [];

  const ownProvider = useMemo(() => {
    return allProviders.find((p) => p.userId === user?.id) ?? null;
  }, [allProviders, user?.id]);

  // Fix TENANT_ADMIN scope leak: always resolve a concrete providerId (own profile or admin-selected switcher)
  const selectedProvider = useMemo(() => {
    if (selectedProviderId) {
      const explicit = allProviders.find((p) => p._id === selectedProviderId);
      if (explicit) return explicit;
    }
    return ownProvider ?? (isTenantAdmin ? allProviders[0] ?? null : null);
  }, [allProviders, selectedProviderId, ownProvider, isTenantAdmin]);

  const providerZone = selectedProvider?.timezone || 'UTC';

  // Socket.IO subscribe:provider
  useEffect(() => {
    if (!selectedTenantId || !selectedProvider?._id) return;
    const socket = getOrCreateSocket();
    if (!socket) return;

    socket.emit('subscribe:provider', {
      tenantId: selectedTenantId,
      providerId: selectedProvider._id,
    });

    const unbindReconnect = bindSocketReconnectInvalidation(socket, queryClient);

    const handleLiveBooking = () => {
      void queryClient.invalidateQueries({
        queryKey: ['provider-dashboard', selectedTenantId, 'bookings'],
      });
      void queryClient.invalidateQueries({
        queryKey: ['provider-dashboard', selectedTenantId, 'payments'],
      });
    };

    socket.on('booking:created', handleLiveBooking);
    socket.on('booking:confirmed', handleLiveBooking);
    socket.on('booking:cancelled', handleLiveBooking);
    socket.on('booking:expired', handleLiveBooking);
    socket.on('payment:updated', handleLiveBooking);

    return () => {
      socket.emit('unsubscribe:provider', {
        tenantId: selectedTenantId,
        providerId: selectedProvider._id,
      });
      socket.off('booking:created', handleLiveBooking);
      socket.off('booking:confirmed', handleLiveBooking);
      socket.off('booking:cancelled', handleLiveBooking);
      socket.off('booking:expired', handleLiveBooking);
      socket.off('payment:updated', handleLiveBooking);
      unbindReconnect();
    };
  }, [selectedTenantId, selectedProvider?._id, queryClient]);

  // Schedule filters
  const [agendaWindow, setAgendaWindow] = useState<AgendaWindow>('week');
  const [bookingStatusFilter, setBookingStatusFilter] = useState('');
  const [bookingPage, setBookingPage] = useState(1);

  const scheduleRange = useMemo(() => {
    const now = new Date();
    if (agendaWindow === 'today') {
      const start = new Date(now.getTime() - 12 * 3_600_000);
      const end = new Date(now.getTime() + 36 * 3_600_000);
      return { fromUtc: start.toISOString(), toUtc: end.toISOString() };
    }
    if (agendaWindow === 'week') {
      const start = new Date(now.getTime() - 12 * 3_600_000);
      const end = new Date(now.getTime() + 8 * 86_400_000);
      return { fromUtc: start.toISOString(), toUtc: end.toISOString() };
    }
    return null;
  }, [agendaWindow]);

  const bookingsQuery = useQuery({
    queryKey: [
      'provider-dashboard',
      selectedTenantId,
      'bookings',
      selectedProvider?._id,
      agendaWindow,
      bookingStatusFilter,
      bookingPage,
    ],
    enabled: Boolean(selectedTenantId) && Boolean(selectedProvider?._id),
    queryFn: () => {
      const params = new URLSearchParams({
        page: String(bookingPage),
        limit: '50',
        providerId: selectedProvider!._id,
      });
      if (bookingStatusFilter) params.set('status', bookingStatusFilter);
      if (scheduleRange) {
        params.set('fromUtc', scheduleRange.fromUtc);
        params.set('toUtc', scheduleRange.toUtc);
      }
      return apiFetchPaginated<BookingItem>(
        `/api/v1/tenants/${selectedTenantId}/bookings?${params.toString()}`,
      );
    },
  });

  // Group schedule agenda by local date in selectedProvider.timezone
  const groupedAgenda = useMemo(() => {
    const items = bookingsQuery.data?.data ?? [];
    const todayKey = getLocalDateKeyInZone(new Date(), providerZone);
    const weekEndKey = getLocalDateKeyInZone(
      new Date(Date.now() + 7 * 86_400_000),
      providerZone,
    );

    const filtered = items.filter((b) => {
      const key = getLocalDateKeyInZone(b.serviceStartUtc, providerZone);
      if (agendaWindow === 'today') return key === todayKey;
      if (agendaWindow === 'week') return key >= todayKey && key <= weekEndKey;
      return true;
    });

    const sorted = [...filtered].sort(
      (a, b) => Date.parse(a.serviceStartUtc) - Date.parse(b.serviceStartUtc),
    );

    const groups = new Map<string, { label: string; bookings: BookingItem[] }>();
    for (const b of sorted) {
      const dateKey = getLocalDateKeyInZone(b.serviceStartUtc, providerZone) || 'unknown';
      const existing = groups.get(dateKey);
      if (existing) {
        existing.bookings.push(b);
      } else {
        groups.set(dateKey, {
          label:
            dateKey === todayKey
              ? `Today · ${formatDateInZone(b.serviceStartUtc, providerZone)}`
              : formatDateInZone(b.serviceStartUtc, providerZone),
          bookings: [b],
        });
      }
    }
    return Array.from(groups.entries()).map(([dateKey, group]) => ({
      dateKey,
      ...group,
    }));
  }, [bookingsQuery.data, providerZone, agendaWindow]);

  const [detailBooking, setDetailBooking] = useState<BookingItem | null>(null);
  const [rescheduleBooking, setRescheduleBooking] = useState<BookingItem | null>(null);
  const [cancellingBooking, setCancellingBooking] = useState<BookingItem | null>(null);

  const cancelBookingMutation = useMutation({
    mutationFn: ({
      bookingId,
      reason,
      issueRefund,
    }: {
      bookingId: string;
      reason: string;
      issueRefund: boolean;
    }) =>
      apiFetch(`/api/v1/tenants/${selectedTenantId}/bookings/${bookingId}/cancel`, {
        method: 'POST',
        body: {
          reason: reason || 'Cancelled from provider schedule',
          issueRefund,
        },
      }),
    onSuccess: () => {
      setCancellingBooking(null);
      toast.success('Booking cancelled.');
      void queryClient.invalidateQueries({
        queryKey: ['provider-dashboard', selectedTenantId, 'bookings'],
      });
    },
    onError: (err) => toast.error(getErrorMessage(err), 'Failed to cancel booking'),
  });

  // My Profile state
  const [profileDisplayName, setProfileDisplayName] = useState('');
  const [profileSpecialty, setProfileSpecialty] = useState('');
  const [profileTimezone, setProfileTimezone] = useState('UTC');
  const [profileBio, setProfileBio] = useState('');
  const [profileError, setProfileError] = useState<string | null>(null);

  useEffect(() => {
    if (selectedProvider) {
      setProfileDisplayName(selectedProvider.displayName);
      setProfileSpecialty(selectedProvider.specialty ?? '');
      setProfileTimezone(selectedProvider.timezone || 'UTC');
      setProfileBio(selectedProvider.bio ?? '');
      setProfileError(null);
    }
  }, [selectedProvider]);

  const updateProfileMutation = useMutation({
    mutationFn: () => {
      const payload: Record<string, string> = {
        displayName: profileDisplayName.trim(),
        timezone: profileTimezone.trim(),
      };
      if (profileSpecialty.trim()) payload.specialty = profileSpecialty.trim();
      if (profileBio.trim()) payload.bio = profileBio.trim();

      return apiFetch<ProviderItem>(
        `/api/v1/tenants/${selectedTenantId}/providers/${selectedProvider!._id}`,
        {
          method: 'PATCH',
          body: payload,
        },
      );
    },
    onSuccess: () => {
      setProfileError(null);
      toast.success('Provider profile saved.');
      void queryClient.invalidateQueries({
        queryKey: ['provider-dashboard', selectedTenantId, 'providers'],
      });
    },
    onError: (err) => {
      const msg = getErrorMessage(err);
      setProfileError(msg);
      toast.error(msg, 'Unable to update profile');
    },
  });

  const handleProfileSubmit = (e: FormEvent) => {
    e.preventDefault();
    setProfileError(null);
    updateProfileMutation.mutate();
  };

  // Earnings / Payments tab
  const [payStatusFilter, setPayStatusFilter] = useState('');
  const [payGatewayFilter, setPayGatewayFilter] = useState('');
  const [payPage, setPayPage] = useState(1);

  const paymentsQuery = useQuery({
    queryKey: [
      'provider-dashboard',
      selectedTenantId,
      'payments',
      isTenantAdmin,
      payStatusFilter,
      payGatewayFilter,
      payPage,
    ],
    enabled: Boolean(selectedTenantId) && Boolean(selectedProvider?._id) && activeTab === 'earnings',
    queryFn: () => {
      const params = new URLSearchParams({ page: String(payPage), limit: '20' });
      if (payStatusFilter) params.set('status', payStatusFilter);
      if (payGatewayFilter) params.set('gateway', payGatewayFilter);

      // TENANT_ADMIN can call /tenants/:id/payments; PROVIDER calls /payments with X-Tenant-Id header (automatically scoped to providerId on backend)
      const path = isTenantAdmin
        ? `/api/v1/tenants/${selectedTenantId}/payments?${params.toString()}`
        : `/api/v1/payments?${params.toString()}`;
      return apiFetchPaginated<PaymentItem>(path, { tenantId: selectedTenantId! });
    },
  });

  const filteredPayments = useMemo(() => {
    const items = paymentsQuery.data?.data ?? [];
    if (isTenantAdmin && selectedProvider?._id) {
      return items.filter(
        (p) => !p.providerId || p.providerId === selectedProvider._id,
      );
    }
    return items;
  }, [paymentsQuery.data, isTenantAdmin, selectedProvider?._id]);

  const earningsSummary = useMemo(() => {
    const map = new Map<string, { captured: number; refunded: number; count: number }>();
    for (const p of filteredPayments) {
      const entry = map.get(p.currency) ?? { captured: 0, refunded: 0, count: 0 };
      if (p.status === 'CAPTURED' || p.status === 'REFUNDED' || p.status === 'REFUND_PENDING') {
        entry.captured += p.amountMinor;
        entry.refunded += p.refundedAmountMinor;
        entry.count += 1;
      }
      map.set(p.currency, entry);
    }
    return Array.from(map.entries()).map(([currency, v]) => ({
      currency,
      netMinor: v.captured - v.refunded,
      capturedMinor: v.captured,
      refundedMinor: v.refunded,
      count: v.count,
    }));
  }, [filteredPayments]);

  const handleExportEarningsCsv = () => {
    downloadCsv(
      `${selectedTenantSlug || 'provider'}-earnings-page-${payPage}.csv`,
      ['Date', 'Gateway', 'Status', 'Amount', 'Refunded', 'Currency', 'Booking ID'],
      filteredPayments.map((p) => [
        formatDateTimeInZone(p.createdAt, providerZone),
        p.gateway,
        p.status,
        formatMoney(p.amountMinor, p.currency),
        formatMoney(p.refundedAmountMinor, p.currency),
        p.currency,
        p.bookingId,
      ]),
    );
  };

  const tabItems: TabItem[] = [
    {
      id: 'schedule',
      label: 'Schedule Agenda',
      icon: <CalendarDays className="h-4 w-4" />,
      panelId: 'provider-panel-schedule',
    },
    {
      id: 'availability',
      label: 'My Availability',
      icon: <CalendarClock className="h-4 w-4" />,
      panelId: 'provider-panel-availability',
    },
    {
      id: 'profile',
      label: 'My Profile',
      icon: <UserCog className="h-4 w-4" />,
      panelId: 'provider-panel-profile',
    },
    {
      id: 'earnings',
      label: 'Earnings & Payments',
      icon: <CreditCard className="h-4 w-4" />,
      panelId: 'provider-panel-earnings',
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Provider Workspace
          </h1>
          <p className="text-sm text-slate-600">
            {selectedProvider ? (
              <>
                {selectedProvider.displayName} ·{' '}
                <span className="font-mono text-xs">{selectedProvider.timezone}</span>
                {selectedProvider.specialty ? ` · ${selectedProvider.specialty}` : ''}
              </>
            ) : (
              'View your assigned appointments and manage availability'
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isTenantAdmin && allProviders.length > 0 ? (
            <div className="w-56">
              <Select
                aria-label="Select provider schedule"
                value={selectedProvider?._id ?? ''}
                onChange={(e) => {
                  setSelectedProviderId(e.target.value);
                  setBookingPage(1);
                }}
                options={allProviders.map((p) => ({
                  value: p._id,
                  label: p.userId === user?.id ? `${p.displayName} (You)` : p.displayName,
                }))}
              />
            </div>
          ) : null}

          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              void queryClient.invalidateQueries({
                queryKey: ['provider-dashboard', selectedTenantId],
              })
            }
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

      {providersQuery.isLoading ? (
        <div className="space-y-4">
          <Skeleton className="h-12 w-full rounded-xl" />
          <Skeleton className="h-64 w-full rounded-xl" />
        </div>
      ) : !selectedProvider ? (
        <Alert variant="info">
          No provider profile is linked to your account in this workspace yet. Ask your Tenant Admin
          to create your provider profile under Providers &amp; Team.
        </Alert>
      ) : (
        <>
          <Tabs
            items={tabItems}
            activeTab={activeTab}
            onChange={(id) => setActiveTab(id as ProviderTab)}
            ariaLabel="Provider workspace sections"
            idPrefix="provider"
          />

          <div
            id={`provider-panel-${activeTab}`}
            role="tabpanel"
            aria-labelledby={`provider-tab-${activeTab}`}
          >
            {/* Schedule Tab */}
            {activeTab === 'schedule' ? (
              <div className="space-y-4">
                <Card>
                  <CardContent className="flex flex-col gap-3 py-4 sm:flex-row sm:items-end sm:justify-between">
                    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Agenda range">
                      {(
                        [
                          { id: 'today', label: 'Today' },
                          { id: 'week', label: 'Next 7 Days' },
                          { id: 'all', label: 'All Upcoming & Past' },
                        ] as const
                      ).map((opt) => (
                        <Button
                          key={opt.id}
                          variant={agendaWindow === opt.id ? 'primary' : 'secondary'}
                          size="sm"
                          onClick={() => {
                            setAgendaWindow(opt.id);
                            setBookingPage(1);
                          }}
                        >
                          {opt.label}
                        </Button>
                      ))}
                    </div>
                    <div className="w-full sm:w-48">
                      <Select
                        aria-label="Filter appointment status"
                        value={bookingStatusFilter}
                        onChange={(e) => {
                          setBookingStatusFilter(e.target.value);
                          setBookingPage(1);
                        }}
                        options={BOOKING_STATUS_OPTIONS}
                      />
                    </div>
                  </CardContent>
                </Card>

                {bookingsQuery.isLoading ? (
                  <div className="space-y-3">
                    {Array.from({ length: 4 }).map((_, i) => (
                      <Skeleton key={i} className="h-24 w-full rounded-xl" />
                    ))}
                  </div>
                ) : bookingsQuery.error ? (
                  <Alert variant="error">{getErrorMessage(bookingsQuery.error)}</Alert>
                ) : groupedAgenda.length === 0 ? (
                  <EmptyState
                    icon={<CalendarDays className="h-5 w-5" />}
                    title="No appointments in this view"
                    description="New bookings appear here automatically in real time."
                  />
                ) : (
                  <div className="space-y-4">
                    {groupedAgenda.map((group) => (
                      <Card key={group.dateKey}>
                        <CardHeader className="py-3">
                          <div className="flex items-center justify-between">
                            <CardTitle className="text-base">{group.label}</CardTitle>
                            <Badge variant="neutral">
                              {group.bookings.length} appointment
                              {group.bookings.length === 1 ? '' : 's'}
                            </Badge>
                          </div>
                        </CardHeader>
                        <CardContent className="divide-y divide-slate-100 py-0">
                          {group.bookings.map((b) => {
                            const canReschedule =
                              b.status === 'CONFIRMED' || b.status === 'PENDING_PAYMENT';
                            return (
                              <div
                                key={b._id}
                                className="flex flex-col gap-3 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                              >
                                <div className="space-y-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                                      {formatTimeInZone(b.serviceStartUtc, providerZone)} –{' '}
                                      {formatTimeInZone(b.serviceEndUtc, providerZone)}
                                    </span>
                                    <Badge variant={statusBadgeVariant(b.status)}>
                                      {b.status}
                                    </Badge>
                                    <span className="font-mono text-xs text-slate-500">
                                      {b.bookingCode}
                                    </span>
                                  </div>
                                  <p className="text-sm font-medium text-slate-900">
                                    {b.serviceSnapshot.name} ({b.serviceSnapshot.durationMinutes}{' '}
                                    min) · {b.customerSnapshot.fullName}
                                  </p>
                                  <p className="text-xs text-slate-600">
                                    {b.customerSnapshot.email}
                                    {b.notes ? ` · "${b.notes}"` : ''}
                                  </p>
                                </div>

                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="mr-1 text-sm font-semibold text-slate-900 tabular-nums">
                                    {formatMoney(
                                      b.serviceSnapshot.priceMinor,
                                      b.serviceSnapshot.currency,
                                    )}
                                  </span>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => setDetailBooking(b)}
                                  >
                                    <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                                    Details
                                  </Button>
                                  {canReschedule ? (
                                    <Button
                                      variant="secondary"
                                      size="sm"
                                      onClick={() => setRescheduleBooking(b)}
                                    >
                                      Reschedule
                                    </Button>
                                  ) : null}
                                  {isTenantAdmin && canReschedule ? (
                                    <Button
                                      variant="danger"
                                      size="sm"
                                      onClick={() => setCancellingBooking(b)}
                                    >
                                      Cancel
                                    </Button>
                                  ) : null}
                                </div>
                              </div>
                            );
                          })}
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                )}
              </div>
            ) : null}

            {/* Availability Tab */}
            {activeTab === 'availability' && selectedTenantId ? (
              <AvailabilityEditor
                tenantId={selectedTenantId}
                providerId={selectedProvider._id}
                providerTimezone={selectedProvider.timezone}
                providerName={selectedProvider.displayName}
                queryKeyPrefix={['provider-dashboard']}
                onErrorMessage={getErrorMessage}
              />
            ) : null}

            {/* My Profile Tab */}
            {activeTab === 'profile' ? (
              <Card className="max-w-2xl">
                <CardHeader>
                  <CardTitle>Provider Profile</CardTitle>
                  <CardDescription>
                    Update how you appear to customers on the booking page and your working
                    timezone.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <form onSubmit={handleProfileSubmit} className="space-y-4">
                    {profileError ? <Alert variant="error">{profileError}</Alert> : null}

                    <div className="grid gap-4 sm:grid-cols-2">
                      <Input
                        label="Display Name"
                        value={profileDisplayName}
                        onChange={(e) => setProfileDisplayName(e.target.value)}
                        required
                      />
                      <Input
                        label="Specialty (optional)"
                        placeholder="Sports Physiotherapy"
                        value={profileSpecialty}
                        onChange={(e) => setProfileSpecialty(e.target.value)}
                      />
                    </div>

                    <div>
                      <Input
                        label="IANA Timezone"
                        list="provider-profile-tz-list"
                        value={profileTimezone}
                        onChange={(e) => setProfileTimezone(e.target.value)}
                        required
                      />
                      <datalist id="provider-profile-tz-list">
                        {COMMON_TIMEZONES.map((tz) => (
                          <option key={tz} value={tz} />
                        ))}
                      </datalist>
                    </div>

                    <Textarea
                      label="Bio (optional)"
                      placeholder="Introduce yourself to clients..."
                      value={profileBio}
                      onChange={(e) => setProfileBio(e.target.value)}
                      rows={4}
                    />

                    <div className="flex justify-end">
                      <Button type="submit" loading={updateProfileMutation.isPending}>
                        <Save className="h-4 w-4" aria-hidden="true" />
                        Save Profile
                      </Button>
                    </div>
                  </form>
                </CardContent>
              </Card>
            ) : null}

            {/* Earnings & Payments Tab */}
            {activeTab === 'earnings' ? (
              <div className="space-y-6">
                {earningsSummary.length > 0 ? (
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {earningsSummary.map((s) => (
                      <Card key={s.currency}>
                        <CardContent className="space-y-1">
                          <p className="text-xs font-medium uppercase tracking-wide text-slate-600">
                            Net Earnings ({s.currency})
                          </p>
                          <p className="font-display text-2xl font-bold text-slate-900 tabular-nums">
                            {formatMoney(s.netMinor, s.currency)}
                          </p>
                          <p className="text-xs text-slate-600 tabular-nums">
                            Captured: {formatMoney(s.capturedMinor, s.currency)} · Refunded:{' '}
                            {formatMoney(s.refundedMinor, s.currency)} ({s.count} settled)
                          </p>
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                ) : null}

                <Card>
                  <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <CardTitle>Payments &amp; Settlements</CardTitle>
                      <CardDescription>
                        Payments associated with your appointments.
                      </CardDescription>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={filteredPayments.length === 0}
                      onClick={handleExportEarningsCsv}
                    >
                      <Download className="h-4 w-4" aria-hidden="true" />
                      Export CSV
                    </Button>
                  </CardHeader>

                  <CardContent className="space-y-4">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Select
                        label="Payment Status"
                        value={payStatusFilter}
                        onChange={(e) => {
                          setPayStatusFilter(e.target.value);
                          setPayPage(1);
                        }}
                        options={PAYMENT_STATUS_OPTIONS}
                      />
                      <Select
                        label="Gateway"
                        value={payGatewayFilter}
                        onChange={(e) => {
                          setPayGatewayFilter(e.target.value);
                          setPayPage(1);
                        }}
                        options={[
                          { value: '', label: 'All Gateways' },
                          { value: 'STRIPE', label: 'Stripe' },
                          { value: 'RAZORPAY', label: 'Razorpay' },
                        ]}
                      />
                    </div>

                    {paymentsQuery.isLoading ? (
                      <div className="space-y-2.5">
                        {Array.from({ length: 4 }).map((_, i) => (
                          <Skeleton key={i} className="h-12 w-full rounded-lg" />
                        ))}
                      </div>
                    ) : paymentsQuery.error ? (
                      <Alert variant="error">{getErrorMessage(paymentsQuery.error)}</Alert>
                    ) : filteredPayments.length === 0 ? (
                      <EmptyState
                        icon={<CreditCard className="h-5 w-5" />}
                        title="No payments recorded"
                        description="Captured and pending appointment payments will appear here."
                      />
                    ) : (
                      <>
                        <ResponsiveTableWrapper ariaLabel="Provider payments">
                          <table className="w-full text-left text-sm">
                            <thead>
                              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs uppercase text-slate-600">
                                <th className="px-4 py-3">Date</th>
                                <th className="px-4 py-3">Gateway</th>
                                <th className="px-4 py-3">Status</th>
                                <th className="px-4 py-3 text-right">Amount</th>
                                <th className="px-4 py-3 text-right">Refunded</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {filteredPayments.map((p) => (
                                <tr key={p._id} className="hover:bg-slate-50/60">
                                  <td className="px-4 py-3 text-xs text-slate-700 tabular-nums">
                                    {formatDateTimeInZone(p.createdAt, providerZone)}
                                  </td>
                                  <td className="px-4 py-3">
                                    <Badge variant="neutral">{p.gateway}</Badge>
                                  </td>
                                  <td className="px-4 py-3">
                                    <Badge variant={statusBadgeVariant(p.status)}>
                                      {p.status}
                                    </Badge>
                                  </td>
                                  <td className="px-4 py-3 text-right font-semibold text-slate-900 tabular-nums">
                                    {formatMoney(p.amountMinor, p.currency)}
                                  </td>
                                  <td className="px-4 py-3 text-right text-xs text-slate-600 tabular-nums">
                                    {p.refundedAmountMinor > 0
                                      ? formatMoney(p.refundedAmountMinor, p.currency)
                                      : '—'}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </ResponsiveTableWrapper>

                        {paymentsQuery.data && paymentsQuery.data.meta.totalPages > 1 ? (
                          <div className="flex items-center justify-between text-xs text-slate-600">
                            <span>
                              Page {paymentsQuery.data.meta.page} of{' '}
                              {paymentsQuery.data.meta.totalPages}
                            </span>
                            <div className="flex gap-2">
                              <Button
                                variant="secondary"
                                size="sm"
                                disabled={payPage <= 1}
                                onClick={() => setPayPage((p) => Math.max(1, p - 1))}
                              >
                                Previous
                              </Button>
                              <Button
                                variant="secondary"
                                size="sm"
                                disabled={payPage >= paymentsQuery.data.meta.totalPages}
                                onClick={() => setPayPage((p) => p + 1)}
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
              </div>
            ) : null}
          </div>
        </>
      )}

      {/* Booking Detail Drawer */}
      <BookingDetailDrawer
        booking={detailBooking}
        timezone={providerZone}
        onClose={() => setDetailBooking(null)}
        onReschedule={(b) => setRescheduleBooking(b)}
        onCancel={(b) => setCancellingBooking(b)}
        canCancel={isTenantAdmin}
      />

      {/* Reschedule Drawer */}
      {selectedTenantId ? (
        <RescheduleBookingDrawer
          booking={rescheduleBooking}
          tenantId={selectedTenantId}
          tenantSlug={selectedTenantSlug}
          fallbackTimezone={providerZone}
          onClose={() => setRescheduleBooking(null)}
          invalidateKeys={[['provider-dashboard', selectedTenantId, 'bookings']]}
        />
      ) : null}

      {/* Cancel ConfirmDialog (Tenant Admin) */}
      <ConfirmDialog
        open={Boolean(cancellingBooking)}
        onClose={() => setCancellingBooking(null)}
        onConfirm={(payload: ConfirmDialogPayload) => {
          if (cancellingBooking) {
            cancelBookingMutation.mutate({
              bookingId: cancellingBooking._id,
              reason: payload.reason,
              issueRefund: payload.checked,
            });
          }
        }}
        loading={cancelBookingMutation.isPending}
        title={
          cancellingBooking
            ? `Cancel booking ${cancellingBooking.bookingCode}?`
            : 'Cancel booking?'
        }
        description="This releases the appointment slots immediately."
        confirmLabel="Cancel Booking"
        variant="danger"
        showReason
        reasonLabel="Cancellation Reason"
        initialReason="Cancelled from provider schedule"
        checkboxLabel="Issue full refund if captured"
        initialChecked
      />
    </div>
  );
}
