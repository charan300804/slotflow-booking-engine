import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Calendar,
  CheckCircle2,
  ChevronDown,
  Clock,
  CreditCard,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Sun,
  Sunrise,
  Sunset,
  Timer,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import {
  RazorpayCheckoutWidget,
  StripeCheckoutWidget,
} from '../../components/GatewayCheckout';
import { useToast } from '../../components/Toast';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  Select,
  Skeleton,
  Textarea,
  buttonClassName,
  cn,
  formatMoney,
} from '../../components/Ui';
import { ApiError, apiFetch, apiFetchPaginated, getAccessToken } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import {
  formatDateInZone,
  formatTimeInZone,
  getLocalDateKeyInZone,
} from '../../lib/format';
import {
  bindSocketReconnectInvalidation,
  getOrCreateSocket,
  type SocketAckResponse,
} from '../../lib/socket';
import {
  buildUpcomingDateStrip,
  createIdempotencyKey,
  formatCountdown,
  formatGatewayLabel,
  formatMinutesLabel,
  groupSlotsByDayPeriod,
  resolveBrandColor,
} from './publicUtils';
import {
  type AvailabilityResponseDto,
  type AvailableSlotDto,
  type BookingDto,
  type PaymentDto,
  type PaymentGatewayName,
  type PaymentSessionDto,
  type PublicProviderDto,
  type PublicServiceDto,
  type PublicTenantDto,
} from './types';

function SlotGroup({
  title,
  icon,
  slots,
  timeZone,
  selectedSlotUtc,
  disabled,
  onSelect,
}: {
  title: string;
  icon: 'morning' | 'afternoon' | 'evening';
  slots: AvailableSlotDto[];
  timeZone: string;
  selectedSlotUtc: string | null;
  disabled: boolean;
  onSelect: (slot: AvailableSlotDto) => void;
}) {
  if (slots.length === 0) {
    return null;
  }

  const Icon = icon === 'morning' ? Sunrise : icon === 'afternoon' ? Sun : Sunset;

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-600">
        <Icon className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
        <span>{title}</span>
        <span className="tabular-nums text-slate-500">({slots.length})</span>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
        {slots.map((slot) => {
          const isSelected = selectedSlotUtc === slot.slotStartUtc;
          return (
            <button
              key={slot.slotStartUtc}
              type="button"
              aria-pressed={isSelected}
              disabled={disabled}
              onClick={() => onSelect(slot)}
              className={cn(
                'tabular-nums rounded-lg border px-3 py-2.5 text-center text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F766E] disabled:cursor-not-allowed disabled:opacity-60',
                isSelected
                  ? 'border-[#0F766E] bg-[#0F766E] text-white shadow-xs'
                  : 'border-slate-300 bg-white text-slate-900 hover:border-[#0F766E] hover:bg-teal-50/50',
              )}
            >
              {formatTimeInZone(slot.slotStartUtc, timeZone)}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function BookingCheckoutPage() {
  const { tenantSlug } = useParams<{ tenantSlug: string }>();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { isAuthenticated, memberships, joinTenant } = useAuth();

  const [selectedServiceId, setSelectedServiceId] = useState(searchParams.get('serviceId') ?? '');
  const [selectedProviderId, setSelectedProviderId] = useState(
    searchParams.get('providerId') ?? '',
  );
  const [selectedDate, setSelectedDate] = useState(() =>
    getLocalDateKeyInZone(new Date(), 'UTC'),
  );
  const dateInitializedForZoneRef = useRef(false);

  const [selectedSlot, setSelectedSlot] = useState<AvailableSlotDto | null>(null);
  const [selectedGateway, setSelectedGateway] = useState<PaymentGatewayName>('STRIPE');
  const [notes, setNotes] = useState('');

  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => createIdempotencyKey());
  const [activeBooking, setActiveBooking] = useState<BookingDto | null>(null);
  const [activePayment, setActivePayment] = useState<PaymentDto | null>(null);
  const [paymentSession, setPaymentSession] = useState<PaymentSessionDto | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [liveStatusNotice, setLiveStatusNotice] = useState<string | null>(null);

  const tenantQuery = useQuery({
    queryKey: ['public-tenant', tenantSlug],
    enabled: Boolean(tenantSlug),
    queryFn: () =>
      apiFetch<PublicTenantDto>(`/api/v1/t/${encodeURIComponent(tenantSlug!)}`, {
        skipAuth: true,
      }),
  });

  const servicesQuery = useQuery({
    queryKey: ['public-services', tenantSlug],
    enabled: Boolean(tenantSlug),
    queryFn: () =>
      apiFetchPaginated<PublicServiceDto>(
        `/api/v1/t/${encodeURIComponent(tenantSlug!)}/services?limit=100`,
        { skipAuth: true },
      ),
  });

  const providersQuery = useQuery({
    queryKey: ['public-providers', tenantSlug],
    enabled: Boolean(tenantSlug),
    queryFn: () =>
      apiFetchPaginated<PublicProviderDto>(
        `/api/v1/t/${encodeURIComponent(tenantSlug!)}/providers?limit=100`,
        { skipAuth: true },
      ),
  });

  const tenant = tenantQuery.data;
  const services = servicesQuery.data?.data ?? [];
  const allProviders = providersQuery.data?.data ?? [];

  useEffect(() => {
    if (tenant && tenant.enabledGateways.length > 0 && !activeBooking) {
      if (!tenant.enabledGateways.includes(selectedGateway)) {
        setSelectedGateway(tenant.enabledGateways[0]!);
      }
    }
  }, [tenant, selectedGateway, activeBooking]);

  useEffect(() => {
    if (!selectedServiceId && services.length > 0) {
      setSelectedServiceId(services[0]!._id);
    }
  }, [services, selectedServiceId]);

  const eligibleProviders = useMemo(() => {
    if (!selectedServiceId) return allProviders;
    return allProviders.filter((p) => p.serviceIds.includes(selectedServiceId));
  }, [allProviders, selectedServiceId]);

  useEffect(() => {
    if (eligibleProviders.length === 0) {
      return;
    }
    if (!eligibleProviders.some((p) => p._id === selectedProviderId)) {
      setSelectedProviderId(eligibleProviders[0]!._id);
      setSelectedSlot(null);
    }
  }, [eligibleProviders, selectedProviderId]);

  const selectedService = services.find((s) => s._id === selectedServiceId) ?? null;
  const selectedProvider = eligibleProviders.find((p) => p._id === selectedProviderId) ?? null;

  const provisionalTimezone =
    selectedProvider?.timezone || tenant?.timezone || 'UTC';

  useEffect(() => {
    if (!dateInitializedForZoneRef.current && tenant) {
      dateInitializedForZoneRef.current = true;
      setSelectedDate(getLocalDateKeyInZone(new Date(), provisionalTimezone));
    }
  }, [tenant, provisionalTimezone]);

  const dateRange = useMemo(() => {
    const start = new Date(`${selectedDate}T00:00:00.000Z`);
    if (Number.isNaN(start.getTime())) {
      const fallback = new Date();
      return {
        fromUtc: fallback.toISOString(),
        toUtc: new Date(fallback.getTime() + 2 * 24 * 60 * 60 * 1000).toISOString(),
      };
    }
    // Pad -16h/+40h around selected calendar date to cover every provider timezone west/east of UTC cleanly.
    const from = new Date(start.getTime() - 16 * 60 * 60 * 1000);
    const to = new Date(start.getTime() + 40 * 60 * 60 * 1000);
    return {
      fromUtc: from.toISOString(),
      toUtc: to.toISOString(),
    };
  }, [selectedDate]);

  const availabilityQueryKey = useMemo(
    () => [
      'availability',
      tenantSlug,
      selectedProviderId,
      selectedServiceId,
      selectedDate,
    ],
    [tenantSlug, selectedProviderId, selectedServiceId, selectedDate],
  );

  const availabilityQuery = useQuery({
    queryKey: availabilityQueryKey,
    enabled: Boolean(tenantSlug && selectedProviderId && selectedServiceId),
    queryFn: () => {
      const params = new URLSearchParams({
        providerId: selectedProviderId,
        serviceId: selectedServiceId,
        fromUtc: dateRange.fromUtc,
        toUtc: dateRange.toUtc,
      });
      return apiFetch<AvailabilityResponseDto>(
        `/api/v1/t/${encodeURIComponent(tenantSlug!)}/availability?${params.toString()}`,
        { skipAuth: true },
      );
    },
  });

  const providerTimezone =
    availabilityQuery.data?.providerTimezone || provisionalTimezone;

  const dateStrip = useMemo(
    () => buildUpcomingDateStrip(providerTimezone, 7),
    [providerTimezone],
  );

  const todayInProviderZone = dateStrip[0]?.dateKey ?? selectedDate;

  const filteredDaySlots = useMemo(() => {
    const rawSlots = availabilityQuery.data?.slots ?? [];
    return rawSlots.filter(
      (slot) => getLocalDateKeyInZone(slot.slotStartUtc, providerTimezone) === selectedDate,
    );
  }, [availabilityQuery.data?.slots, providerTimezone, selectedDate]);

  const groupedSlots = useMemo(
    () => groupSlotsByDayPeriod(filteredDaySlots, providerTimezone),
    [filteredDaySlots, providerTimezone],
  );

  // Subscribe to live slot updates via Socket.IO when authenticated.
  useEffect(() => {
    const token = getAccessToken();
    if (!isAuthenticated || !token || !tenant?._id || !selectedProviderId) {
      return;
    }

    const socket = getOrCreateSocket({ token });
    if (!socket) {
      return;
    }

    const payload = { tenantId: tenant._id, providerId: selectedProviderId };
    socket.emit('subscribe:slots', payload, (_ack: SocketAckResponse) => {
      // Room joined when ok === true
    });

    const handleSlotChange = () => {
      void queryClient.invalidateQueries({ queryKey: availabilityQueryKey });
    };

    socket.on('slot:held', handleSlotChange);
    socket.on('slot:released', handleSlotChange);
    socket.on('slot:unavailable', handleSlotChange);
    const unbindReconnect = bindSocketReconnectInvalidation(socket, queryClient);

    return () => {
      socket.emit('unsubscribe:slots', payload);
      socket.off('slot:held', handleSlotChange);
      socket.off('slot:released', handleSlotChange);
      socket.off('slot:unavailable', handleSlotChange);
      unbindReconnect();
    };
  }, [isAuthenticated, tenant?._id, selectedProviderId, queryClient, availabilityQueryKey]);

  // Countdown tick for active PENDING_PAYMENT hold.
  useEffect(() => {
    if (!activeBooking || activeBooking.status !== 'PENDING_PAYMENT') {
      return;
    }
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeBooking]);

  // Fallback polling while PENDING_PAYMENT.
  const bookingStatusQuery = useQuery({
    queryKey: ['bookings', 'checkout-status', tenant?._id, activeBooking?._id],
    enabled: Boolean(
      isAuthenticated &&
        tenant?._id &&
        activeBooking?._id &&
        activeBooking.status === 'PENDING_PAYMENT',
    ),
    refetchInterval: 4000,
    queryFn: () =>
      apiFetch<{ booking: BookingDto }>(
        `/api/v1/tenants/${tenant!._id}/bookings/${activeBooking!._id}`,
      ),
  });

  useEffect(() => {
    if (bookingStatusQuery.data?.booking) {
      setActiveBooking(bookingStatusQuery.data.booking);
    }
  }, [bookingStatusQuery.data]);

  // Customer room listener for instant booking:confirmed / booking:expired / payment:updated.
  useEffect(() => {
    const token = getAccessToken();
    if (!isAuthenticated || !token || !tenant?._id || !activeBooking?._id) {
      return;
    }
    const socket = getOrCreateSocket({ token });
    if (!socket) {
      return;
    }

    socket.emit('subscribe:customer', { tenantId: tenant._id }, (_ack: SocketAckResponse) => {
      // Subscribed
    });

    const handleBookingConfirmed = (evt: { bookingId?: string }) => {
      if (!evt?.bookingId || evt.bookingId === activeBooking._id) {
        setLiveStatusNotice('Your payment was confirmed and your appointment is booked.');
        void queryClient.invalidateQueries({
          queryKey: ['bookings', 'checkout-status', tenant._id, activeBooking._id],
        });
      }
    };

    const handleBookingExpired = (evt: { bookingId?: string }) => {
      if (!evt?.bookingId || evt.bookingId === activeBooking._id) {
        setLiveStatusNotice('Your checkout hold expired before payment completed.');
        void queryClient.invalidateQueries({
          queryKey: ['bookings', 'checkout-status', tenant._id, activeBooking._id],
        });
      }
    };

    const handlePaymentUpdated = (evt: { bookingId?: string; status?: string }) => {
      if (!evt?.bookingId || evt.bookingId === activeBooking._id) {
        setLiveStatusNotice(`Payment status updated: ${evt.status ?? 'UPDATED'}`);
        void queryClient.invalidateQueries({
          queryKey: ['bookings', 'checkout-status', tenant._id, activeBooking._id],
        });
      }
    };

    socket.on('booking:confirmed', handleBookingConfirmed);
    socket.on('booking:expired', handleBookingExpired);
    socket.on('payment:updated', handlePaymentUpdated);

    return () => {
      socket.off('booking:confirmed', handleBookingConfirmed);
      socket.off('booking:expired', handleBookingExpired);
      socket.off('payment:updated', handlePaymentUpdated);
    };
  }, [isAuthenticated, tenant?._id, activeBooking?._id, queryClient]);

  const holdAndPayMutation = useMutation({
    mutationFn: async () => {
      if (!tenant || !selectedSlot || !selectedServiceId || !selectedProviderId) {
        throw new Error('Please select a service, provider, and time slot.');
      }

      const alreadyMember = memberships.some((m) => m.tenantId === tenant._id);
      if (!alreadyMember) {
        await joinTenant(tenant.slug);
      }

      const holdResult = await apiFetch<{ booking: BookingDto; idempotentReplay: boolean }>(
        `/api/v1/tenants/${tenant._id}/bookings`,
        {
          method: 'POST',
          idempotencyKey,
          body: {
            providerId: selectedProviderId,
            serviceId: selectedServiceId,
            serviceStartUtc: selectedSlot.slotStartUtc,
            gateway: selectedGateway,
            ...(notes.trim() ? { notes: notes.trim() } : {}),
          },
        },
      );

      const sessionResult = await apiFetch<{
        booking: BookingDto;
        payment: PaymentDto;
        paymentSession: PaymentSessionDto;
      }>(`/api/v1/bookings/${holdResult.booking._id}/payment-session`, {
        method: 'POST',
        tenantId: tenant._id,
        body: { gateway: selectedGateway },
      });

      return sessionResult;
    },
    onSuccess: (res) => {
      setActiveBooking(res.booking);
      setActivePayment(res.payment);
      setPaymentSession(res.paymentSession);
      void queryClient.invalidateQueries({ queryKey: availabilityQueryKey });
    },
  });

  const switchGatewayMutation = useMutation({
    mutationFn: async (nextGateway: PaymentGatewayName) => {
      if (!tenant || !activeBooking) {
        throw new Error('No active booking hold.');
      }
      return apiFetch<{
        booking: BookingDto;
        payment: PaymentDto;
        paymentSession: PaymentSessionDto;
      }>(`/api/v1/bookings/${activeBooking._id}/payment-session`, {
        method: 'POST',
        tenantId: tenant._id,
        body: { gateway: nextGateway },
      });
    },
    onSuccess: (res) => {
      setSelectedGateway(res.paymentSession.gateway);
      setActiveBooking(res.booking);
      setActivePayment(res.payment);
      setPaymentSession(res.paymentSession);
      toast.info(`Switched checkout to ${formatGatewayLabel(res.paymentSession.gateway)}.`);
    },
    onError: (err) => {
      toast.error(
        err instanceof ApiError ? err.message : 'Unable to switch payment method.',
      );
    },
  });

  if (tenantQuery.isLoading) {
    return (
      <div className="space-y-6" aria-label="Loading booking checkout">
        <Skeleton className="h-6 w-44" />
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-8">
            <Skeleton className="h-40 w-full rounded-xl" />
            <Skeleton className="h-72 w-full rounded-xl" />
          </div>
          <div className="lg:col-span-4">
            <Skeleton className="h-96 w-full rounded-xl" />
          </div>
        </div>
      </div>
    );
  }

  if (tenantQuery.isError || !tenant) {
    return (
      <Alert variant="error" title="Workspace unavailable">
        {tenantQuery.error instanceof ApiError
          ? tenantQuery.error.message
          : 'Could not load booking storefront.'}
      </Alert>
    );
  }

  const brandColor = resolveBrandColor(tenant.branding?.primaryColor);
  const countdown =
    activeBooking?.status === 'PENDING_PAYMENT'
      ? formatCountdown(activeBooking.hold.expiresAt, nowMs)
      : null;
  const countdownVariant =
    countdown && countdown.remainingSec < 60
      ? 'danger'
      : countdown && countdown.remainingSec < 120
        ? 'warning'
        : 'info';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link
            to={`/t/${tenant.slug}`}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 transition-colors hover:text-slate-900"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back to {tenant.name}</span>
          </Link>
          <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
            Schedule Appointment
          </h1>
        </div>
        <Badge variant="info">{providerTimezone}</Badge>
      </div>

      {/* 2-Column Cal.com Layout */}
      <div className="grid items-start gap-6 lg:grid-cols-12">
        {/* Left / Center Column: Service, Provider, Date Strip & Slots */}
        <div className="space-y-6 lg:col-span-7 xl:col-span-8">
          <Card className="overflow-hidden">
            <div
              className="h-1.5 w-full"
              style={{ backgroundColor: brandColor }}
              aria-hidden="true"
            />
            <CardHeader>
              <CardTitle className="text-base">1. Service &amp; Specialist</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Select
                  label="Service"
                  value={selectedServiceId}
                  disabled={Boolean(activeBooking)}
                  onChange={(e) => {
                    setSelectedServiceId(e.target.value);
                    setSelectedSlot(null);
                    setIdempotencyKey(createIdempotencyKey());
                  }}
                  options={services.map((s) => ({
                    value: s._id,
                    label: `${s.name} (${formatMinutesLabel(s.durationMinutes)} · ${formatMoney(s.priceMinor, s.currency)})`,
                  }))}
                />
                <Select
                  label="Provider"
                  value={selectedProviderId}
                  disabled={Boolean(activeBooking) || eligibleProviders.length === 0}
                  onChange={(e) => {
                    setSelectedProviderId(e.target.value);
                    setSelectedSlot(null);
                    setIdempotencyKey(createIdempotencyKey());
                  }}
                  options={
                    eligibleProviders.length > 0
                      ? eligibleProviders.map((p) => ({
                          value: p._id,
                          label: p.specialty ? `${p.displayName} (${p.specialty})` : p.displayName,
                        }))
                      : [{ value: '', label: 'No providers assigned to this service' }]
                  }
                />
              </div>

              {selectedProvider?.bio ? (
                <p className="rounded-lg border border-slate-100 bg-slate-50 px-3.5 py-2.5 text-xs leading-relaxed text-slate-600">
                  <strong className="font-semibold text-slate-900">
                    {selectedProvider.displayName}:
                  </strong>{' '}
                  {selectedProvider.bio}
                </p>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Calendar className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                <span>2. Select Date &amp; Time</span>
              </CardTitle>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void availabilityQuery.refetch()}
                disabled={availabilityQuery.isFetching}
              >
                <RefreshCw
                  className={cn(
                    'h-4 w-4',
                    availabilityQuery.isFetching ? 'animate-spin' : undefined,
                  )}
                  aria-hidden="true"
                />
                <span>Refresh</span>
              </Button>
            </CardHeader>

            <CardContent className="space-y-5">
              {/* 7-Day Horizontal Date Strip + Jump-to-Date */}
              <div className="space-y-3">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                  <p className="text-xs font-medium text-slate-600">
                    Times shown in{' '}
                    <span className="font-semibold text-slate-900">{providerTimezone}</span>
                  </p>
                  <div className="w-full sm:w-44">
                    <label
                      htmlFor="checkout-jump-date"
                      className="mb-1 block text-xs font-medium text-slate-700"
                    >
                      Jump to date
                    </label>
                    <input
                      id="checkout-jump-date"
                      type="date"
                      value={selectedDate}
                      min={todayInProviderZone}
                      disabled={Boolean(activeBooking)}
                      onChange={(e) => {
                        if (!e.target.value) return;
                        setSelectedDate(e.target.value);
                        setSelectedSlot(null);
                        setIdempotencyKey(createIdempotencyKey());
                      }}
                      className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:bg-slate-100"
                    />
                  </div>
                </div>

                <div
                  role="group"
                  aria-label="Upcoming 7 days"
                  className="grid grid-cols-4 gap-2 sm:grid-cols-7"
                >
                  {dateStrip.map((day) => {
                    const isSelected = selectedDate === day.dateKey;
                    return (
                      <button
                        key={day.dateKey}
                        type="button"
                        aria-pressed={isSelected}
                        disabled={Boolean(activeBooking)}
                        onClick={() => {
                          setSelectedDate(day.dateKey);
                          setSelectedSlot(null);
                          setIdempotencyKey(createIdempotencyKey());
                        }}
                        className={cn(
                          'flex flex-col items-center rounded-xl border px-2 py-2.5 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F766E] disabled:cursor-not-allowed disabled:opacity-60',
                          isSelected
                            ? 'border-[#0F766E] bg-[#0F766E] text-white shadow-xs'
                            : 'border-slate-200 bg-slate-50/70 text-slate-800 hover:border-[#0F766E]/60 hover:bg-white',
                        )}
                      >
                        <span className="text-[11px] font-medium opacity-85">
                          {day.isToday ? 'Today' : day.weekday}
                        </span>
                        <span className="mt-0.5 tabular-nums font-display text-base font-bold">
                          {day.dayNumber}
                        </span>
                        <span className="text-[11px] opacity-85">{day.month}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {availabilityQuery.isLoading ? (
                <div className="space-y-3 py-2" aria-label="Loading available times">
                  <Skeleton className="h-4 w-28" />
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {Array.from({ length: 8 }).map((_, idx) => (
                      <Skeleton key={idx} className="h-10 w-full rounded-lg" />
                    ))}
                  </div>
                </div>
              ) : availabilityQuery.isError ? (
                <Alert variant="error" title="Could not load availability">
                  {availabilityQuery.error instanceof ApiError
                    ? availabilityQuery.error.message
                    : 'Failed to fetch available times.'}
                </Alert>
              ) : filteredDaySlots.length === 0 ? (
                <EmptyState
                  icon={<Clock className="h-5 w-5" aria-hidden="true" />}
                  title="No open slots on this date"
                  description="Try choosing another day from the strip above or switching specialists."
                />
              ) : (
                <div className="space-y-5 pt-1">
                  <SlotGroup
                    title="Morning"
                    icon="morning"
                    slots={groupedSlots.morning}
                    timeZone={providerTimezone}
                    selectedSlotUtc={selectedSlot?.slotStartUtc ?? null}
                    disabled={Boolean(activeBooking)}
                    onSelect={(slot) => {
                      setSelectedSlot(slot);
                      setIdempotencyKey(createIdempotencyKey());
                    }}
                  />
                  <SlotGroup
                    title="Afternoon"
                    icon="afternoon"
                    slots={groupedSlots.afternoon}
                    timeZone={providerTimezone}
                    selectedSlotUtc={selectedSlot?.slotStartUtc ?? null}
                    disabled={Boolean(activeBooking)}
                    onSelect={(slot) => {
                      setSelectedSlot(slot);
                      setIdempotencyKey(createIdempotencyKey());
                    }}
                  />
                  <SlotGroup
                    title="Evening"
                    icon="evening"
                    slots={groupedSlots.evening}
                    timeZone={providerTimezone}
                    selectedSlotUtc={selectedSlot?.slotStartUtc ?? null}
                    disabled={Boolean(activeBooking)}
                    onSelect={(slot) => {
                      setSelectedSlot(slot);
                      setIdempotencyKey(createIdempotencyKey());
                    }}
                  />
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Right Column: Sticky Booking Summary & Payment */}
        <div className="lg:sticky lg:top-24 lg:col-span-5 xl:col-span-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <CreditCard className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                <span>3. Summary &amp; Checkout</span>
              </CardTitle>
            </CardHeader>

            <CardContent className="space-y-5">
              {/* Appointment Summary Box */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-4 text-sm">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-slate-500">{tenant.name}</p>
                    <p className="mt-0.5 font-display text-base font-semibold text-slate-900">
                      {activeBooking
                        ? activeBooking.serviceSnapshot.name
                        : selectedService?.name ?? 'Select a service'}
                    </p>
                    <p className="text-xs text-slate-600">
                      with{' '}
                      {activeBooking
                        ? activeBooking.providerSnapshot.displayName
                        : selectedProvider?.displayName ?? 'Select a provider'}
                    </p>
                  </div>
                  {activeBooking || selectedService ? (
                    <span className="tabular-nums font-display text-base font-bold text-slate-900">
                      {activeBooking
                        ? formatMoney(
                            activeBooking.pricing.totalMinor,
                            activeBooking.pricing.currency,
                          )
                        : formatMoney(
                            selectedService!.priceMinor,
                            selectedService!.currency,
                          )}
                    </span>
                  ) : null}
                </div>

                {activeBooking ? (
                  <div className="mt-3 border-t border-slate-200/80 pt-3 text-xs text-slate-700">
                    <p className="font-medium text-slate-900">
                      {formatDateInZone(
                        activeBooking.serviceStartUtc,
                        activeBooking.providerTimezone,
                      )}{' '}
                      at{' '}
                      <span className="tabular-nums">
                        {formatTimeInZone(
                          activeBooking.serviceStartUtc,
                          activeBooking.providerTimezone,
                        )}
                      </span>
                    </p>
                    <p className="mt-0.5 text-slate-600">
                      {formatMinutesLabel(activeBooking.serviceSnapshot.durationMinutes)} ·{' '}
                      {activeBooking.providerTimezone}
                    </p>
                  </div>
                ) : selectedSlot ? (
                  <div className="mt-3 border-t border-slate-200/80 pt-3 text-xs text-slate-700">
                    <p className="font-medium text-slate-900">
                      {formatDateInZone(selectedSlot.slotStartUtc, providerTimezone)} at{' '}
                      <span className="tabular-nums">
                        {formatTimeInZone(selectedSlot.slotStartUtc, providerTimezone)}
                      </span>
                    </p>
                    <p className="mt-0.5 text-slate-600">
                      {selectedService
                        ? `${formatMinutesLabel(selectedService.durationMinutes)} · `
                        : ''}
                      {providerTimezone}
                    </p>
                  </div>
                ) : (
                  <p className="mt-3 border-t border-slate-200/80 pt-3 text-xs text-slate-500">
                    Choose an available time slot on the left to continue.
                  </p>
                )}
              </div>

              {!isAuthenticated ? (
                <Alert variant="warning" title="Sign in to reserve this time">
                  <div className="mt-2 space-y-3">
                    <p className="text-xs text-amber-950">
                      Sign in or create an account to hold your slot and complete payment.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Link
                        to="/login"
                        state={{ from: location }}
                        className={buttonClassName({ variant: 'primary', size: 'sm' })}
                      >
                        Sign In
                      </Link>
                      <Link
                        to="/register"
                        state={{ from: location }}
                        className={buttonClassName({ variant: 'secondary', size: 'sm' })}
                      >
                        Create Account
                      </Link>
                    </div>
                  </div>
                </Alert>
              ) : !activeBooking ? (
                <div className="space-y-4">
                  {/* Payment Method Selector */}
                  <div className="space-y-2">
                    <span className="block text-sm font-medium text-slate-800">
                      Payment method
                    </span>
                    <div className="grid gap-2">
                      {tenant.enabledGateways.map((gw) => {
                        const active = selectedGateway === gw;
                        return (
                          <button
                            key={gw}
                            type="button"
                            aria-pressed={active}
                            onClick={() => setSelectedGateway(gw)}
                            className={cn(
                              'flex items-center justify-between rounded-lg border px-3.5 py-2.5 text-left text-sm font-medium transition-colors',
                              active
                                ? 'border-[#0F766E] bg-teal-50/70 text-slate-900'
                                : 'border-slate-300 bg-white text-slate-700 hover:border-slate-400',
                            )}
                          >
                            <span>{formatGatewayLabel(gw)}</span>
                            <span
                              className={cn(
                                'h-4 w-4 rounded-full border-2',
                                active
                                  ? 'border-[#0F766E] bg-[#0F766E]'
                                  : 'border-slate-300 bg-white',
                              )}
                              aria-hidden="true"
                            />
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <Textarea
                    label="Notes for your provider (optional)"
                    placeholder="Share any context or special requests..."
                    maxLength={500}
                    rows={2}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                  />

                  {holdAndPayMutation.isError ? (
                    <Alert variant="error" title="Could not reserve slot">
                      {holdAndPayMutation.error instanceof ApiError
                        ? holdAndPayMutation.error.message
                        : 'An unexpected error occurred.'}
                    </Alert>
                  ) : null}

                  <Button
                    size="lg"
                    className="w-full"
                    disabled={!selectedSlot || !selectedService || !selectedProvider}
                    loading={holdAndPayMutation.isPending}
                    onClick={() => holdAndPayMutation.mutate()}
                  >
                    <span>
                      Hold Slot &amp; Pay{' '}
                      {selectedService
                        ? formatMoney(selectedService.priceMinor, selectedService.currency)
                        : ''}
                    </span>
                  </Button>

                  <p className="text-center text-xs text-slate-500">
                    Your slot will be held for {tenant.bookingSettings.defaultHoldMinutes} minutes
                    while you complete checkout.
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  {liveStatusNotice ? (
                    <Alert variant="info">{liveStatusNotice}</Alert>
                  ) : null}

                  {/* Hold / Status Pill */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs font-medium text-slate-600">
                      {activeBooking.bookingCode}
                    </span>

                    {activeBooking.status === 'PENDING_PAYMENT' && countdown ? (
                      <Badge variant={countdownVariant} className="gap-1.5 px-3 py-1 tabular-nums">
                        <Timer className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {countdown.remainingSec > 0
                            ? `Hold expires in ${countdown.label}`
                            : 'Hold timer elapsed — awaiting confirmation'}
                        </span>
                      </Badge>
                    ) : activeBooking.status === 'CONFIRMED' ? (
                      <Badge variant="success" className="gap-1.5 px-3 py-1">
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Confirmed</span>
                      </Badge>
                    ) : (
                      <Badge variant="danger">{activeBooking.status}</Badge>
                    )}
                  </div>

                  {/* Active Payment Session while PENDING_PAYMENT */}
                  {activeBooking.status === 'PENDING_PAYMENT' && paymentSession ? (
                    <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
                      {tenant.enabledGateways.length > 1 ? (
                        <div className="space-y-2">
                          <span className="block text-xs font-medium text-slate-700">
                            Switch payment method
                          </span>
                          <div className="grid grid-cols-2 gap-2">
                            {tenant.enabledGateways.map((gw) => {
                              const isCurrent = paymentSession.gateway === gw;
                              return (
                                <button
                                  key={gw}
                                  type="button"
                                  disabled={isCurrent || switchGatewayMutation.isPending}
                                  aria-pressed={isCurrent}
                                  onClick={() => switchGatewayMutation.mutate(gw)}
                                  className={cn(
                                    'rounded-lg border px-2.5 py-2 text-xs font-semibold transition-colors disabled:cursor-default',
                                    isCurrent
                                      ? 'border-[#0F766E] bg-teal-50 text-[#0F766E]'
                                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 hover:bg-white',
                                  )}
                                >
                                  {gw === 'STRIPE' ? 'Stripe' : 'Razorpay'}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ) : null}

                      <div className="flex items-center justify-between text-xs text-slate-600">
                        <span className="font-semibold text-slate-900">
                          {formatGatewayLabel(paymentSession.gateway)}
                        </span>
                        <span className="inline-flex items-center gap-1.5 text-[#0F766E]">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          <span>Live confirmation</span>
                        </span>
                      </div>

                      {paymentSession.gateway === 'STRIPE' &&
                      typeof paymentSession.clientPayload?.clientSecret === 'string' &&
                      paymentSession.clientPayload.clientSecret ? (
                        <StripeCheckoutWidget
                          clientSecret={paymentSession.clientPayload.clientSecret}
                          amountMinor={activeBooking.pricing.totalMinor}
                          currency={activeBooking.pricing.currency}
                          onSubmitted={() => {
                            setLiveStatusNotice(
                              'Payment submitted. Finalizing your booking confirmation...',
                            );
                            void bookingStatusQuery.refetch();
                          }}
                        />
                      ) : null}

                      {paymentSession.gateway === 'RAZORPAY' &&
                      paymentSession.gatewayOrderId ? (
                        <RazorpayCheckoutWidget
                          keyId={
                            typeof paymentSession.clientPayload?.keyId === 'string'
                              ? paymentSession.clientPayload.keyId
                              : undefined
                          }
                          orderId={paymentSession.gatewayOrderId}
                          amountMinor={activeBooking.pricing.totalMinor}
                          currency={activeBooking.pricing.currency}
                          businessName={tenant.name}
                          description={`${activeBooking.serviceSnapshot.name} · ${activeBooking.bookingCode}`}
                          customerName={activeBooking.customerSnapshot.fullName}
                          customerEmail={activeBooking.customerSnapshot.email}
                          onSubmitted={() => {
                            setLiveStatusNotice(
                              'Payment authorized. Finalizing your booking confirmation...',
                            );
                            void bookingStatusQuery.refetch();
                          }}
                        />
                      ) : null}
                    </div>
                  ) : null}

                  {activeBooking.status === 'CONFIRMED' ? (
                    <Alert variant="success" title="Appointment Confirmed">
                      <div className="space-y-3">
                        <p>
                          Your payment succeeded and your slot is locked in. We’ve sent a
                          confirmation to {activeBooking.customerSnapshot.email}.
                        </p>
                        <Link
                          to="/customer"
                          className={buttonClassName({ variant: 'primary', size: 'sm' })}
                        >
                          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>View in My Bookings</span>
                        </Link>
                      </div>
                    </Alert>
                  ) : null}

                  {(activeBooking.status === 'EXPIRED' ||
                    activeBooking.status === 'PAYMENT_FAILED') && (
                    <Alert variant="error" title="Hold no longer active">
                      <div className="mt-1 space-y-3">
                        <p className="inline-flex items-center gap-1.5 text-xs">
                          <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                          <span>
                            This hold expired or payment failed. Select another open slot to book
                            again.
                          </span>
                        </p>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            setActiveBooking(null);
                            setActivePayment(null);
                            setPaymentSession(null);
                            setSelectedSlot(null);
                            setLiveStatusNotice(null);
                            setIdempotencyKey(createIdempotencyKey());
                            void availabilityQuery.refetch();
                          }}
                        >
                          Pick Another Slot
                        </Button>
                      </div>
                    </Alert>
                  )}

                  {/* Subtle Collapsible Payment Reference */}
                  <details className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs text-slate-600">
                    <summary className="flex cursor-pointer list-none items-center justify-between font-medium text-slate-700">
                      <span>Payment Reference</span>
                      <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                    </summary>
                    <div className="mt-2 space-y-1 border-t border-slate-200 pt-2 font-mono text-[11px] break-all">
                      <div>Request Ref: {idempotencyKey}</div>
                      {paymentSession?.gatewayOrderId ? (
                        <div>Order ID: {paymentSession.gatewayOrderId}</div>
                      ) : null}
                      {paymentSession?.gatewayPaymentIntentId ? (
                        <div>Intent ID: {paymentSession.gatewayPaymentIntentId}</div>
                      ) : null}
                      {activePayment ? (
                        <div>
                          Status: {activePayment.status} (Attempt #{activePayment.attemptNumber})
                        </div>
                      ) : null}
                    </div>
                  </details>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
