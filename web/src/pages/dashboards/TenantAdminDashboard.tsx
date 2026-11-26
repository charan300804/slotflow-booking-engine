import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  BarChart3,
  Building2,
  CalendarClock,
  CreditCard,
  Plus,
  RefreshCw,
  Scissors,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ApiError, apiFetch, apiFetchPaginated } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import { bindSocketReconnectInvalidation, getOrCreateSocket } from '../../lib/socket';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Select,
  Spinner,
  formatMoney,
  type BadgeVariant,
} from '../../components/Ui';

type AdminTab = 'overview' | 'services' | 'team' | 'availability' | 'bookings';

interface TenantAdminView {
  _id: string;
  name: string;
  slug: string;
  category: string;
  description?: string;
  status: 'ACTIVE' | 'SUSPENDED';
  timezone: string;
  currency: string;
  paymentConfig: {
    enabledGateways: Array<'STRIPE' | 'RAZORPAY'>;
    defaultGateway: 'STRIPE' | 'RAZORPAY';
  };
}

interface CurrencyRevenueMetric {
  currency: string;
  grossRevenueMinor: number;
  refundedAmountMinor: number;
  netRevenueMinor: number;
  capturedCount: number;
  refundCount: number;
}

interface TenantAnalyticsOverview {
  tenantId: string;
  range: { fromUtc: string; toUtc: string };
  revenueByCurrency: CurrencyRevenueMetric[];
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
  topServices: Array<{
    serviceId: string;
    serviceName: string;
    currency: string;
    bookingCount: number;
    confirmedCount: number;
    revenueMinor: number;
  }>;
  topProviders: Array<{
    providerId: string;
    providerName: string;
    currency: string;
    bookingCount: number;
    confirmedCount: number;
    grossRevenueMinor: number;
    refundedAmountMinor: number;
    netRevenueMinor: number;
  }>;
  dailySeries: Array<{
    date: string;
    bookingsTotal: number;
    bookingsConfirmed: number;
    bookingsCancelled: number;
    bookingsExpired: number;
    revenueByCurrency: CurrencyRevenueMetric[];
  }>;
}

interface ServiceItem {
  _id: string;
  tenantId: string;
  name: string;
  slug: string;
  description?: string;
  category?: string;
  durationMinutes: number;
  beforeBufferMinutes: number;
  afterBufferMinutes: number;
  priceMinor: number;
  currency: string;
  isActive: boolean;
  displayOrder: number;
}

interface ProviderItem {
  _id: string;
  tenantId: string;
  userId: string;
  displayName: string;
  slug: string;
  bio?: string;
  specialty?: string;
  timezone: string;
  serviceIds: string[];
  isActive: boolean;
}

interface TenantMemberItem {
  _id: string;
  tenantId: string;
  userId: string;
  role: 'TENANT_ADMIN' | 'PROVIDER' | 'CUSTOMER';
  status: 'ACTIVE' | 'INVITED' | 'SUSPENDED';
  user: {
    id: string;
    email: string;
    fullName: string;
    phone?: string;
    status: string;
  } | null;
}

interface TimeWindow {
  startTime: string;
  endTime: string;
}

interface AvailabilityRuleItem {
  _id?: string;
  dayOfWeek: number;
  isWorkingDay: boolean;
  workingWindows: TimeWindow[];
  breaks: TimeWindow[];
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
  isActive: boolean;
}

interface AvailabilityExceptionItem {
  _id: string;
  dateLocal: string;
  type: 'HOLIDAY_CLOSED' | 'BLOCKED_WINDOW' | 'CUSTOM_HOURS';
  windows: TimeWindow[];
  reason?: string;
}

interface BookingItem {
  _id: string;
  bookingCode: string;
  status: string;
  serviceStartUtc: string;
  serviceEndUtc: string;
  serviceSnapshot: { name: string; durationMinutes: number; priceMinor: number; currency: string };
  providerSnapshot: { displayName: string };
  customerSnapshot: { fullName: string; email: string };
  pricing: { totalMinor: number; refundedMinor: number; currency: string };
  reconciliation?: { status: string; notes?: string };
}

interface PaymentItem {
  _id: string;
  bookingId: string;
  gateway: 'STRIPE' | 'RAZORPAY';
  amountMinor: number;
  refundedAmountMinor: number;
  currency: string;
  status: string;
  reconciliationStatus: string;
  createdAt: string;
}

interface ReconciliationAlertEvent {
  tenantId: string;
  bookingId: string;
  paymentId?: string;
  reconciliationStatus: string;
  message: string;
  detectedAt: string;
}

const TENANT_CATEGORIES = [
  { value: 'CLINIC', label: 'Clinic & Healthcare' },
  { value: 'MENTOR', label: 'Mentorship' },
  { value: 'COACHING', label: 'Coaching' },
  { value: 'FITNESS', label: 'Fitness & Training' },
  { value: 'BEAUTY_WELLNESS', label: 'Beauty & Wellness' },
  { value: 'OTHER', label: 'Other' },
];

const DAY_NAMES: Record<number, string> = {
  1: 'Monday',
  2: 'Tuesday',
  3: 'Wednesday',
  4: 'Thursday',
  5: 'Friday',
  6: 'Saturday',
  7: 'Sunday',
};

const TICK_OPTIONS: string[] = (() => {
  const opts: string[] = [];
  for (let h = 0; h < 24; h += 1) {
    for (let m = 0; m < 60; m += 15) {
      opts.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
    }
  }
  opts.push('24:00');
  return opts;
})();

function statusBadgeVariant(status: string): BadgeVariant {
  switch (status) {
    case 'CONFIRMED':
    case 'CAPTURED':
    case 'ACTIVE':
      return 'success';
    case 'PENDING_PAYMENT':
    case 'PENDING':
    case 'AUTHORIZED':
    case 'INVITED':
    case 'REFUND_PENDING':
      return 'warning';
    case 'CANCELLED':
    case 'EXPIRED':
    case 'PAYMENT_FAILED':
    case 'FAILED':
    case 'SUSPENDED':
      return 'danger';
    default:
      return 'info';
  }
}

function getErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.details && err.details.length > 0) {
      return `${err.message} (${err.details.map((d) => `${d.field}: ${d.issue}`).join(', ')})`;
    }
    return err.message;
  }
  return err instanceof Error ? err.message : 'Something went wrong';
}

function CreateTenantForm({ onCreated }: { onCreated: (tenantId: string) => void }) {
  const { refreshSession, setActiveTenantId } = useAuth();
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [category, setCategory] = useState('CLINIC');
  const [timezone, setTimezone] = useState(
    Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  );
  const [currency, setCurrency] = useState('USD');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);

  const createMutation = useMutation({
    mutationFn: async () => {
      return apiFetch<{ tenant: TenantAdminView; membership: { tenantId: string } }>(
        '/api/v1/tenants',
        {
          method: 'POST',
          body: {
            name: name.trim(),
            slug: slug.trim().toLowerCase(),
            category,
            timezone: timezone.trim(),
            currency: currency.trim().toUpperCase(),
            ...(description.trim() ? { description: description.trim() } : {}),
          },
        },
      );
    },
    onSuccess: async (res) => {
      await refreshSession();
      setActiveTenantId(res.tenant._id);
      onCreated(res.tenant._id);
    },
    onError: (err) => {
      setError(getErrorMessage(err));
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    createMutation.mutate();
  };

  return (
    <Card className="mx-auto max-w-2xl">
      <CardHeader>
        <div className="flex items-center gap-2">
          <Building2 className="h-5 w-5 text-blue-700" aria-hidden="true" />
          <CardTitle>Register a Business Workspace</CardTitle>
        </div>
        <CardDescription>
          Create your multi-tenant booking workspace to configure services, providers, schedules,
          and Stripe/Razorpay payments.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className="space-y-4">
          {error ? <Alert variant="error">{error}</Alert> : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Business Name"
              placeholder="Acme Wellness Clinic"
              value={name}
              onChange={(e) => {
                const next = e.target.value;
                setName(next);
                if (!slug) {
                  setSlug(
                    next
                      .toLowerCase()
                      .replace(/[^a-z0-9]+/g, '-')
                      .replace(/^-|-$/g, '')
                      .slice(0, 50),
                  );
                }
              }}
              required
            />
            <Input
              label="Workspace Slug"
              placeholder="acme-wellness"
              hint="3-50 lowercase letters, numbers, or hyphens"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              required
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <Select
              label="Category"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              options={TENANT_CATEGORIES}
            />
            <Input
              label="IANA Timezone"
              placeholder="America/New_York"
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              required
            />
            <Input
              label="Currency (ISO 4217)"
              placeholder="USD"
              maxLength={3}
              value={currency}
              onChange={(e) => setCurrency(e.target.value.toUpperCase())}
              required
            />
          </div>

          <Input
            label="Description (optional)"
            placeholder="Comprehensive appointments and consultations"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />

          <div className="flex justify-end">
            <Button type="submit" loading={createMutation.isPending}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Create Business
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

export function TenantAdminDashboard() {
  const { memberships, activeTenantId, setActiveTenantId } = useAuth();
  const queryClient = useQueryClient();

  const adminMemberships = useMemo(
    () => memberships.filter((m) => m.role === 'TENANT_ADMIN' && m.status === 'ACTIVE'),
    [memberships],
  );

  const selectedTenantId = useMemo(() => {
    if (activeTenantId && adminMemberships.some((m) => m.tenantId === activeTenantId)) {
      return activeTenantId;
    }
    return adminMemberships[0]?.tenantId ?? null;
  }, [activeTenantId, adminMemberships]);

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [liveAlerts, setLiveAlerts] = useState<ReconciliationAlertEvent[]>([]);
  const [actionMessage, setActionMessage] = useState<{
    variant: 'success' | 'error';
    text: string;
  } | null>(null);

  // Socket.IO admin room subscription
  useEffect(() => {
    if (!selectedTenantId) return;
    const socket = getOrCreateSocket();
    if (!socket) return;

    const subscribe = () => {
      socket.emit('subscribe:admin', { tenantId: selectedTenantId });
    };
    subscribe();

    const unbindReconnect = bindSocketReconnectInvalidation(socket, queryClient);

    const invalidateAdminData = () => {
      void queryClient.invalidateQueries({ queryKey: ['admin', selectedTenantId] });
      void queryClient.invalidateQueries({ queryKey: ['bookings', selectedTenantId] });
    };

    const handleReconciliationAlert = (payload: ReconciliationAlertEvent) => {
      if (payload.tenantId === selectedTenantId) {
        setLiveAlerts((prev) => [payload, ...prev.slice(0, 4)]);
        invalidateAdminData();
      }
    };

    socket.on('booking:created', invalidateAdminData);
    socket.on('booking:confirmed', invalidateAdminData);
    socket.on('booking:cancelled', invalidateAdminData);
    socket.on('booking:expired', invalidateAdminData);
    socket.on('payment:updated', invalidateAdminData);
    socket.on('reconciliation:alert', handleReconciliationAlert);

    return () => {
      socket.emit('unsubscribe:admin', { tenantId: selectedTenantId });
      socket.off('booking:created', invalidateAdminData);
      socket.off('booking:confirmed', invalidateAdminData);
      socket.off('booking:cancelled', invalidateAdminData);
      socket.off('booking:expired', invalidateAdminData);
      socket.off('payment:updated', invalidateAdminData);
      socket.off('reconciliation:alert', handleReconciliationAlert);
      unbindReconnect();
    };
  }, [selectedTenantId, queryClient]);

  // Tenant details
  const tenantQuery = useQuery({
    queryKey: ['admin', selectedTenantId, 'tenant'],
    enabled: Boolean(selectedTenantId),
    queryFn: () => apiFetch<TenantAdminView>(`/api/v1/tenants/${selectedTenantId}`),
  });

  // Analytics overview
  const analyticsQuery = useQuery({
    queryKey: ['admin', selectedTenantId, 'analytics'],
    enabled: Boolean(selectedTenantId) && activeTab === 'overview',
    queryFn: () =>
      apiFetch<TenantAnalyticsOverview>(`/api/v1/tenants/${selectedTenantId}/analytics/overview`),
  });

  // Services
  const servicesQuery = useQuery({
    queryKey: ['admin', selectedTenantId, 'services'],
    enabled: Boolean(selectedTenantId),
    queryFn: () =>
      apiFetchPaginated<ServiceItem>(`/api/v1/tenants/${selectedTenantId}/services?limit=100`),
  });

  // Providers
  const providersQuery = useQuery({
    queryKey: ['admin', selectedTenantId, 'providers'],
    enabled: Boolean(selectedTenantId),
    queryFn: () =>
      apiFetchPaginated<ProviderItem>(`/api/v1/tenants/${selectedTenantId}/providers?limit=100`),
  });

  // Members
  const membersQuery = useQuery({
    queryKey: ['admin', selectedTenantId, 'members'],
    enabled: Boolean(selectedTenantId) && activeTab === 'team',
    queryFn: () =>
      apiFetchPaginated<TenantMemberItem>(`/api/v1/tenants/${selectedTenantId}/members?limit=100`),
  });

  // Bookings & Payments & Reconciliations
  const [bookingStatusFilter, setBookingStatusFilter] = useState<string>('');
  const bookingsQuery = useQuery({
    queryKey: ['admin', selectedTenantId, 'bookings', bookingStatusFilter],
    enabled: Boolean(selectedTenantId) && activeTab === 'bookings',
    queryFn: () => {
      const qs = bookingStatusFilter ? `?status=${bookingStatusFilter}&limit=50` : '?limit=50';
      return apiFetchPaginated<BookingItem>(`/api/v1/tenants/${selectedTenantId}/bookings${qs}`);
    },
  });

  const paymentsQuery = useQuery({
    queryKey: ['admin', selectedTenantId, 'payments'],
    enabled: Boolean(selectedTenantId) && activeTab === 'bookings',
    queryFn: () =>
      apiFetchPaginated<PaymentItem>(`/api/v1/tenants/${selectedTenantId}/payments?limit=50`),
  });

  const reconciliationsQuery = useQuery({
    queryKey: ['admin', selectedTenantId, 'reconciliations'],
    enabled: Boolean(selectedTenantId) && activeTab === 'bookings',
    queryFn: () =>
      apiFetchPaginated<BookingItem>(
        `/api/v1/tenants/${selectedTenantId}/reconciliations?limit=25`,
      ),
  });

  // Service Form State
  const [svcName, setSvcName] = useState('');
  const [svcSlug, setSvcSlug] = useState('');
  const [svcCategory, setSvcCategory] = useState('');
  const [svcDuration, setSvcDuration] = useState('30');
  const [svcBeforeBuffer, setSvcBeforeBuffer] = useState('0');
  const [svcAfterBuffer, setSvcAfterBuffer] = useState('0');
  const [svcPriceMinor, setSvcPriceMinor] = useState('5000');

  const createServiceMutation = useMutation({
    mutationFn: () =>
      apiFetch<ServiceItem>(`/api/v1/tenants/${selectedTenantId}/services`, {
        method: 'POST',
        body: {
          name: svcName.trim(),
          slug: svcSlug.trim().toLowerCase(),
          ...(svcCategory.trim() ? { category: svcCategory.trim() } : {}),
          durationMinutes: Number(svcDuration),
          beforeBufferMinutes: Number(svcBeforeBuffer),
          afterBufferMinutes: Number(svcAfterBuffer),
          priceMinor: Number(svcPriceMinor),
          currency: tenantQuery.data?.currency ?? 'USD',
        },
      }),
    onSuccess: () => {
      setSvcName('');
      setSvcSlug('');
      setSvcCategory('');
      setActionMessage({ variant: 'success', text: 'Service created.' });
      void queryClient.invalidateQueries({ queryKey: ['admin', selectedTenantId, 'services'] });
    },
    onError: (err) => setActionMessage({ variant: 'error', text: getErrorMessage(err) }),
  });

  const toggleServiceMutation = useMutation({
    mutationFn: (svc: ServiceItem) =>
      svc.isActive
        ? apiFetch(`/api/v1/tenants/${selectedTenantId}/services/${svc._id}`, {
            method: 'DELETE',
          })
        : apiFetch(`/api/v1/tenants/${selectedTenantId}/services/${svc._id}`, {
            method: 'PATCH',
            body: { isActive: true },
          }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin', selectedTenantId, 'services'] });
    },
    onError: (err) => setActionMessage({ variant: 'error', text: getErrorMessage(err) }),
  });

  // Invite & Provider Form State
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'PROVIDER' | 'TENANT_ADMIN'>('PROVIDER');
  const [inviteFullName, setInviteFullName] = useState('');

  const inviteMemberMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/v1/tenants/${selectedTenantId}/members/invite`, {
        method: 'POST',
        body: {
          email: inviteEmail.trim(),
          role: inviteRole,
          ...(inviteFullName.trim() ? { fullName: inviteFullName.trim() } : {}),
        },
      }),
    onSuccess: () => {
      setInviteEmail('');
      setInviteFullName('');
      setActionMessage({ variant: 'success', text: 'Invitation sent.' });
      void queryClient.invalidateQueries({ queryKey: ['admin', selectedTenantId, 'members'] });
    },
    onError: (err) => setActionMessage({ variant: 'error', text: getErrorMessage(err) }),
  });

  const [provUserId, setProvUserId] = useState('');
  const [provDisplayName, setProvDisplayName] = useState('');
  const [provSlug, setProvSlug] = useState('');
  const [provSpecialty, setProvSpecialty] = useState('');
  const [provServiceIds, setProvServiceIds] = useState<string[]>([]);

  const createProviderMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/v1/tenants/${selectedTenantId}/providers`, {
        method: 'POST',
        body: {
          userId: provUserId,
          displayName: provDisplayName.trim(),
          slug: provSlug.trim().toLowerCase(),
          ...(provSpecialty.trim() ? { specialty: provSpecialty.trim() } : {}),
          timezone: tenantQuery.data?.timezone ?? 'UTC',
          serviceIds: provServiceIds,
        },
      }),
    onSuccess: () => {
      setProvUserId('');
      setProvDisplayName('');
      setProvSlug('');
      setProvSpecialty('');
      setProvServiceIds([]);
      setActionMessage({ variant: 'success', text: 'Provider profile created.' });
      void queryClient.invalidateQueries({ queryKey: ['admin', selectedTenantId, 'providers'] });
    },
    onError: (err) => setActionMessage({ variant: 'error', text: getErrorMessage(err) }),
  });

  const toggleProviderMutation = useMutation({
    mutationFn: (prov: ProviderItem) =>
      apiFetch(`/api/v1/tenants/${selectedTenantId}/providers/${prov._id}`, {
        method: 'PATCH',
        body: { isActive: !prov.isActive },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin', selectedTenantId, 'providers'] });
    },
    onError: (err) => setActionMessage({ variant: 'error', text: getErrorMessage(err) }),
  });

  // Availability management
  const [selectedProviderId, setSelectedProviderId] = useState<string>('');
  const effectiveProviderId =
    selectedProviderId || providersQuery.data?.data[0]?._id || '';

  const rulesQuery = useQuery({
    queryKey: ['admin', selectedTenantId, 'rules', effectiveProviderId],
    enabled: Boolean(selectedTenantId) && Boolean(effectiveProviderId) && activeTab === 'availability',
    queryFn: () =>
      apiFetch<AvailabilityRuleItem[]>(
        `/api/v1/tenants/${selectedTenantId}/providers/${effectiveProviderId}/availability-rules`,
      ),
  });

  const exceptionsQuery = useQuery({
    queryKey: ['admin', selectedTenantId, 'exceptions', effectiveProviderId],
    enabled: Boolean(selectedTenantId) && Boolean(effectiveProviderId) && activeTab === 'availability',
    queryFn: () =>
      apiFetch<AvailabilityExceptionItem[]>(
        `/api/v1/tenants/${selectedTenantId}/providers/${effectiveProviderId}/availability-exceptions`,
      ),
  });

  const [weeklyDraft, setWeeklyDraft] = useState<AvailabilityRuleItem[]>(() =>
    [1, 2, 3, 4, 5, 6, 7].map((day) => ({
      dayOfWeek: day,
      isWorkingDay: day <= 5,
      workingWindows: day <= 5 ? [{ startTime: '09:00', endTime: '17:00' }] : [],
      breaks: [],
      isActive: true,
    })),
  );

  useEffect(() => {
    if (!rulesQuery.data) return;
    const byDay = new Map<number, AvailabilityRuleItem>();
    for (const r of rulesQuery.data) {
      if (!r.effectiveFrom && !r.effectiveTo) {
        byDay.set(r.dayOfWeek, r);
      }
    }
    setWeeklyDraft(
      [1, 2, 3, 4, 5, 6, 7].map((day) => {
        const existing = byDay.get(day);
        if (existing) {
          return {
            dayOfWeek: day,
            isWorkingDay: existing.isWorkingDay,
            workingWindows:
              existing.workingWindows.length > 0
                ? existing.workingWindows
                : existing.isWorkingDay
                  ? [{ startTime: '09:00', endTime: '17:00' }]
                  : [],
            breaks: existing.breaks ?? [],
            isActive: existing.isActive,
          };
        }
        return {
          dayOfWeek: day,
          isWorkingDay: day <= 5,
          workingWindows: day <= 5 ? [{ startTime: '09:00', endTime: '17:00' }] : [],
          breaks: [],
          isActive: true,
        };
      }),
    );
  }, [rulesQuery.data]);

  const saveRulesMutation = useMutation({
    mutationFn: () =>
      apiFetch<AvailabilityRuleItem[]>(
        `/api/v1/tenants/${selectedTenantId}/providers/${effectiveProviderId}/availability-rules`,
        {
          method: 'PUT',
          body: {
            serviceId: null,
            rules: weeklyDraft.map((r) => ({
              dayOfWeek: r.dayOfWeek,
              isWorkingDay: r.isWorkingDay,
              workingWindows: r.isWorkingDay ? r.workingWindows : [],
              breaks: r.breaks ?? [],
              isActive: true,
            })),
          },
        },
      ),
    onSuccess: () => {
      setActionMessage({ variant: 'success', text: 'Weekly availability rules saved.' });
      void queryClient.invalidateQueries({
        queryKey: ['admin', selectedTenantId, 'rules', effectiveProviderId],
      });
    },
    onError: (err) => setActionMessage({ variant: 'error', text: getErrorMessage(err) }),
  });

  const [exDate, setExDate] = useState('');
  const [exType, setExType] = useState<'HOLIDAY_CLOSED' | 'BLOCKED_WINDOW' | 'CUSTOM_HOURS'>(
    'HOLIDAY_CLOSED',
  );
  const [exStart, setExStart] = useState('09:00');
  const [exEnd, setExEnd] = useState('12:00');
  const [exReason, setExReason] = useState('');

  const createExceptionMutation = useMutation({
    mutationFn: () =>
      apiFetch<AvailabilityExceptionItem>(
        `/api/v1/tenants/${selectedTenantId}/providers/${effectiveProviderId}/availability-exceptions`,
        {
          method: 'POST',
          body: {
            dateLocal: exDate,
            type: exType,
            windows: exType === 'HOLIDAY_CLOSED' ? [] : [{ startTime: exStart, endTime: exEnd }],
            ...(exReason.trim() ? { reason: exReason.trim() } : {}),
          },
        },
      ),
    onSuccess: () => {
      setExDate('');
      setExReason('');
      setActionMessage({ variant: 'success', text: 'Availability exception added.' });
      void queryClient.invalidateQueries({
        queryKey: ['admin', selectedTenantId, 'exceptions', effectiveProviderId],
      });
    },
    onError: (err) => setActionMessage({ variant: 'error', text: getErrorMessage(err) }),
  });

  const deleteExceptionMutation = useMutation({
    mutationFn: (exceptionId: string) =>
      apiFetch(
        `/api/v1/tenants/${selectedTenantId}/providers/${effectiveProviderId}/availability-exceptions/${exceptionId}`,
        { method: 'DELETE' },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ['admin', selectedTenantId, 'exceptions', effectiveProviderId],
      });
    },
    onError: (err) => setActionMessage({ variant: 'error', text: getErrorMessage(err) }),
  });

  // Cancel booking & Refund payment & Resolve reconciliation
  const cancelBookingMutation = useMutation({
    mutationFn: (bookingId: string) =>
      apiFetch(`/api/v1/tenants/${selectedTenantId}/bookings/${bookingId}/cancel`, {
        method: 'POST',
        body: { reason: 'Cancelled by tenant administrator', issueRefund: true },
      }),
    onSuccess: () => {
      setActionMessage({ variant: 'success', text: 'Booking cancelled.' });
      void queryClient.invalidateQueries({ queryKey: ['admin', selectedTenantId] });
    },
    onError: (err) => setActionMessage({ variant: 'error', text: getErrorMessage(err) }),
  });

  const refundPaymentMutation = useMutation({
    mutationFn: (paymentId: string) =>
      apiFetch(`/api/v1/tenants/${selectedTenantId}/payments/${paymentId}/refund`, {
        method: 'POST',
        body: { reason: 'Admin initiated full refund' },
      }),
    onSuccess: () => {
      setActionMessage({ variant: 'success', text: 'Refund initiated.' });
      void queryClient.invalidateQueries({ queryKey: ['admin', selectedTenantId] });
    },
    onError: (err) => setActionMessage({ variant: 'error', text: getErrorMessage(err) }),
  });

  const resolveReconciliationMutation = useMutation({
    mutationFn: (bookingId: string) =>
      apiFetch(`/api/v1/tenants/${selectedTenantId}/reconciliations/${bookingId}/resolve`, {
        method: 'POST',
        body: { resolutionNotes: 'Reviewed and resolved by tenant administrator' },
      }),
    onSuccess: () => {
      setActionMessage({ variant: 'success', text: 'Reconciliation resolved.' });
      void queryClient.invalidateQueries({
        queryKey: ['admin', selectedTenantId, 'reconciliations'],
      });
    },
    onError: (err) => setActionMessage({ variant: 'error', text: getErrorMessage(err) }),
  });

  if (adminMemberships.length === 0 || showCreateForm) {
    return (
      <div className="space-y-6">
        {adminMemberships.length > 0 ? (
          <div className="flex justify-end">
            <Button variant="secondary" size="sm" onClick={() => setShowCreateForm(false)}>
              Back to Admin Dashboard
            </Button>
          </div>
        ) : null}
        <CreateTenantForm
          onCreated={() => {
            setShowCreateForm(false);
          }}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            {tenantQuery.data?.name ?? 'Business Admin'}
          </h1>
          <p className="text-sm text-slate-600">
            {tenantQuery.data
              ? `${tenantQuery.data.slug} • ${tenantQuery.data.timezone} • ${tenantQuery.data.currency}`
              : 'Manage services, team, availability, bookings, and payments'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {adminMemberships.length > 1 ? (
            <Select
              aria-label="Select admin workspace"
              value={selectedTenantId ?? ''}
              onChange={(e) => setActiveTenantId(e.target.value)}
              options={adminMemberships.map((m) => ({
                value: m.tenantId,
                label: m.tenantName,
              }))}
              className="w-48"
            />
          ) : null}
          <Button variant="secondary" size="sm" onClick={() => setShowCreateForm(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            New Business
          </Button>
        </div>
      </div>

      {/* Live Reconciliation Alerts */}
      {liveAlerts.map((alert, idx) => (
        <Alert key={`${alert.bookingId}-${idx}`} variant="warning" title="Live Reconciliation Alert">
          {alert.message} (Booking {alert.bookingId})
        </Alert>
      ))}

      {actionMessage ? (
        <Alert variant={actionMessage.variant}>{actionMessage.text}</Alert>
      ) : null}

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {(
          [
            { id: 'overview', label: 'Overview & Analytics', icon: BarChart3 },
            { id: 'services', label: 'Services', icon: Scissors },
            { id: 'team', label: 'Providers & Team', icon: Users },
            { id: 'availability', label: 'Availability', icon: CalendarClock },
            { id: 'bookings', label: 'Bookings & Payments', icon: CreditCard },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <Button
              key={tab.id}
              variant={active ? 'primary' : 'ghost'}
              size="sm"
              onClick={() => {
                setActionMessage(null);
                setActiveTab(tab.id);
              }}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              {tab.label}
            </Button>
          );
        })}
      </div>

      {/* Tab 1: Overview & Analytics */}
      {activeTab === 'overview' ? (
        analyticsQuery.isLoading ? (
          <div className="flex justify-center py-12">
            <Spinner size="lg" />
          </div>
        ) : analyticsQuery.error ? (
          <Alert variant="error">{getErrorMessage(analyticsQuery.error)}</Alert>
        ) : analyticsQuery.data ? (
          <div className="space-y-6">
            {/* Revenue & Booking Summary */}
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {analyticsQuery.data.revenueByCurrency.length > 0 ? (
                analyticsQuery.data.revenueByCurrency.map((rev) => (
                  <Card key={rev.currency}>
                    <CardContent className="space-y-1">
                      <p className="text-xs font-medium uppercase text-slate-500">
                        Net Revenue ({rev.currency})
                      </p>
                      <p className="text-2xl font-bold text-slate-900">
                        {formatMoney(rev.netRevenueMinor, rev.currency)}
                      </p>
                      <p className="text-xs text-slate-600">
                        Gross: {formatMoney(rev.grossRevenueMinor, rev.currency)} • Refunded:{' '}
                        {formatMoney(rev.refundedAmountMinor, rev.currency)}
                      </p>
                    </CardContent>
                  </Card>
                ))
              ) : (
                <Card>
                  <CardContent className="space-y-1">
                    <p className="text-xs font-medium uppercase text-slate-500">Net Revenue</p>
                    <p className="text-2xl font-bold text-slate-900">
                      {formatMoney(0, tenantQuery.data?.currency ?? 'USD')}
                    </p>
                    <p className="text-xs text-slate-600">No captured payments in range</p>
                  </CardContent>
                </Card>
              )}

              <Card>
                <CardContent className="space-y-1">
                  <p className="text-xs font-medium uppercase text-slate-500">Total Bookings</p>
                  <p className="text-2xl font-bold text-slate-900">
                    {analyticsQuery.data.bookingsByStatus.total}
                  </p>
                  <p className="text-xs text-slate-600">
                    Confirmed: {analyticsQuery.data.bookingsByStatus.CONFIRMED} • Pending:{' '}
                    {analyticsQuery.data.bookingsByStatus.PENDING_PAYMENT}
                  </p>
                </CardContent>
              </Card>

              <Card>
                <CardContent className="space-y-1">
                  <p className="text-xs font-medium uppercase text-slate-500">
                    Cancellations &amp; Expired
                  </p>
                  <p className="text-2xl font-bold text-slate-900">
                    {analyticsQuery.data.bookingsByStatus.CANCELLED +
                      analyticsQuery.data.bookingsByStatus.EXPIRED}
                  </p>
                  <p className="text-xs text-slate-600">
                    Cancelled: {analyticsQuery.data.bookingsByStatus.CANCELLED} • Expired:{' '}
                    {analyticsQuery.data.bookingsByStatus.EXPIRED}
                  </p>
                </CardContent>
              </Card>
            </div>

            {/* Top Services & Top Providers */}
            <div className="grid gap-6 lg:grid-cols-2">
              <Card>
                <CardHeader>
                  <CardTitle>Top Services</CardTitle>
                </CardHeader>
                <CardContent>
                  {analyticsQuery.data.topServices.length === 0 ? (
                    <p className="text-sm text-slate-500">No service bookings yet.</p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {analyticsQuery.data.topServices.map((s) => (
                        <div
                          key={`${s.serviceId}-${s.currency}`}
                          className="flex items-center justify-between py-2.5 text-sm"
                        >
                          <div>
                            <p className="font-medium text-slate-900">{s.serviceName}</p>
                            <p className="text-xs text-slate-500">
                              {s.confirmedCount} confirmed / {s.bookingCount} total
                            </p>
                          </div>
                          <span className="font-semibold text-slate-900">
                            {formatMoney(s.revenueMinor, s.currency)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>Top Providers</CardTitle>
                </CardHeader>
                <CardContent>
                  {analyticsQuery.data.topProviders.length === 0 ? (
                    <p className="text-sm text-slate-500">No provider bookings yet.</p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {analyticsQuery.data.topProviders.map((p) => (
                        <div
                          key={`${p.providerId}-${p.currency}`}
                          className="flex items-center justify-between py-2.5 text-sm"
                        >
                          <div>
                            <p className="font-medium text-slate-900">{p.providerName}</p>
                            <p className="text-xs text-slate-500">
                              {p.confirmedCount} confirmed / {p.bookingCount} total
                            </p>
                          </div>
                          <span className="font-semibold text-slate-900">
                            {formatMoney(p.netRevenueMinor, p.currency)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>

            {/* Recent Daily Series */}
            <Card>
              <CardHeader>
                <CardTitle>Daily Breakdown (Last 14 Days)</CardTitle>
              </CardHeader>
              <CardContent className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                      <th className="py-2 pr-4">Date (UTC)</th>
                      <th className="py-2 pr-4">Total</th>
                      <th className="py-2 pr-4">Confirmed</th>
                      <th className="py-2 pr-4">Cancelled</th>
                      <th className="py-2">Net Revenue</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {analyticsQuery.data.dailySeries.slice(-14).map((d) => (
                      <tr key={d.date}>
                        <td className="py-2 pr-4 font-medium text-slate-900">{d.date}</td>
                        <td className="py-2 pr-4">{d.bookingsTotal}</td>
                        <td className="py-2 pr-4">{d.bookingsConfirmed}</td>
                        <td className="py-2 pr-4">{d.bookingsCancelled}</td>
                        <td className="py-2">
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
              </CardContent>
            </Card>
          </div>
        ) : null
      ) : null}

      {/* Tab 2: Services CRUD */}
      {activeTab === 'services' ? (
        <div className="grid gap-6 lg:grid-cols-3">
          <Card className="lg:col-span-1">
            <CardHeader>
              <CardTitle>Add Service</CardTitle>
              <CardDescription>
                Durations and buffers must be multiples of 15 minutes.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  createServiceMutation.mutate();
                }}
                className="space-y-3"
              >
                <Input
                  label="Service Name"
                  placeholder="Initial Consultation"
                  value={svcName}
                  onChange={(e) => {
                    const next = e.target.value;
                    setSvcName(next);
                    if (!svcSlug) {
                      setSvcSlug(
                        next
                          .toLowerCase()
                          .replace(/[^a-z0-9]+/g, '-')
                          .replace(/^-|-$/g, '')
                          .slice(0, 60),
                      );
                    }
                  }}
                  required
                />
                <Input
                  label="Slug"
                  placeholder="initial-consultation"
                  value={svcSlug}
                  onChange={(e) => setSvcSlug(e.target.value)}
                  required
                />
                <Input
                  label="Category (optional)"
                  placeholder="Consultation"
                  value={svcCategory}
                  onChange={(e) => setSvcCategory(e.target.value)}
                />
                <div className="grid grid-cols-3 gap-2">
                  <Input
                    label="Duration (m)"
                    type="number"
                    min={15}
                    max={480}
                    step={15}
                    value={svcDuration}
                    onChange={(e) => setSvcDuration(e.target.value)}
                    required
                  />
                  <Input
                    label="Before (m)"
                    type="number"
                    min={0}
                    max={120}
                    step={15}
                    value={svcBeforeBuffer}
                    onChange={(e) => setSvcBeforeBuffer(e.target.value)}
                    required
                  />
                  <Input
                    label="After (m)"
                    type="number"
                    min={0}
                    max={120}
                    step={15}
                    value={svcAfterBuffer}
                    onChange={(e) => setSvcAfterBuffer(e.target.value)}
                    required
                  />
                </div>
                <Input
                  label={`Price in minor units (${tenantQuery.data?.currency ?? 'USD'} cents)`}
                  type="number"
                  min={100}
                  value={svcPriceMinor}
                  onChange={(e) => setSvcPriceMinor(e.target.value)}
                  required
                />
                <Button
                  type="submit"
                  className="w-full"
                  loading={createServiceMutation.isPending}
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Create Service
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle>Services Catalog</CardTitle>
            </CardHeader>
            <CardContent>
              {servicesQuery.isLoading ? (
                <Spinner />
              ) : (servicesQuery.data?.data.length ?? 0) === 0 ? (
                <p className="text-sm text-slate-500">No services created yet.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {servicesQuery.data?.data.map((svc) => (
                    <div
                      key={svc._id}
                      className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-slate-900">{svc.name}</span>
                          <Badge variant={svc.isActive ? 'success' : 'neutral'}>
                            {svc.isActive ? 'Active' : 'Inactive'}
                          </Badge>
                        </div>
                        <p className="text-xs text-slate-600">
                          {svc.durationMinutes} min (buffers {svc.beforeBufferMinutes}m /{' '}
                          {svc.afterBufferMinutes}m) •{' '}
                          {formatMoney(svc.priceMinor, svc.currency)}
                        </p>
                      </div>
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={toggleServiceMutation.isPending}
                        onClick={() => toggleServiceMutation.mutate(svc)}
                      >
                        {svc.isActive ? 'Deactivate' : 'Activate'}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      ) : null}

      {/* Tab 3: Providers & Team */}
      {activeTab === 'team' ? (
        <div className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-2">
            {/* Invite Staff */}
            <Card>
              <CardHeader>
                <CardTitle>Invite Team Member</CardTitle>
                <CardDescription>
                  Invite a Provider or Tenant Admin via email.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    inviteMemberMutation.mutate();
                  }}
                  className="space-y-3"
                >
                  <Input
                    label="Email"
                    type="email"
                    placeholder="doctor@acme.com"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    required
                  />
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Select
                      label="Role"
                      value={inviteRole}
                      onChange={(e) =>
                        setInviteRole(e.target.value as 'PROVIDER' | 'TENANT_ADMIN')
                      }
                      options={[
                        { value: 'PROVIDER', label: 'Provider' },
                        { value: 'TENANT_ADMIN', label: 'Tenant Admin' },
                      ]}
                    />
                    <Input
                      label="Full Name (optional)"
                      placeholder="Dr. Jane Smith"
                      value={inviteFullName}
                      onChange={(e) => setInviteFullName(e.target.value)}
                    />
                  </div>
                  <Button type="submit" loading={inviteMemberMutation.isPending}>
                    <UserPlus className="h-4 w-4" aria-hidden="true" />
                    Send Invitation
                  </Button>
                </form>
              </CardContent>
            </Card>

            {/* Create Provider Profile */}
            <Card>
              <CardHeader>
                <CardTitle>Create Provider Profile</CardTitle>
                <CardDescription>
                  Link an active staff member to a public bookable provider profile.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    createProviderMutation.mutate();
                  }}
                  className="space-y-3"
                >
                  <Select
                    label="Team Member"
                    value={provUserId}
                    onChange={(e) => setProvUserId(e.target.value)}
                    required
                  >
                    <option value="">Select active member...</option>
                    {membersQuery.data?.data
                      .filter(
                        (m) =>
                          m.status === 'ACTIVE' &&
                          (m.role === 'PROVIDER' || m.role === 'TENANT_ADMIN'),
                      )
                      .map((m) => (
                        <option key={m._id} value={m.userId}>
                          {m.user?.fullName ?? m.userId} ({m.role})
                        </option>
                      ))}
                  </Select>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Input
                      label="Display Name"
                      placeholder="Dr. Jane Smith"
                      value={provDisplayName}
                      onChange={(e) => {
                        const next = e.target.value;
                        setProvDisplayName(next);
                        if (!provSlug) {
                          setProvSlug(
                            next
                              .toLowerCase()
                              .replace(/[^a-z0-9]+/g, '-')
                              .replace(/^-|-$/g, '')
                              .slice(0, 60),
                          );
                        }
                      }}
                      required
                    />
                    <Input
                      label="Slug"
                      placeholder="dr-jane-smith"
                      value={provSlug}
                      onChange={(e) => setProvSlug(e.target.value)}
                      required
                    />
                  </div>
                  <Input
                    label="Specialty (optional)"
                    placeholder="Physiotherapy"
                    value={provSpecialty}
                    onChange={(e) => setProvSpecialty(e.target.value)}
                  />
                  <div>
                    <p className="mb-1.5 text-sm font-medium text-slate-800">Assigned Services</p>
                    <div className="flex flex-wrap gap-2">
                      {servicesQuery.data?.data.map((svc) => {
                        const checked = provServiceIds.includes(svc._id);
                        return (
                          <label
                            key={svc._id}
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1 text-xs"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setProvServiceIds((prev) =>
                                  checked
                                    ? prev.filter((id) => id !== svc._id)
                                    : [...prev, svc._id],
                                )
                              }
                            />
                            <span>{svc.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                  <Button
                    type="submit"
                    loading={createProviderMutation.isPending}
                    disabled={!provUserId}
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    Create Provider Profile
                  </Button>
                </form>
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Providers</CardTitle>
              </CardHeader>
              <CardContent>
                {providersQuery.isLoading ? (
                  <Spinner />
                ) : (providersQuery.data?.data.length ?? 0) === 0 ? (
                  <p className="text-sm text-slate-500">No providers configured yet.</p>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {providersQuery.data?.data.map((prov) => (
                      <div
                        key={prov._id}
                        className="flex items-center justify-between py-2.5 text-sm"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-slate-900">{prov.displayName}</span>
                            <Badge variant={prov.isActive ? 'success' : 'neutral'}>
                              {prov.isActive ? 'Active' : 'Inactive'}
                            </Badge>
                          </div>
                          <p className="text-xs text-slate-500">
                            {prov.specialty ?? 'General'} • {prov.serviceIds.length} services
                          </p>
                        </div>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => toggleProviderMutation.mutate(prov)}
                        >
                          {prov.isActive ? 'Disable' : 'Enable'}
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Team Memberships</CardTitle>
              </CardHeader>
              <CardContent>
                {membersQuery.isLoading ? (
                  <Spinner />
                ) : (
                  <div className="divide-y divide-slate-100">
                    {membersQuery.data?.data.map((m) => (
                      <div key={m._id} className="flex items-center justify-between py-2.5 text-sm">
                        <div>
                          <p className="font-medium text-slate-900">
                            {m.user?.fullName ?? m.userId}
                          </p>
                          <p className="text-xs text-slate-500">{m.user?.email}</p>
                        </div>
                        <div className="flex items-center gap-2">
                          <Badge variant="info">{m.role}</Badge>
                          <Badge variant={statusBadgeVariant(m.status)}>{m.status}</Badge>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      ) : null}

      {/* Tab 4: Availability Rules & Exceptions */}
      {activeTab === 'availability' ? (
        <div className="space-y-6">
          <Card>
            <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div className="max-w-xs flex-1">
                <Select
                  label="Provider"
                  value={effectiveProviderId}
                  onChange={(e) => setSelectedProviderId(e.target.value)}
                  options={
                    providersQuery.data?.data.map((p) => ({
                      value: p._id,
                      label: p.displayName,
                    })) ?? []
                  }
                />
              </div>
              <Button
                onClick={() => saveRulesMutation.mutate()}
                loading={saveRulesMutation.isPending}
                disabled={!effectiveProviderId}
              >
                Save Weekly Schedule
              </Button>
            </CardContent>
          </Card>

          {effectiveProviderId ? (
            <div className="grid gap-6 lg:grid-cols-3">
              <Card className="lg:col-span-2">
                <CardHeader>
                  <CardTitle>Weekly Availability Rules</CardTitle>
                  <CardDescription>
                    Set working days and 15-minute aligned hours in the provider timezone.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {rulesQuery.isLoading ? (
                    <Spinner />
                  ) : (
                    weeklyDraft.map((rule, idx) => {
                      const win = rule.workingWindows[0] ?? {
                        startTime: '09:00',
                        endTime: '17:00',
                      };
                      return (
                        <div
                          key={rule.dayOfWeek}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 p-3"
                        >
                          <label className="flex w-32 items-center gap-2 text-sm font-medium text-slate-900">
                            <input
                              type="checkbox"
                              checked={rule.isWorkingDay}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setWeeklyDraft((prev) =>
                                  prev.map((item, i) =>
                                    i === idx
                                      ? {
                                          ...item,
                                          isWorkingDay: checked,
                                          workingWindows: checked
                                            ? item.workingWindows.length > 0
                                              ? item.workingWindows
                                              : [{ startTime: '09:00', endTime: '17:00' }]
                                            : [],
                                        }
                                      : item,
                                  ),
                                );
                              }}
                            />
                            <span>{DAY_NAMES[rule.dayOfWeek]}</span>
                          </label>

                          {rule.isWorkingDay ? (
                            <div className="flex items-center gap-2">
                              <select
                                aria-label={`${DAY_NAMES[rule.dayOfWeek]} start time`}
                                value={win.startTime}
                                onChange={(e) => {
                                  const startTime = e.target.value;
                                  setWeeklyDraft((prev) =>
                                    prev.map((item, i) =>
                                      i === idx
                                        ? {
                                            ...item,
                                            workingWindows: [{ startTime, endTime: win.endTime }],
                                          }
                                        : item,
                                    ),
                                  );
                                }}
                                className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm"
                              >
                                {TICK_OPTIONS.slice(0, -1).map((t) => (
                                  <option key={t} value={t}>
                                    {t}
                                  </option>
                                ))}
                              </select>
                              <span className="text-xs text-slate-500">to</span>
                              <select
                                aria-label={`${DAY_NAMES[rule.dayOfWeek]} end time`}
                                value={win.endTime}
                                onChange={(e) => {
                                  const endTime = e.target.value;
                                  setWeeklyDraft((prev) =>
                                    prev.map((item, i) =>
                                      i === idx
                                        ? {
                                            ...item,
                                            workingWindows: [{ startTime: win.startTime, endTime }],
                                          }
                                        : item,
                                    ),
                                  );
                                }}
                                className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm"
                              >
                                {TICK_OPTIONS.slice(1).map((t) => (
                                  <option key={t} value={t}>
                                    {t}
                                  </option>
                                ))}
                              </select>
                            </div>
                          ) : (
                            <span className="text-xs font-medium text-slate-500">Closed</span>
                          )}
                        </div>
                      );
                    })
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>Date Exceptions</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      createExceptionMutation.mutate();
                    }}
                    className="space-y-3"
                  >
                    <Input
                      label="Date"
                      type="date"
                      value={exDate}
                      onChange={(e) => setExDate(e.target.value)}
                      required
                    />
                    <Select
                      label="Type"
                      value={exType}
                      onChange={(e) =>
                        setExType(
                          e.target.value as
                            | 'HOLIDAY_CLOSED'
                            | 'BLOCKED_WINDOW'
                            | 'CUSTOM_HOURS',
                        )
                      }
                      options={[
                        { value: 'HOLIDAY_CLOSED', label: 'Holiday / Closed' },
                        { value: 'BLOCKED_WINDOW', label: 'Blocked Window' },
                        { value: 'CUSTOM_HOURS', label: 'Custom Hours' },
                      ]}
                    />
                    {exType !== 'HOLIDAY_CLOSED' ? (
                      <div className="grid grid-cols-2 gap-2">
                        <Select
                          label="Start"
                          value={exStart}
                          onChange={(e) => setExStart(e.target.value)}
                          options={TICK_OPTIONS.slice(0, -1).map((t) => ({ value: t, label: t }))}
                        />
                        <Select
                          label="End"
                          value={exEnd}
                          onChange={(e) => setExEnd(e.target.value)}
                          options={TICK_OPTIONS.slice(1).map((t) => ({ value: t, label: t }))}
                        />
                      </div>
                    ) : null}
                    <Input
                      label="Reason (optional)"
                      placeholder="Clinic holiday"
                      value={exReason}
                      onChange={(e) => setExReason(e.target.value)}
                    />
                    <Button
                      type="submit"
                      size="sm"
                      className="w-full"
                      loading={createExceptionMutation.isPending}
                    >
                      Add Exception
                    </Button>
                  </form>

                  <div className="divide-y divide-slate-100 border-t border-slate-100 pt-3">
                    {exceptionsQuery.data?.map((ex) => (
                      <div
                        key={ex._id}
                        className="flex items-center justify-between py-2 text-xs"
                      >
                        <div>
                          <p className="font-semibold text-slate-900">
                            {ex.dateLocal} • {ex.type}
                          </p>
                          {ex.reason ? <p className="text-slate-500">{ex.reason}</p> : null}
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => deleteExceptionMutation.mutate(ex._id)}
                          aria-label="Delete exception"
                        >
                          <Trash2 className="h-3.5 w-3.5 text-red-600" aria-hidden="true" />
                        </Button>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            </div>
          ) : (
            <Alert variant="info">Create a provider profile first to manage availability.</Alert>
          )}
        </div>
      ) : null}

      {/* Tab 5: Bookings, Payments & Reconciliations */}
      {activeTab === 'bookings' ? (
        <div className="space-y-6">
          {/* Reconciliation Incidents */}
          {(reconciliationsQuery.data?.data.length ?? 0) > 0 ? (
            <Card className="border-amber-200">
              <CardHeader>
                <div className="flex items-center gap-2 text-amber-900">
                  <AlertTriangle className="h-5 w-5" aria-hidden="true" />
                  <CardTitle>Reconciliation Incidents</CardTitle>
                </div>
              </CardHeader>
              <CardContent className="divide-y divide-amber-100">
                {reconciliationsQuery.data?.data.map((b) => (
                  <div
                    key={b._id}
                    className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="text-sm">
                      <p className="font-semibold text-slate-900">
                        {b.bookingCode} • {b.reconciliation?.status}
                      </p>
                      <p className="text-xs text-slate-600">
                        {b.customerSnapshot.fullName} ({b.customerSnapshot.email})
                      </p>
                    </div>
                    {b.reconciliation?.status === 'MANUAL_ACTION_REQUIRED' ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={resolveReconciliationMutation.isPending}
                        onClick={() => resolveReconciliationMutation.mutate(b._id)}
                      >
                        Mark Resolved
                      </Button>
                    ) : null}
                  </div>
                ))}
              </CardContent>
            </Card>
          ) : null}

          <div className="grid gap-6 lg:grid-cols-2">
            {/* Bookings */}
            <Card>
              <CardHeader className="flex flex-row items-center justify-between gap-2">
                <CardTitle>Bookings</CardTitle>
                <div className="flex items-center gap-2">
                  <select
                    aria-label="Filter booking status"
                    value={bookingStatusFilter}
                    onChange={(e) => setBookingStatusFilter(e.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs"
                  >
                    <option value="">All Statuses</option>
                    <option value="PENDING_PAYMENT">PENDING_PAYMENT</option>
                    <option value="CONFIRMED">CONFIRMED</option>
                    <option value="CANCELLED">CANCELLED</option>
                    <option value="EXPIRED">EXPIRED</option>
                    <option value="REFUNDED">REFUNDED</option>
                  </select>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      void queryClient.invalidateQueries({
                        queryKey: ['admin', selectedTenantId, 'bookings'],
                      })
                    }
                    aria-label="Refresh bookings"
                  >
                    <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                {bookingsQuery.isLoading ? (
                  <Spinner />
                ) : (bookingsQuery.data?.data.length ?? 0) === 0 ? (
                  <p className="text-sm text-slate-500">No bookings found.</p>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {bookingsQuery.data?.data.map((b) => (
                      <div
                        key={b._id}
                        className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="text-sm">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-slate-900">{b.bookingCode}</span>
                            <Badge variant={statusBadgeVariant(b.status)}>{b.status}</Badge>
                          </div>
                          <p className="text-xs text-slate-600">
                            {b.serviceSnapshot.name} with {b.providerSnapshot.displayName}
                          </p>
                          <p className="text-xs text-slate-500">
                            {new Date(b.serviceStartUtc).toLocaleString()} •{' '}
                            {b.customerSnapshot.fullName}
                          </p>
                        </div>
                        {b.status === 'PENDING_PAYMENT' || b.status === 'CONFIRMED' ? (
                          <Button
                            variant="danger"
                            size="sm"
                            loading={cancelBookingMutation.isPending}
                            onClick={() => cancelBookingMutation.mutate(b._id)}
                          >
                            Cancel
                          </Button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Payments */}
            <Card>
              <CardHeader>
                <CardTitle>Payments</CardTitle>
              </CardHeader>
              <CardContent>
                {paymentsQuery.isLoading ? (
                  <Spinner />
                ) : (paymentsQuery.data?.data.length ?? 0) === 0 ? (
                  <p className="text-sm text-slate-500">No payments recorded.</p>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {paymentsQuery.data?.data.map((p) => (
                      <div
                        key={p._id}
                        className="flex items-center justify-between gap-2 py-3 text-sm"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-slate-900">
                              {formatMoney(p.amountMinor, p.currency)}
                            </span>
                            <Badge variant={statusBadgeVariant(p.status)}>{p.status}</Badge>
                            <Badge variant="neutral">{p.gateway}</Badge>
                          </div>
                          <p className="text-xs text-slate-500">
                            {new Date(p.createdAt).toLocaleString()}
                            {p.refundedAmountMinor > 0
                              ? ` • Refunded: ${formatMoney(p.refundedAmountMinor, p.currency)}`
                              : ''}
                          </p>
                        </div>
                        {p.status === 'CAPTURED' ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            loading={refundPaymentMutation.isPending}
                            onClick={() => refundPaymentMutation.mutate(p._id)}
                          >
                            Full Refund
                          </Button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      ) : null}
    </div>
  );
}
