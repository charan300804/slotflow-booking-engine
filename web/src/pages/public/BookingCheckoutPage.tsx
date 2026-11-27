import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Clock,
  CreditCard,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Timer,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  RazorpayCheckoutWidget,
  StripeCheckoutWidget,
} from '../../components/GatewayCheckout';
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
import { ApiError, apiFetch, apiFetchPaginated, getAccessToken } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import {
  bindSocketReconnectInvalidation,
  getOrCreateSocket,
  type SocketAckResponse,
} from '../../lib/socket';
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

function getTodayLocalIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatCountdown(expiresAtIso: string, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.parse(expiresAtIso) - nowMs) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `idem-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export function BookingCheckoutPage() {
  const { tenantSlug } = useParams<{ tenantSlug: string }>();
  const [searchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const { isAuthenticated, memberships, joinTenant } = useAuth();

  const [selectedServiceId, setSelectedServiceId] = useState(searchParams.get('serviceId') ?? '');
  const [selectedProviderId, setSelectedProviderId] = useState(
    searchParams.get('providerId') ?? '',
  );
  const [selectedDate, setSelectedDate] = useState(getTodayLocalIso);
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
    if (tenant && tenant.enabledGateways.length > 0) {
      if (!tenant.enabledGateways.includes(selectedGateway)) {
        setSelectedGateway(tenant.enabledGateways[0]!);
      }
    }
  }, [tenant, selectedGateway]);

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

  const dateRange = useMemo(() => {
    const start = new Date(`${selectedDate}T00:00:00.000Z`);
    if (Number.isNaN(start.getTime())) {
      const fallback = new Date();
      return {
        fromUtc: fallback.toISOString(),
        toUtc: new Date(fallback.getTime() + 2 * 24 * 60 * 60 * 1000).toISOString(),
      };
    }
    // Pad by -12h/+36h around the selected UTC date so provider timezones east/west of UTC are covered cleanly (max 14 days).
    const from = new Date(start.getTime() - 12 * 60 * 60 * 1000);
    const to = new Date(start.getTime() + 36 * 60 * 60 * 1000);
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

  // Countdown tick for active PENDING_PAYMENT hold
  useEffect(() => {
    if (!activeBooking || activeBooking.status !== 'PENDING_PAYMENT') {
      return;
    }
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeBooking]);

  // Fallback polling for active booking status while PENDING_PAYMENT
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

  // Socket.IO customer room listener for instant booking:confirmed / payment:updated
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
      // Subscribed to customer room
    });

    const handleBookingConfirmed = (evt: { bookingId?: string }) => {
      if (!evt?.bookingId || evt.bookingId === activeBooking._id) {
        setLiveStatusNotice('Booking confirmed via live payment webhook.');
        void queryClient.invalidateQueries({
          queryKey: ['bookings', 'checkout-status', tenant._id, activeBooking._id],
        });
      }
    };

    const handleBookingExpired = (evt: { bookingId?: string }) => {
      if (!evt?.bookingId || evt.bookingId === activeBooking._id) {
        setLiveStatusNotice('Booking hold expired.');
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

  const selectedService = services.find((s) => s._id === selectedServiceId) ?? null;
  const selectedProvider = eligibleProviders.find((p) => p._id === selectedProviderId) ?? null;
  const slots = availabilityQuery.data?.slots ?? [];

  if (tenantQuery.isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Spinner size="lg" />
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

  const holdExpiredLocally =
    activeBooking?.status === 'PENDING_PAYMENT' &&
    Date.parse(activeBooking.hold.expiresAt) <= nowMs;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link
            to={`/t/${tenant.slug}`}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back to {tenant.name}</span>
          </Link>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">Book an Appointment</h1>
        </div>
        <Badge variant="info">{tenant.timezone}</Badge>
      </div>

      {/* Step 1: Select Service & Provider */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Step 1: Choose Service &amp; Provider</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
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
              label: `${s.name} (${s.durationMinutes}m · ${formatMoney(s.priceMinor, s.currency)})`,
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
        </CardContent>
      </Card>

      {/* Step 2: Date Picker & Live Slot Grid */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4">
          <CardTitle className="flex items-center gap-2 text-base">
            <Calendar className="h-4 w-4 text-blue-700" aria-hidden="true" />
            <span>Step 2: Pick Date &amp; Available Slot</span>
          </CardTitle>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void availabilityQuery.refetch()}
            disabled={availabilityQuery.isFetching}
          >
            <RefreshCw
              className={`h-4 w-4 ${availabilityQuery.isFetching ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Refresh</span>
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="max-w-xs">
            <Input
              type="date"
              label="Date"
              value={selectedDate}
              min={getTodayLocalIso()}
              disabled={Boolean(activeBooking)}
              onChange={(e) => {
                setSelectedDate(e.target.value);
                setSelectedSlot(null);
                setIdempotencyKey(createIdempotencyKey());
              }}
            />
          </div>

          {availabilityQuery.isLoading ? (
            <div className="flex items-center gap-2 py-6 text-sm text-slate-600">
              <Spinner size="sm" />
              <span>Loading available slots...</span>
            </div>
          ) : availabilityQuery.isError ? (
            <Alert variant="error" title="Could not load availability">
              {availabilityQuery.error instanceof ApiError
                ? availabilityQuery.error.message
                : 'Failed to fetch slots.'}
            </Alert>
          ) : slots.length === 0 ? (
            <Alert variant="info" title="No open slots">
              No available slots for this provider on the selected window. Try another date or
              provider.
            </Alert>
          ) : (
            <div className="space-y-2">
              <p className="text-xs text-slate-500">
                Provider timezone: {availabilityQuery.data?.providerTimezone} ({slots.length} slots
                available)
              </p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 md:grid-cols-6">
                {slots.map((slot) => {
                  const isSelected = selectedSlot?.slotStartUtc === slot.slotStartUtc;
                  return (
                    <button
                      key={slot.slotStartUtc}
                      type="button"
                      disabled={Boolean(activeBooking)}
                      onClick={() => {
                        setSelectedSlot(slot);
                        setIdempotencyKey(createIdempotencyKey());
                      }}
                      className={`rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors ${
                        isSelected
                          ? 'border-blue-700 bg-blue-700 text-white'
                          : 'border-slate-300 bg-white text-slate-800 hover:border-blue-500 hover:bg-blue-50'
                      } disabled:opacity-60`}
                    >
                      <div className="flex items-center gap-1">
                        <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>{slot.localStartDisplay}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Step 3: Hold & Payment */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <CreditCard className="h-4 w-4 text-blue-700" aria-hidden="true" />
            <span>Step 3: Hold Slot &amp; Complete Payment</span>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-5">
          {!isAuthenticated ? (
            <Alert variant="warning" title="Sign in required to hold a slot">
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <span>Please sign in or create an account to confirm your booking.</span>
                <Link to="/login">
                  <Button size="sm">Sign In</Button>
                </Link>
                <Link to="/register">
                  <Button size="sm" variant="secondary">
                    Create Account
                  </Button>
                </Link>
              </div>
            </Alert>
          ) : !activeBooking ? (
            <div className="space-y-4">
              {selectedService && selectedProvider && selectedSlot ? (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-semibold text-slate-900">
                        {selectedService.name} with {selectedProvider.displayName}
                      </p>
                      <p className="text-xs text-slate-600">
                        Slot: {selectedSlot.localStartDisplay} ({selectedSlot.localOffset})
                      </p>
                    </div>
                    <span className="text-lg font-bold text-slate-900">
                      {formatMoney(selectedService.priceMinor, selectedService.currency)}
                    </span>
                  </div>
                </div>
              ) : (
                <p className="text-sm text-slate-500">
                  Select a service, provider, and time slot above to proceed.
                </p>
              )}

              <div className="grid gap-4 sm:grid-cols-2">
                <Select
                  label="Payment Gateway"
                  value={selectedGateway}
                  onChange={(e) => setSelectedGateway(e.target.value as PaymentGatewayName)}
                  options={tenant.enabledGateways.map((gw) => ({
                    value: gw,
                    label: gw === 'STRIPE' ? 'Stripe (Test Mode)' : 'Razorpay (Test Mode)',
                  }))}
                />
                <Input
                  label="Booking Notes (optional)"
                  placeholder="Any special requests or context..."
                  maxLength={500}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>

              {holdAndPayMutation.isError ? (
                <Alert variant="error" title="Could not create booking hold">
                  {holdAndPayMutation.error instanceof ApiError
                    ? holdAndPayMutation.error.message
                    : 'An unexpected error occurred.'}
                </Alert>
              ) : null}

              <div className="flex items-center justify-between gap-4">
                <span className="text-xs text-slate-500">
                  Idempotency-Key: <code className="font-mono">{idempotencyKey.slice(0, 12)}...</code>
                </span>
                <Button
                  size="lg"
                  disabled={!selectedSlot || !selectedService || !selectedProvider}
                  loading={holdAndPayMutation.isPending}
                  onClick={() => holdAndPayMutation.mutate()}
                >
                  <span>Hold Slot &amp; Pay</span>
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {liveStatusNotice ? (
                <Alert variant="info">{liveStatusNotice}</Alert>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4">
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                    Booking {activeBooking.bookingCode}
                  </p>
                  <p className="text-base font-semibold text-slate-900">
                    {activeBooking.serviceSnapshot.name} · {activeBooking.providerSnapshot.displayName}
                  </p>
                  <p className="text-sm text-slate-600">
                    Total: {formatMoney(activeBooking.pricing.totalMinor, activeBooking.pricing.currency)}
                  </p>
                </div>

                <div className="flex items-center gap-3">
                  {activeBooking.status === 'PENDING_PAYMENT' ? (
                    <Badge variant={holdExpiredLocally ? 'danger' : 'warning'} className="gap-1.5 px-3 py-1">
                      <Timer className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {holdExpiredLocally
                          ? 'Hold Expired'
                          : `Hold expires in ${formatCountdown(activeBooking.hold.expiresAt, nowMs)}`}
                      </span>
                    </Badge>
                  ) : activeBooking.status === 'CONFIRMED' ? (
                    <Badge variant="success" className="gap-1.5 px-3 py-1">
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>CONFIRMED</span>
                    </Badge>
                  ) : (
                    <Badge variant="danger">{activeBooking.status}</Badge>
                  )}
                </div>
              </div>

              {activeBooking.status === 'PENDING_PAYMENT' && paymentSession ? (
                <div className="space-y-4 rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm text-blue-950">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">
                      {paymentSession.gateway} Payment Session Ready
                    </span>
                    <span className="inline-flex items-center gap-1.5 text-xs text-blue-800">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      Awaiting webhook confirmation...
                    </span>
                  </div>
                  <div className="grid gap-1 text-xs text-blue-900">
                    {paymentSession.gatewayOrderId ? (
                      <div>
                        Gateway Order ID:{' '}
                        <code className="font-mono">{paymentSession.gatewayOrderId}</code>
                      </div>
                    ) : null}
                    {paymentSession.gatewayPaymentIntentId ? (
                      <div>
                        Payment Intent ID:{' '}
                        <code className="font-mono">{paymentSession.gatewayPaymentIntentId}</code>
                      </div>
                    ) : null}
                    {activePayment ? (
                      <div>
                        Payment Status: <strong>{activePayment.status}</strong> (Attempt #
                        {activePayment.attemptNumber})
                      </div>
                    ) : null}
                  </div>

                  {!holdExpiredLocally &&
                  paymentSession.gateway === 'STRIPE' &&
                  typeof paymentSession.clientPayload?.clientSecret === 'string' &&
                  paymentSession.clientPayload.clientSecret ? (
                    <StripeCheckoutWidget
                      clientSecret={paymentSession.clientPayload.clientSecret}
                      amountMinor={activeBooking.pricing.totalMinor}
                      currency={activeBooking.pricing.currency}
                      onSubmitted={() => {
                        setLiveStatusNotice('Stripe payment submitted; confirming via webhook...');
                        void bookingStatusQuery.refetch();
                      }}
                    />
                  ) : null}

                  {!holdExpiredLocally &&
                  paymentSession.gateway === 'RAZORPAY' &&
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
                        setLiveStatusNotice('Razorpay payment submitted; confirming via webhook...');
                        void bookingStatusQuery.refetch();
                      }}
                    />
                  ) : null}
                </div>
              ) : null}

              {activeBooking.status === 'CONFIRMED' ? (
                <Alert variant="success" title="Appointment Confirmed">
                  Your payment was captured and your slot is confirmed. View it anytime in{' '}
                  <Link to="/customer" className="font-semibold underline">
                    My Bookings
                  </Link>
                  .
                </Alert>
              ) : null}

              {(activeBooking.status === 'EXPIRED' ||
                activeBooking.status === 'PAYMENT_FAILED' ||
                holdExpiredLocally) && (
                <Alert variant="error" title="Hold no longer active">
                  <div className="mt-1 flex items-center justify-between gap-3">
                    <span className="inline-flex items-center gap-1.5">
                      <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                      Please select a fresh slot to try again.
                    </span>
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
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
