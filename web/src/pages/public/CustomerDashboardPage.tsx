import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CalendarClock,
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  ExternalLink,
  Eye,
  Loader2,
  RefreshCw,
  Timer,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ConfirmDialog, type ConfirmDialogPayload } from '../../components/ConfirmDialog';
import {
  RazorpayCheckoutWidget,
  StripeCheckoutWidget,
} from '../../components/GatewayCheckout';
import { useToast } from '../../components/Toast';
import {
  Alert,
  Badge,
  type BadgeVariant,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Drawer,
  EmptyState,
  Input,
  Select,
  Skeleton,
  Tabs,
  buttonClassName,
  cn,
  formatMoney,
} from '../../components/Ui';
import { ApiError, apiFetch, apiFetchPaginated, getAccessToken } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import {
  formatDateInZone,
  formatDateTimeInZone,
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
  formatCountdown,
  formatGatewayLabel,
  formatMinutesLabel,
  groupSlotsByDayPeriod,
} from './publicUtils';
import {
  type AvailabilityResponseDto,
  type AvailableSlotDto,
  type BookingDto,
  type BookingStatus,
  type PaymentDto,
  type PaymentGatewayName,
  type PaymentSessionDto,
  type PaymentStatus,
  type PublicTenantDto,
} from './types';

type BookingTabId = 'upcoming' | 'pending' | 'past' | 'cancelled' | 'all';

const PAGE_SIZE = 10;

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

function formatBookingStatusLabel(status: BookingStatus): string {
  switch (status) {
    case 'PENDING_PAYMENT':
      return 'Pending Payment';
    case 'CONFIRMED':
      return 'Confirmed';
    case 'CANCELLED':
      return 'Cancelled';
    case 'EXPIRED':
      return 'Expired';
    case 'PAYMENT_FAILED':
      return 'Payment Failed';
    case 'REFUND_PENDING':
      return 'Refund Pending';
    case 'REFUNDED':
      return 'Refunded';
    default:
      return status;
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

const CANCELLED_STATUSES = new Set<BookingStatus>([
  'CANCELLED',
  'EXPIRED',
  'PAYMENT_FAILED',
  'REFUND_PENDING',
  'REFUNDED',
]);

export function CustomerDashboardPage() {
  const { memberships } = useAuth();
  const queryClient = useQueryClient();
  const toast = useToast();

  const activeMemberships = useMemo(
    () => memberships.filter((m) => m.status === 'ACTIVE'),
    [memberships],
  );

  const [selectedTenantId, setSelectedTenantId] = useState<string>('ALL');
  const [sectionView, setSectionView] = useState<'bookings' | 'payments'>('bookings');
  const [activeBookingTab, setActiveBookingTab] = useState<BookingTabId>('upcoming');
  const [bookingPage, setBookingPage] = useState(1);
  const [paymentPage, setPaymentPage] = useState(1);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Drawer & Dialog state
  const [detailBooking, setDetailBooking] = useState<BookingDto | null>(null);
  const [cancelTarget, setCancelTarget] = useState<BookingDto | null>(null);
  const [resumeTarget, setResumeTarget] = useState<BookingDto | null>(null);
  const [resumeSession, setResumeSession] = useState<{
    booking: BookingDto;
    payment: PaymentDto;
    paymentSession: PaymentSessionDto;
  } | null>(null);
  const [rescheduleTarget, setRescheduleTarget] = useState<BookingDto | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState('');
  const [rescheduleSlot, setRescheduleSlot] = useState<AvailableSlotDto | null>(null);
  const [rescheduleReason, setRescheduleReason] = useState('');

  const targetMemberships = useMemo(() => {
    if (selectedTenantId === 'ALL') return activeMemberships;
    return activeMemberships.filter((m) => m.tenantId === selectedTenantId);
  }, [activeMemberships, selectedTenantId]);

  const tenantById = useMemo(() => {
    const map = new Map<string, { name: string; slug: string }>();
    for (const m of activeMemberships) {
      map.set(m.tenantId, { name: m.tenantName, slug: m.tenantSlug });
    }
    return map;
  }, [activeMemberships]);

  const localZone =
    typeof Intl !== 'undefined'
      ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
      : 'UTC';

  // Fetch bookings across joined workspaces.
  const bookingsQuery = useQuery({
    queryKey: ['bookings', 'customer', selectedTenantId, activeMemberships.map((m) => m.tenantId)],
    enabled: targetMemberships.length > 0,
    queryFn: async () => {
      const results = await Promise.all(
        targetMemberships.map((m) =>
          apiFetchPaginated<BookingDto>(`/api/v1/tenants/${m.tenantId}/bookings?limit=100`),
        ),
      );
      return results
        .flatMap((r) => r.data)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    },
  });

  // Fetch payment history across joined workspaces.
  const paymentsQuery = useQuery({
    queryKey: ['payments', 'customer', selectedTenantId, activeMemberships.map((m) => m.tenantId)],
    enabled: targetMemberships.length > 0,
    queryFn: async () => {
      const results = await Promise.all(
        targetMemberships.map((m) =>
          apiFetchPaginated<PaymentDto>('/api/v1/payments?limit=100', {
            tenantId: m.tenantId,
          }),
        ),
      );
      return results
        .flatMap((r) => r.data)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    },
  });

  // Fetch public tenant metadata for cancellation window & enabled gateways when modal/dialog is open.
  const activeModalTenantId =
    cancelTarget?.tenantId ?? resumeTarget?.tenantId ?? rescheduleTarget?.tenantId ?? null;
  const activeModalTenantSlug = activeModalTenantId
    ? tenantById.get(activeModalTenantId)?.slug ?? null
    : null;

  const modalTenantQuery = useQuery({
    queryKey: ['public-tenant', activeModalTenantSlug],
    enabled: Boolean(activeModalTenantSlug),
    queryFn: () =>
      apiFetch<PublicTenantDto>(`/api/v1/t/${encodeURIComponent(activeModalTenantSlug!)}`, {
        skipAuth: true,
      }),
  });

  // Live Socket.IO customer subscription across all active memberships.
  useEffect(() => {
    const token = getAccessToken();
    if (!token || activeMemberships.length === 0) {
      return;
    }

    const socket = getOrCreateSocket({ token });
    if (!socket) {
      return;
    }

    for (const m of activeMemberships) {
      socket.emit('subscribe:customer', { tenantId: m.tenantId }, (_ack: SocketAckResponse) => {
        // Subscribed to customer room
      });
    }

    const invalidateCustomer = () => {
      void queryClient.invalidateQueries({ queryKey: ['bookings', 'customer'] });
      void queryClient.invalidateQueries({ queryKey: ['payments', 'customer'] });
    };

    const handleConfirmed = () => {
      invalidateCustomer();
      toast.success('Your booking has been confirmed.');
    };
    const handleCancelled = () => {
      invalidateCustomer();
    };
    const handleExpired = () => {
      invalidateCustomer();
      toast.info('A pending booking hold expired.');
    };
    const handlePaymentUpdated = () => {
      invalidateCustomer();
    };
    const handleCreated = () => {
      invalidateCustomer();
    };

    socket.on('booking:created', handleCreated);
    socket.on('booking:confirmed', handleConfirmed);
    socket.on('booking:cancelled', handleCancelled);
    socket.on('booking:expired', handleExpired);
    socket.on('payment:updated', handlePaymentUpdated);
    const unbindReconnect = bindSocketReconnectInvalidation(socket, queryClient);

    return () => {
      for (const m of activeMemberships) {
        socket.emit('unsubscribe:customer', { tenantId: m.tenantId });
      }
      socket.off('booking:created', handleCreated);
      socket.off('booking:confirmed', handleConfirmed);
      socket.off('booking:cancelled', handleCancelled);
      socket.off('booking:expired', handleExpired);
      socket.off('payment:updated', handlePaymentUpdated);
      unbindReconnect();
    };
  }, [activeMemberships, queryClient, toast]);

  // Keep a 1s clock while there is any PENDING_PAYMENT booking visible or resume modal open.
  const bookings = bookingsQuery.data ?? [];
  const hasPendingBooking = useMemo(
    () => bookings.some((b) => b.status === 'PENDING_PAYMENT') || Boolean(resumeTarget),
    [bookings, resumeTarget],
  );

  useEffect(() => {
    if (!hasPendingBooking) {
      return;
    }
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasPendingBooking]);

  // Poll active booking while Resume Payment drawer is open.
  const resumeStatusQuery = useQuery({
    queryKey: ['bookings', 'resume-status', resumeTarget?.tenantId, resumeTarget?._id],
    enabled: Boolean(resumeTarget && resumeTarget.status === 'PENDING_PAYMENT'),
    refetchInterval: 4000,
    queryFn: () =>
      apiFetch<{ booking: BookingDto }>(
        `/api/v1/tenants/${resumeTarget!.tenantId}/bookings/${resumeTarget!._id}`,
      ),
  });

  useEffect(() => {
    const latest = resumeStatusQuery.data?.booking;
    if (!latest || !resumeTarget) {
      return;
    }
    if (latest.status !== resumeTarget.status) {
      setResumeTarget(latest);
      void queryClient.invalidateQueries({ queryKey: ['bookings', 'customer'] });
      void queryClient.invalidateQueries({ queryKey: ['payments', 'customer'] });
    }
  }, [resumeStatusQuery.data, resumeTarget, queryClient]);

  // Sync detailBooking with latest query results.
  useEffect(() => {
    if (!detailBooking) {
      return;
    }
    const updated = bookings.find((b) => b._id === detailBooking._id);
    if (updated) {
      setDetailBooking(updated);
    }
  }, [bookings, detailBooking]);

  // Categorize bookings into tabs.
  const tabBuckets = useMemo(() => {
    const upcoming: BookingDto[] = [];
    const pending: BookingDto[] = [];
    const past: BookingDto[] = [];
    const cancelled: BookingDto[] = [];

    for (const b of bookings) {
      if (b.status === 'PENDING_PAYMENT') {
        pending.push(b);
      } else if (CANCELLED_STATUSES.has(b.status)) {
        cancelled.push(b);
      } else if (b.status === 'CONFIRMED') {
        if (Date.parse(b.serviceStartUtc) >= nowMs) {
          upcoming.push(b);
        } else {
          past.push(b);
        }
      }
    }

    return {
      upcoming,
      pending,
      past,
      cancelled,
      all: bookings,
    };
  }, [bookings, nowMs]);

  const activeTabBookings = tabBuckets[activeBookingTab];
  const bookingTotalPages = Math.max(1, Math.ceil(activeTabBookings.length / PAGE_SIZE));
  const safeBookingPage = Math.min(bookingPage, bookingTotalPages);
  const paginatedBookings = useMemo(() => {
    const start = (safeBookingPage - 1) * PAGE_SIZE;
    return activeTabBookings.slice(start, start + PAGE_SIZE);
  }, [activeTabBookings, safeBookingPage]);

  const payments = paymentsQuery.data ?? [];
  const paymentTotalPages = Math.max(1, Math.ceil(payments.length / PAGE_SIZE));
  const safePaymentPage = Math.min(paymentPage, paymentTotalPages);
  const paginatedPayments = useMemo(() => {
    const start = (safePaymentPage - 1) * PAGE_SIZE;
    return payments.slice(start, start + PAGE_SIZE);
  }, [payments, safePaymentPage]);

  // Resume payment session mutation.
  const paymentSessionMutation = useMutation({
    mutationFn: async ({
      booking,
      gateway,
    }: {
      booking: BookingDto;
      gateway?: PaymentGatewayName;
    }) => {
      return apiFetch<{
        booking: BookingDto;
        payment: PaymentDto;
        paymentSession: PaymentSessionDto;
      }>(`/api/v1/bookings/${booking._id}/payment-session`, {
        method: 'POST',
        tenantId: booking.tenantId,
        body: gateway ? { gateway } : {},
      });
    },
    onSuccess: (res) => {
      setResumeSession(res);
      setResumeTarget(res.booking);
    },
    onError: (err) => {
      toast.error(
        err instanceof ApiError ? err.message : 'Unable to start payment session.',
      );
    },
  });

  const openResumePayment = (booking: BookingDto) => {
    setResumeTarget(booking);
    setResumeSession(null);
    paymentSessionMutation.mutate({ booking });
  };

  // Reschedule availability query.
  const rescheduleSlug = rescheduleTarget
    ? tenantById.get(rescheduleTarget.tenantId)?.slug ?? null
    : null;

  const rescheduleDateRange = useMemo(() => {
    if (!rescheduleDate) {
      const now = new Date();
      return {
        fromUtc: now.toISOString(),
        toUtc: new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000).toISOString(),
      };
    }
    const start = new Date(`${rescheduleDate}T00:00:00.000Z`);
    return {
      fromUtc: new Date(start.getTime() - 16 * 60 * 60 * 1000).toISOString(),
      toUtc: new Date(start.getTime() + 40 * 60 * 60 * 1000).toISOString(),
    };
  }, [rescheduleDate]);

  const rescheduleAvailabilityQuery = useQuery({
    queryKey: [
      'availability',
      'reschedule',
      rescheduleSlug,
      rescheduleTarget?.providerId,
      rescheduleTarget?.serviceId,
      rescheduleDate,
    ],
    enabled: Boolean(rescheduleTarget && rescheduleSlug && rescheduleDate),
    queryFn: () => {
      const params = new URLSearchParams({
        providerId: rescheduleTarget!.providerId,
        serviceId: rescheduleTarget!.serviceId,
        fromUtc: rescheduleDateRange.fromUtc,
        toUtc: rescheduleDateRange.toUtc,
      });
      return apiFetch<AvailabilityResponseDto>(
        `/api/v1/t/${encodeURIComponent(rescheduleSlug!)}/availability?${params.toString()}`,
        { skipAuth: true },
      );
    },
  });

  const openRescheduleDrawer = (booking: BookingDto) => {
    setRescheduleTarget(booking);
    setRescheduleDate(getLocalDateKeyInZone(booking.serviceStartUtc, booking.providerTimezone));
    setRescheduleSlot(null);
    setRescheduleReason('');
  };

  const rescheduleMutation = useMutation({
    mutationFn: async () => {
      if (!rescheduleTarget || !rescheduleSlot) {
        throw new Error('Select a new time slot first.');
      }
      return apiFetch<{ booking: BookingDto }>(
        `/api/v1/tenants/${rescheduleTarget.tenantId}/bookings/${rescheduleTarget._id}/reschedule`,
        {
          method: 'POST',
          body: {
            serviceStartUtc: rescheduleSlot.slotStartUtc,
            ...(rescheduleReason.trim() ? { reason: rescheduleReason.trim() } : {}),
          },
        },
      );
    },
    onSuccess: (res) => {
      toast.success(
        `Appointment rescheduled to ${formatDateTimeInZone(res.booking.serviceStartUtc, res.booking.providerTimezone)}.`,
      );
      setRescheduleTarget(null);
      setRescheduleSlot(null);
      setRescheduleReason('');
      void queryClient.invalidateQueries({ queryKey: ['bookings', 'customer'] });
    },
    onError: (err) => {
      toast.error(
        err instanceof ApiError ? err.message : 'Unable to reschedule appointment.',
      );
    },
  });

  // Cancel booking mutation.
  const cancelMutation = useMutation({
    mutationFn: async ({
      tenantId,
      bookingId,
      reason,
    }: {
      tenantId: string;
      bookingId: string;
      reason?: string;
    }) => {
      return apiFetch<{ booking: BookingDto; refundEligible?: boolean }>(
        `/api/v1/tenants/${tenantId}/bookings/${bookingId}/cancel`,
        {
          method: 'POST',
          body: {
            ...(reason ? { reason } : {}),
          },
        },
      );
    },
    onSuccess: (res) => {
      setCancelTarget(null);
      toast.success(
        res.refundEligible
          ? 'Booking cancelled and refund initiated.'
          : 'Booking cancelled.',
      );
      void queryClient.invalidateQueries({ queryKey: ['bookings', 'customer'] });
      void queryClient.invalidateQueries({ queryKey: ['payments', 'customer'] });
    },
    onError: (err) => {
      toast.error(
        err instanceof ApiError ? err.message : 'Unable to cancel booking.',
      );
    },
  });

  const handleConfirmCancel = async (payload: ConfirmDialogPayload) => {
    if (!cancelTarget) return;
    await cancelMutation.mutateAsync({
      tenantId: cancelTarget.tenantId,
      bookingId: cancelTarget._id,
      reason: payload.reason || undefined,
    });
  };

  // Compute cancellation window eligibility copy for the ConfirmDialog.
  const cancelEligibilityInfo = useMemo(() => {
    if (!cancelTarget) {
      return null;
    }
    if (cancelTarget.status === 'PENDING_PAYMENT') {
      return {
        canCancel: true,
        text: 'This hold has not been paid yet. Cancelling releases the slot immediately with no charge.',
      };
    }
    const windowMin =
      modalTenantQuery.data?.bookingSettings?.cancellationWindowMinutes;
    if (typeof windowMin === 'number') {
      const cutoffMs =
        Date.parse(cancelTarget.serviceStartUtc) - windowMin * 60_000;
      const withinWindow = Date.now() <= cutoffMs;
      return {
        canCancel: withinWindow,
        text: withinWindow
          ? `Refund eligible: cancellations made at least ${formatMinutesLabel(windowMin)} before the appointment qualify for a full refund.`
          : `Cancellation window closed: this business requires cancelling at least ${formatMinutesLabel(windowMin)} before your appointment start time.`,
      };
    }
    return {
      canCancel: true,
      text: 'Cancelling an eligible confirmed appointment initiates a refund back to your original payment method.',
    };
  }, [cancelTarget, modalTenantQuery.data]);

  const rescheduleTimezone = rescheduleTarget?.providerTimezone || 'UTC';
  const rescheduleDateStrip = useMemo(
    () => buildUpcomingDateStrip(rescheduleTimezone, 7),
    [rescheduleTimezone],
  );
  const rescheduleFilteredSlots = useMemo(() => {
    const raw = rescheduleAvailabilityQuery.data?.slots ?? [];
    return raw.filter(
      (slot) =>
        getLocalDateKeyInZone(slot.slotStartUtc, rescheduleTimezone) === rescheduleDate,
    );
  }, [rescheduleAvailabilityQuery.data?.slots, rescheduleTimezone, rescheduleDate]);
  const rescheduleGroupedSlots = useMemo(
    () => groupSlotsByDayPeriod(rescheduleFilteredSlots, rescheduleTimezone),
    [rescheduleFilteredSlots, rescheduleTimezone],
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <span className="text-xs font-semibold uppercase tracking-wider text-[#0F766E]">
            Customer Portal
          </span>
          <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
            My Bookings &amp; Payments
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Manage upcoming appointments, finish pending checkouts, reschedule, or review receipts.
          </p>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="w-full sm:w-60">
            <Select
              label="Workspace"
              value={selectedTenantId}
              onChange={(e) => {
                setSelectedTenantId(e.target.value);
                setBookingPage(1);
                setPaymentPage(1);
              }}
              options={[
                { value: 'ALL', label: 'All Businesses' },
                ...activeMemberships.map((m) => ({
                  value: m.tenantId,
                  label: m.tenantName,
                })),
              ]}
            />
          </div>
          <Link
            to="/discover"
            className={buttonClassName({
              variant: 'primary',
              size: 'md',
              className: 'shrink-0',
            })}
          >
            <CalendarPlus className="h-4 w-4" aria-hidden="true" />
            <span>Book New</span>
          </Link>
        </div>
      </div>

      {/* View Switcher: Bookings vs Payment History */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="group"
          aria-label="Dashboard view"
          className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-2xs"
        >
          <button
            type="button"
            aria-pressed={sectionView === 'bookings'}
            onClick={() => setSectionView('bookings')}
            className={cn(
              'inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors',
              sectionView === 'bookings'
                ? 'bg-[#0F766E] text-white'
                : 'text-slate-700 hover:text-slate-900',
            )}
          >
            <CalendarClock className="h-4 w-4" aria-hidden="true" />
            <span>Appointments ({bookings.length})</span>
          </button>
          <button
            type="button"
            aria-pressed={sectionView === 'payments'}
            onClick={() => setSectionView('payments')}
            className={cn(
              'inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors',
              sectionView === 'payments'
                ? 'bg-[#0F766E] text-white'
                : 'text-slate-700 hover:text-slate-900',
            )}
          >
            <CreditCard className="h-4 w-4" aria-hidden="true" />
            <span>Payment History ({payments.length})</span>
          </button>
        </div>

        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            void bookingsQuery.refetch();
            void paymentsQuery.refetch();
          }}
          disabled={bookingsQuery.isFetching || paymentsQuery.isFetching}
        >
          <RefreshCw
            className={cn(
              'h-4 w-4',
              bookingsQuery.isFetching || paymentsQuery.isFetching
                ? 'animate-spin'
                : undefined,
            )}
            aria-hidden="true"
          />
          <span>Refresh</span>
        </Button>
      </div>

      {activeMemberships.length === 0 ? (
        <EmptyState
          icon={<CalendarClock className="h-6 w-6" aria-hidden="true" />}
          title="No appointments yet"
          description="Explore clinics, coaches, and studios on SlotFlow to book your first appointment."
          action={
            <Link
              to="/discover"
              className={buttonClassName({ variant: 'primary', size: 'md' })}
            >
              Discover Businesses
            </Link>
          }
        />
      ) : sectionView === 'bookings' ? (
        <div className="space-y-5">
          <Tabs
            ariaLabel="Filter appointments by status"
            activeTab={activeBookingTab}
            onChange={(tabId) => {
              setActiveBookingTab(tabId as BookingTabId);
              setBookingPage(1);
            }}
            items={[
              { id: 'upcoming', label: 'Upcoming', count: tabBuckets.upcoming.length },
              {
                id: 'pending',
                label: 'Pending Payment',
                count: tabBuckets.pending.length,
              },
              { id: 'past', label: 'Past', count: tabBuckets.past.length },
              { id: 'cancelled', label: 'Cancelled', count: tabBuckets.cancelled.length },
              { id: 'all', label: 'All', count: tabBuckets.all.length },
            ]}
          />

          {bookingsQuery.isLoading ? (
            <div className="space-y-3" aria-label="Loading appointments">
              <Skeleton className="h-32 w-full rounded-xl" />
              <Skeleton className="h-32 w-full rounded-xl" />
              <Skeleton className="h-32 w-full rounded-xl" />
            </div>
          ) : bookingsQuery.isError ? (
            <Alert variant="error" title="Failed to load bookings">
              {bookingsQuery.error instanceof ApiError
                ? bookingsQuery.error.message
                : 'Could not fetch your bookings.'}
            </Alert>
          ) : activeTabBookings.length === 0 ? (
            <EmptyState
              icon={<CalendarClock className="h-5 w-5" aria-hidden="true" />}
              title={`No ${activeBookingTab === 'all' ? '' : activeBookingTab} appointments`}
              description="Appointments matching this filter will appear here."
              action={
                activeBookingTab !== 'all' && bookings.length > 0 ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setActiveBookingTab('all');
                      setBookingPage(1);
                    }}
                  >
                    View all appointments
                  </Button>
                ) : (
                  <Link
                    to="/discover"
                    className={buttonClassName({ variant: 'secondary', size: 'sm' })}
                  >
                    Browse Businesses
                  </Link>
                )
              }
            />
          ) : (
            <>
              <div className="space-y-3">
                {paginatedBookings.map((booking) => {
                  const tenantInfo = tenantById.get(booking.tenantId);
                  const isPending = booking.status === 'PENDING_PAYMENT';
                  const isConfirmed = booking.status === 'CONFIRMED';
                  const isFutureConfirmed =
                    isConfirmed && Date.parse(booking.serviceStartUtc) > nowMs;
                  const canCancel = isPending || isFutureConfirmed;
                  const canReschedule = isPending || isFutureConfirmed;
                  const countdown = isPending
                    ? formatCountdown(booking.hold.expiresAt, nowMs)
                    : null;

                  return (
                    <Card key={booking._id} className="transition-shadow hover:shadow-sm">
                      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 py-3.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <CardTitle className="text-base">
                            {booking.serviceSnapshot.name}
                          </CardTitle>
                          <Badge variant={bookingBadgeVariant(booking.status)}>
                            {formatBookingStatusLabel(booking.status)}
                          </Badge>
                          {countdown ? (
                            <Badge
                              variant={
                                countdown.remainingSec < 60
                                  ? 'danger'
                                  : countdown.remainingSec < 120
                                    ? 'warning'
                                    : 'info'
                              }
                              className="gap-1 tabular-nums"
                            >
                              <Timer className="h-3 w-3" aria-hidden="true" />
                              <span>
                                {countdown.remainingSec > 0
                                  ? `${countdown.label} left`
                                  : 'Hold elapsed'}
                              </span>
                            </Badge>
                          ) : null}
                        </div>
                        <span className="font-mono text-xs text-slate-500">
                          {booking.bookingCode}
                        </span>
                      </CardHeader>

                      <CardContent className="flex flex-col justify-between gap-4 py-4 lg:flex-row lg:items-center">
                        <div className="space-y-1.5 text-sm text-slate-600">
                          <p className="font-semibold text-slate-900">
                            {formatDateTimeInZone(
                              booking.serviceStartUtc,
                              booking.providerTimezone,
                            )}{' '}
                            <span className="text-xs font-normal text-slate-600">
                              ({booking.providerTimezone})
                            </span>
                          </p>
                          <p className="text-xs">
                            Provider:{' '}
                            <strong className="text-slate-900">
                              {booking.providerSnapshot.displayName}
                            </strong>
                            {tenantInfo ? (
                              <>
                                {' · '}
                                <Link
                                  to={`/t/${tenantInfo.slug}`}
                                  className="inline-flex items-center gap-1 font-medium text-[#0F766E] hover:underline"
                                >
                                  <span>{tenantInfo.name}</span>
                                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                                </Link>
                              </>
                            ) : null}
                          </p>
                          <p className="tabular-nums text-xs">
                            {formatMinutesLabel(booking.serviceSnapshot.durationMinutes)} · Total:{' '}
                            <strong className="text-slate-900">
                              {formatMoney(booking.pricing.totalMinor, booking.pricing.currency)}
                            </strong>
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => setDetailBooking(booking)}
                          >
                            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Details</span>
                          </Button>

                          {isPending ? (
                            <Button
                              variant="primary"
                              size="sm"
                              onClick={() => openResumePayment(booking)}
                            >
                              <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Complete Payment</span>
                            </Button>
                          ) : null}

                          {canReschedule ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => openRescheduleDrawer(booking)}
                            >
                              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Reschedule</span>
                            </Button>
                          ) : null}

                          {canCancel ? (
                            <Button
                              variant="danger"
                              size="sm"
                              onClick={() => setCancelTarget(booking)}
                            >
                              <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Cancel</span>
                            </Button>
                          ) : null}
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>

              {bookingTotalPages > 1 ? (
                <div className="flex flex-col items-center justify-between gap-3 border-t border-slate-200 pt-4 sm:flex-row">
                  <p className="tabular-nums text-xs font-medium text-slate-600">
                    Page {safeBookingPage} of {bookingTotalPages} ({activeTabBookings.length}{' '}
                    appointments)
                  </p>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={safeBookingPage <= 1}
                      onClick={() => setBookingPage((p) => Math.max(1, p - 1))}
                    >
                      <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                      <span>Previous</span>
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={safeBookingPage >= bookingTotalPages}
                      onClick={() => setBookingPage((p) => p + 1)}
                    >
                      <span>Next</span>
                      <ChevronRight className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : paymentsQuery.isLoading ? (
        <div className="space-y-3" aria-label="Loading payment history">
          <Skeleton className="h-24 w-full rounded-xl" />
          <Skeleton className="h-24 w-full rounded-xl" />
        </div>
      ) : paymentsQuery.isError ? (
        <Alert variant="error" title="Failed to load payment history">
          {paymentsQuery.error instanceof ApiError
            ? paymentsQuery.error.message
            : 'Could not fetch payment records.'}
        </Alert>
      ) : payments.length === 0 ? (
        <EmptyState
          icon={<CreditCard className="h-5 w-5" aria-hidden="true" />}
          title="No payment records yet"
          description="Your completed payments and refunds will appear here."
        />
      ) : (
        <>
          <div className="space-y-3">
            {paginatedPayments.map((payment) => {
              const tenantInfo = tenantById.get(payment.tenantId);
              return (
                <Card key={payment._id}>
                  <CardContent className="flex flex-col justify-between gap-3 p-5 sm:flex-row sm:items-center">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="tabular-nums font-display text-base font-bold text-slate-900">
                          {formatMoney(payment.amountMinor, payment.currency)}
                        </span>
                        <Badge variant={paymentBadgeVariant(payment.status)}>
                          {payment.status}
                        </Badge>
                        <Badge variant="neutral">{payment.gateway}</Badge>
                      </div>
                      <p className="text-xs text-slate-600">
                        {tenantInfo ? `${tenantInfo.name} · ` : ''}
                        {formatDateTimeInZone(payment.createdAt, localZone)}
                      </p>
                      {payment.refundedAmountMinor > 0 ? (
                        <p className="tabular-nums text-xs font-medium text-[#0F766E]">
                          Refunded:{' '}
                          {formatMoney(payment.refundedAmountMinor, payment.currency)}
                        </p>
                      ) : null}
                    </div>

                    {(payment.gatewayOrderId || payment.gatewayPaymentIntentId) ? (
                      <details className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-600">
                        <summary className="cursor-pointer font-medium text-slate-700">
                          Reference
                        </summary>
                        <div className="mt-1.5 space-y-0.5 font-mono text-[11px]">
                          {payment.gatewayOrderId ? (
                            <div>Order: {payment.gatewayOrderId}</div>
                          ) : null}
                          {payment.gatewayPaymentIntentId ? (
                            <div>Intent: {payment.gatewayPaymentIntentId}</div>
                          ) : null}
                        </div>
                      </details>
                    ) : null}
                  </CardContent>
                </Card>
              );
            })}
          </div>

          {paymentTotalPages > 1 ? (
            <div className="flex flex-col items-center justify-between gap-3 border-t border-slate-200 pt-4 sm:flex-row">
              <p className="tabular-nums text-xs font-medium text-slate-600">
                Page {safePaymentPage} of {paymentTotalPages} ({payments.length} records)
              </p>
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={safePaymentPage <= 1}
                  onClick={() => setPaymentPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  <span>Previous</span>
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={safePaymentPage >= paymentTotalPages}
                  onClick={() => setPaymentPage((p) => p + 1)}
                >
                  <span>Next</span>
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
            </div>
          ) : null}
        </>
      )}

      {/* Booking Detail Drawer */}
      <Drawer
        open={Boolean(detailBooking)}
        onClose={() => setDetailBooking(null)}
        title={detailBooking ? detailBooking.serviceSnapshot.name : 'Appointment Details'}
        description={detailBooking ? `Booking ${detailBooking.bookingCode}` : undefined}
      >
        {detailBooking ? (
          <div className="space-y-5 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge variant={bookingBadgeVariant(detailBooking.status)}>
                {formatBookingStatusLabel(detailBooking.status)}
              </Badge>
              {tenantById.get(detailBooking.tenantId) ? (
                <Link
                  to={`/t/${tenantById.get(detailBooking.tenantId)!.slug}`}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#0F766E] hover:underline"
                >
                  <span>{tenantById.get(detailBooking.tenantId)!.name}</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </Link>
              ) : null}
            </div>

            <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
              <div>
                <p className="text-xs font-medium text-slate-500">Date &amp; Time</p>
                <p className="mt-0.5 font-semibold text-slate-900">
                  {formatDateTimeInZone(
                    detailBooking.serviceStartUtc,
                    detailBooking.providerTimezone,
                  )}
                </p>
                <p className="text-xs text-slate-600">
                  {formatMinutesLabel(detailBooking.serviceSnapshot.durationMinutes)} ·{' '}
                  {detailBooking.providerTimezone}
                </p>
              </div>

              <div className="border-t border-slate-200/80 pt-2.5">
                <p className="text-xs font-medium text-slate-500">Provider</p>
                <p className="mt-0.5 font-medium text-slate-900">
                  {detailBooking.providerSnapshot.displayName}
                </p>
              </div>

              {detailBooking.notes ? (
                <div className="border-t border-slate-200/80 pt-2.5">
                  <p className="text-xs font-medium text-slate-500">Your Notes</p>
                  <p className="mt-0.5 text-slate-700">{detailBooking.notes}</p>
                </div>
              ) : null}
            </div>

            <div className="space-y-2 rounded-xl border border-slate-200 p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Pricing Breakdown
              </h3>
              <div className="flex justify-between text-slate-600">
                <span>Subtotal</span>
                <span className="tabular-nums">
                  {formatMoney(
                    detailBooking.pricing.subtotalMinor,
                    detailBooking.pricing.currency,
                  )}
                </span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Tax</span>
                <span className="tabular-nums">
                  {formatMoney(detailBooking.pricing.taxMinor, detailBooking.pricing.currency)}
                </span>
              </div>
              <div className="flex justify-between border-t border-slate-100 pt-2 font-semibold text-slate-900">
                <span>Total</span>
                <span className="tabular-nums">
                  {formatMoney(detailBooking.pricing.totalMinor, detailBooking.pricing.currency)}
                </span>
              </div>
              {detailBooking.pricing.refundedMinor > 0 ? (
                <div className="flex justify-between text-xs font-medium text-[#0F766E]">
                  <span>Refunded</span>
                  <span className="tabular-nums">
                    {formatMoney(
                      detailBooking.pricing.refundedMinor,
                      detailBooking.pricing.currency,
                    )}
                  </span>
                </div>
              ) : null}
            </div>

            {detailBooking.status === 'PENDING_PAYMENT' ? (
              <Alert variant="warning" title="Hold Expiration">
                Checkout hold expires at{' '}
                {formatDateTimeInZone(
                  detailBooking.hold.expiresAt,
                  detailBooking.providerTimezone,
                )}
                .
              </Alert>
            ) : null}

            {detailBooking.cancellation?.cancelledAt ? (
              <Alert variant="info" title="Cancellation Summary">
                <div className="space-y-1 text-xs">
                  <p>
                    Cancelled on{' '}
                    {formatDateTimeInZone(
                      detailBooking.cancellation.cancelledAt,
                      detailBooking.providerTimezone,
                    )}
                  </p>
                  {detailBooking.cancellation.reason ? (
                    <p>Reason: {detailBooking.cancellation.reason}</p>
                  ) : null}
                  {typeof detailBooking.cancellation.refundEligible === 'boolean' ? (
                    <p>
                      Refund eligible:{' '}
                      <strong>
                        {detailBooking.cancellation.refundEligible ? 'Yes' : 'No'}
                      </strong>
                    </p>
                  ) : null}
                </div>
              </Alert>
            ) : null}

            <div className="flex flex-wrap gap-2 pt-2">
              {detailBooking.status === 'PENDING_PAYMENT' ? (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    const target = detailBooking;
                    setDetailBooking(null);
                    openResumePayment(target);
                  }}
                >
                  Complete Payment
                </Button>
              ) : null}
              {(detailBooking.status === 'PENDING_PAYMENT' ||
                (detailBooking.status === 'CONFIRMED' &&
                  Date.parse(detailBooking.serviceStartUtc) > nowMs)) ? (
                <>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const target = detailBooking;
                      setDetailBooking(null);
                      openRescheduleDrawer(target);
                    }}
                  >
                    Reschedule
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => {
                      const target = detailBooking;
                      setDetailBooking(null);
                      setCancelTarget(target);
                    }}
                  >
                    Cancel Booking
                  </Button>
                </>
              ) : null}
            </div>
          </div>
        ) : null}
      </Drawer>

      {/* Resume Payment Drawer */}
      <Drawer
        open={Boolean(resumeTarget)}
        onClose={() => {
          setResumeTarget(null);
          setResumeSession(null);
        }}
        title="Complete Payment"
        description={
          resumeTarget
            ? `${resumeTarget.serviceSnapshot.name} · ${resumeTarget.bookingCode}`
            : undefined
        }
      >
        {resumeTarget ? (
          <div className="space-y-5">
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-sm">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-semibold text-slate-900">
                    {resumeTarget.serviceSnapshot.name}
                  </p>
                  <p className="text-xs text-slate-600">
                    {formatDateTimeInZone(
                      resumeTarget.serviceStartUtc,
                      resumeTarget.providerTimezone,
                    )}
                  </p>
                </div>
                <span className="tabular-nums font-display text-base font-bold text-slate-900">
                  {formatMoney(resumeTarget.pricing.totalMinor, resumeTarget.pricing.currency)}
                </span>
              </div>
            </div>

            {resumeTarget.status === 'CONFIRMED' ? (
              <Alert variant="success" title="Payment Confirmed">
                Your appointment is now confirmed.
              </Alert>
            ) : resumeTarget.status !== 'PENDING_PAYMENT' ? (
              <Alert variant="error" title="Hold no longer active">
                This booking moved to status {resumeTarget.status}. Please create a new booking.
              </Alert>
            ) : paymentSessionMutation.isPending && !resumeSession ? (
              <div className="flex items-center gap-2 py-6 text-sm text-slate-600">
                <Loader2 className="h-4 w-4 animate-spin text-[#0F766E]" aria-hidden="true" />
                <span>Preparing payment session...</span>
              </div>
            ) : resumeSession ? (
              <div className="space-y-4">
                {(() => {
                  const cd = formatCountdown(resumeTarget.hold.expiresAt, nowMs);
                  return (
                    <Badge
                      variant={
                        cd.remainingSec < 60
                          ? 'danger'
                          : cd.remainingSec < 120
                            ? 'warning'
                            : 'info'
                      }
                      className="gap-1.5 px-3 py-1 tabular-nums"
                    >
                      <Timer className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {cd.remainingSec > 0
                          ? `Hold expires in ${cd.label}`
                          : 'Hold timer elapsed — awaiting confirmation'}
                      </span>
                    </Badge>
                  );
                })()}

                {modalTenantQuery.data &&
                modalTenantQuery.data.enabledGateways.length > 1 ? (
                  <div className="space-y-1.5">
                    <span className="block text-xs font-medium text-slate-700">
                      Payment method
                    </span>
                    <div className="grid grid-cols-2 gap-2">
                      {modalTenantQuery.data.enabledGateways.map((gw) => {
                        const isCurrent = resumeSession.paymentSession.gateway === gw;
                        return (
                          <button
                            key={gw}
                            type="button"
                            disabled={isCurrent || paymentSessionMutation.isPending}
                            aria-pressed={isCurrent}
                            onClick={() =>
                              paymentSessionMutation.mutate({
                                booking: resumeTarget,
                                gateway: gw,
                              })
                            }
                            className={cn(
                              'rounded-lg border px-3 py-2 text-xs font-semibold transition-colors',
                              isCurrent
                                ? 'border-[#0F766E] bg-teal-50 text-[#0F766E]'
                                : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300',
                            )}
                          >
                            {formatGatewayLabel(gw)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                {resumeSession.paymentSession.gateway === 'STRIPE' &&
                typeof resumeSession.paymentSession.clientPayload?.clientSecret === 'string' &&
                resumeSession.paymentSession.clientPayload.clientSecret ? (
                  <StripeCheckoutWidget
                    clientSecret={resumeSession.paymentSession.clientPayload.clientSecret}
                    amountMinor={resumeTarget.pricing.totalMinor}
                    currency={resumeTarget.pricing.currency}
                    onSubmitted={() => {
                      toast.info('Payment submitted. Confirming via gateway...');
                      void resumeStatusQuery.refetch();
                    }}
                  />
                ) : null}

                {resumeSession.paymentSession.gateway === 'RAZORPAY' &&
                resumeSession.paymentSession.gatewayOrderId ? (
                  <RazorpayCheckoutWidget
                    keyId={
                      typeof resumeSession.paymentSession.clientPayload?.keyId === 'string'
                        ? resumeSession.paymentSession.clientPayload.keyId
                        : undefined
                    }
                    orderId={resumeSession.paymentSession.gatewayOrderId}
                    amountMinor={resumeTarget.pricing.totalMinor}
                    currency={resumeTarget.pricing.currency}
                    businessName={
                      tenantById.get(resumeTarget.tenantId)?.name ?? 'SlotFlow Business'
                    }
                    description={`${resumeTarget.serviceSnapshot.name} · ${resumeTarget.bookingCode}`}
                    customerName={resumeTarget.customerSnapshot.fullName}
                    customerEmail={resumeTarget.customerSnapshot.email}
                    onSubmitted={() => {
                      toast.info('Payment authorized. Confirming via gateway...');
                      void resumeStatusQuery.refetch();
                    }}
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </Drawer>

      {/* Reschedule Booking Drawer */}
      <Drawer
        open={Boolean(rescheduleTarget)}
        onClose={() => {
          setRescheduleTarget(null);
          setRescheduleSlot(null);
        }}
        size="lg"
        title="Reschedule Appointment"
        description={
          rescheduleTarget
            ? `${rescheduleTarget.serviceSnapshot.name} with ${rescheduleTarget.providerSnapshot.displayName}`
            : undefined
        }
        footer={
          rescheduleTarget ? (
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button
                variant="secondary"
                onClick={() => {
                  setRescheduleTarget(null);
                  setRescheduleSlot(null);
                }}
              >
                Cancel
              </Button>
              <Button
                disabled={!rescheduleSlot}
                loading={rescheduleMutation.isPending}
                onClick={() => rescheduleMutation.mutate()}
              >
                Confirm New Time
              </Button>
            </div>
          ) : undefined
        }
      >
        {rescheduleTarget ? (
          <div className="space-y-5">
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs text-slate-700">
              <span className="font-semibold text-slate-900">Current time: </span>
              {formatDateTimeInZone(
                rescheduleTarget.serviceStartUtc,
                rescheduleTimezone,
              )}{' '}
              ({rescheduleTimezone})
            </div>

            <div className="space-y-3">
              <div className="flex items-end justify-between gap-3">
                <p className="text-xs font-medium text-slate-600">
                  Choose a new date ({rescheduleTimezone})
                </p>
                <div className="w-40">
                  <input
                    type="date"
                    aria-label="Jump to reschedule date"
                    value={rescheduleDate}
                    min={rescheduleDateStrip[0]?.dateKey}
                    onChange={(e) => {
                      if (!e.target.value) return;
                      setRescheduleDate(e.target.value);
                      setRescheduleSlot(null);
                    }}
                    className="block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-teal-600/20"
                  />
                </div>
              </div>

              <div className="grid grid-cols-4 gap-2 sm:grid-cols-7">
                {rescheduleDateStrip.map((day) => {
                  const isSelected = rescheduleDate === day.dateKey;
                  return (
                    <button
                      key={day.dateKey}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => {
                        setRescheduleDate(day.dateKey);
                        setRescheduleSlot(null);
                      }}
                      className={cn(
                        'flex flex-col items-center rounded-lg border px-2 py-2 text-center transition-colors',
                        isSelected
                          ? 'border-[#0F766E] bg-[#0F766E] text-white'
                          : 'border-slate-200 bg-white text-slate-800 hover:border-[#0F766E]/60',
                      )}
                    >
                      <span className="text-[10px] font-medium opacity-85">
                        {day.isToday ? 'Today' : day.weekday}
                      </span>
                      <span className="tabular-nums font-display text-sm font-bold">
                        {day.dayNumber}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {rescheduleAvailabilityQuery.isLoading ? (
              <div className="grid grid-cols-3 gap-2">
                {Array.from({ length: 6 }).map((_, i) => (
                  <Skeleton key={i} className="h-10 rounded-lg" />
                ))}
              </div>
            ) : rescheduleAvailabilityQuery.isError ? (
              <Alert variant="error">Could not fetch open slots for this provider.</Alert>
            ) : rescheduleFilteredSlots.length === 0 ? (
              <EmptyState
                icon={<Clock className="h-5 w-5" aria-hidden="true" />}
                title="No open slots on this day"
                description="Select another date above to find an available time."
              />
            ) : (
              <div className="space-y-4">
                {[
                  { label: 'Morning', items: rescheduleGroupedSlots.morning },
                  { label: 'Afternoon', items: rescheduleGroupedSlots.afternoon },
                  { label: 'Evening', items: rescheduleGroupedSlots.evening },
                ].map((group) =>
                  group.items.length > 0 ? (
                    <div key={group.label} className="space-y-1.5">
                      <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                        {group.label}
                      </p>
                      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                        {group.items.map((slot) => {
                          const selected =
                            rescheduleSlot?.slotStartUtc === slot.slotStartUtc;
                          return (
                            <button
                              key={slot.slotStartUtc}
                              type="button"
                              aria-pressed={selected}
                              onClick={() => setRescheduleSlot(slot)}
                              className={cn(
                                'tabular-nums rounded-lg border px-2.5 py-2 text-center text-xs font-semibold transition-colors',
                                selected
                                  ? 'border-[#0F766E] bg-[#0F766E] text-white'
                                  : 'border-slate-300 bg-white text-slate-900 hover:border-[#0F766E] hover:bg-teal-50/40',
                              )}
                            >
                              {formatTimeInZone(slot.slotStartUtc, rescheduleTimezone)}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : null,
                )}
              </div>
            )}

            {rescheduleSlot ? (
              <Alert variant="info" title="New time selected">
                {formatDateInZone(rescheduleSlot.slotStartUtc, rescheduleTimezone)} at{' '}
                {formatTimeInZone(rescheduleSlot.slotStartUtc, rescheduleTimezone)} (
                {rescheduleTimezone})
              </Alert>
            ) : null}

            <Input
              label="Reason for rescheduling (optional)"
              placeholder="e.g. Schedule conflict"
              maxLength={500}
              value={rescheduleReason}
              onChange={(e) => setRescheduleReason(e.target.value)}
            />
          </div>
        ) : null}
      </Drawer>

      {/* Cancel Booking ConfirmDialog */}
      <ConfirmDialog
        open={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        onConfirm={handleConfirmCancel}
        loading={cancelMutation.isPending}
        variant="danger"
        title="Cancel this appointment?"
        confirmLabel="Cancel Appointment"
        cancelLabel="Keep Appointment"
        showReason
        reasonLabel="Cancellation reason (optional)"
        reasonPlaceholder="Let the business know why you're cancelling..."
        reasonRequired={false}
        description={
          cancelTarget ? (
            <div className="space-y-2">
              <p>
                <strong>{cancelTarget.serviceSnapshot.name}</strong> on{' '}
                {formatDateTimeInZone(
                  cancelTarget.serviceStartUtc,
                  cancelTarget.providerTimezone,
                )}
                .
              </p>
              {cancelEligibilityInfo ? (
                <p
                  className={cn(
                    'rounded-lg border px-3 py-2 text-xs',
                    cancelEligibilityInfo.canCancel
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                      : 'border-amber-200 bg-amber-50 text-amber-950',
                  )}
                >
                  {cancelEligibilityInfo.text}
                </p>
              ) : null}
            </div>
          ) : undefined
        }
      />
    </div>
  );
}
