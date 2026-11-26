import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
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

interface ProviderProfileItem {
  _id: string;
  tenantId: string;
  userId: string;
  displayName: string;
  slug: string;
  specialty?: string;
  timezone: string;
  isActive: boolean;
}

interface BookingItem {
  _id: string;
  bookingCode: string;
  status: string;
  serviceStartUtc: string;
  serviceEndUtc: string;
  serviceSnapshot: { name: string; durationMinutes: number; priceMinor: number; currency: string };
  customerSnapshot: { fullName: string; email: string };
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

function bookingBadgeVariant(status: string): BadgeVariant {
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
    default:
      return 'info';
  }
}

function getErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    return err.message;
  }
  return err instanceof Error ? err.message : 'Request failed';
}

export function ProviderDashboard() {
  const { user, memberships, activeTenantId } = useAuth();
  const queryClient = useQueryClient();

  const providerMemberships = useMemo(
    () =>
      memberships.filter(
        (m) => (m.role === 'PROVIDER' || m.role === 'TENANT_ADMIN') && m.status === 'ACTIVE',
      ),
    [memberships],
  );

  const selectedTenantId = useMemo(() => {
    if (activeTenantId && providerMemberships.some((m) => m.tenantId === activeTenantId)) {
      return activeTenantId;
    }
    return providerMemberships[0]?.tenantId ?? null;
  }, [activeTenantId, providerMemberships]);

  const [statusMessage, setStatusMessage] = useState<{
    variant: 'success' | 'error';
    text: string;
  } | null>(null);

  const providersQuery = useQuery({
    queryKey: ['provider-dashboard', selectedTenantId, 'providers'],
    enabled: Boolean(selectedTenantId),
    queryFn: () =>
      apiFetchPaginated<ProviderProfileItem>(
        `/api/v1/tenants/${selectedTenantId}/providers?limit=100`,
      ),
  });

  const ownProvider = useMemo(() => {
    const list = providersQuery.data?.data ?? [];
    return list.find((p) => p.userId === user?.id) ?? list[0] ?? null;
  }, [providersQuery.data, user?.id]);

  // Socket.IO subscribe:provider
  useEffect(() => {
    if (!selectedTenantId || !ownProvider?._id) return;
    const socket = getOrCreateSocket();
    if (!socket) return;

    socket.emit('subscribe:provider', {
      tenantId: selectedTenantId,
      providerId: ownProvider._id,
    });

    const unbindReconnect = bindSocketReconnectInvalidation(socket, queryClient);

    const handleLiveBooking = () => {
      void queryClient.invalidateQueries({
        queryKey: ['provider-dashboard', selectedTenantId, 'bookings'],
      });
    };

    socket.on('booking:created', handleLiveBooking);
    socket.on('booking:confirmed', handleLiveBooking);
    socket.on('booking:cancelled', handleLiveBooking);
    socket.on('booking:expired', handleLiveBooking);

    return () => {
      socket.emit('unsubscribe:provider', {
        tenantId: selectedTenantId,
        providerId: ownProvider._id,
      });
      socket.off('booking:created', handleLiveBooking);
      socket.off('booking:confirmed', handleLiveBooking);
      socket.off('booking:cancelled', handleLiveBooking);
      socket.off('booking:expired', handleLiveBooking);
      unbindReconnect();
    };
  }, [selectedTenantId, ownProvider?._id, queryClient]);

  const bookingsQuery = useQuery({
    queryKey: ['provider-dashboard', selectedTenantId, 'bookings'],
    enabled: Boolean(selectedTenantId),
    queryFn: () =>
      apiFetchPaginated<BookingItem>(`/api/v1/tenants/${selectedTenantId}/bookings?limit=50`),
  });

  const rulesQuery = useQuery({
    queryKey: ['provider-dashboard', selectedTenantId, 'rules', ownProvider?._id],
    enabled: Boolean(selectedTenantId) && Boolean(ownProvider?._id),
    queryFn: () =>
      apiFetch<AvailabilityRuleItem[]>(
        `/api/v1/tenants/${selectedTenantId}/providers/${ownProvider!._id}/availability-rules`,
      ),
  });

  const exceptionsQuery = useQuery({
    queryKey: ['provider-dashboard', selectedTenantId, 'exceptions', ownProvider?._id],
    enabled: Boolean(selectedTenantId) && Boolean(ownProvider?._id),
    queryFn: () =>
      apiFetch<AvailabilityExceptionItem[]>(
        `/api/v1/tenants/${selectedTenantId}/providers/${ownProvider!._id}/availability-exceptions`,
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
        `/api/v1/tenants/${selectedTenantId}/providers/${ownProvider!._id}/availability-rules`,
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
      setStatusMessage({ variant: 'success', text: 'Your weekly availability was updated.' });
      void queryClient.invalidateQueries({
        queryKey: ['provider-dashboard', selectedTenantId, 'rules', ownProvider?._id],
      });
    },
    onError: (err) => setStatusMessage({ variant: 'error', text: getErrorMessage(err) }),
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
        `/api/v1/tenants/${selectedTenantId}/providers/${ownProvider!._id}/availability-exceptions`,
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
      setStatusMessage({ variant: 'success', text: 'Availability exception added.' });
      void queryClient.invalidateQueries({
        queryKey: ['provider-dashboard', selectedTenantId, 'exceptions', ownProvider?._id],
      });
    },
    onError: (err) => setStatusMessage({ variant: 'error', text: getErrorMessage(err) }),
  });

  const deleteExceptionMutation = useMutation({
    mutationFn: (exceptionId: string) =>
      apiFetch(
        `/api/v1/tenants/${selectedTenantId}/providers/${ownProvider!._id}/availability-exceptions/${exceptionId}`,
        { method: 'DELETE' },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ['provider-dashboard', selectedTenantId, 'exceptions', ownProvider?._id],
      });
    },
    onError: (err) => setStatusMessage({ variant: 'error', text: getErrorMessage(err) }),
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Provider Schedule</h1>
          <p className="text-sm text-slate-600">
            {ownProvider
              ? `${ownProvider.displayName} • ${ownProvider.timezone}`
              : 'View your assigned appointments and manage availability'}
          </p>
        </div>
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

      {statusMessage ? (
        <Alert variant={statusMessage.variant}>{statusMessage.text}</Alert>
      ) : null}

      {/* Assigned Appointments */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <CalendarClock className="h-5 w-5 text-blue-700" aria-hidden="true" />
            <CardTitle>Assigned Appointments</CardTitle>
          </div>
          <CardDescription>
            Live updates are pushed automatically when bookings are held, confirmed, or cancelled.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {bookingsQuery.isLoading ? (
            <Spinner />
          ) : (bookingsQuery.data?.data.length ?? 0) === 0 ? (
            <p className="text-sm text-slate-500">No assigned appointments yet.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {bookingsQuery.data?.data.map((b) => (
                <div
                  key={b._id}
                  className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-slate-900">{b.bookingCode}</span>
                      <Badge variant={bookingBadgeVariant(b.status)}>{b.status}</Badge>
                    </div>
                    <p className="text-sm text-slate-700">
                      {b.serviceSnapshot.name} ({b.serviceSnapshot.durationMinutes} min) •{' '}
                      {b.customerSnapshot.fullName}
                    </p>
                    <p className="text-xs text-slate-500">
                      {new Date(b.serviceStartUtc).toLocaleString()} –{' '}
                      {new Date(b.serviceEndUtc).toLocaleTimeString()}
                    </p>
                  </div>
                  <div className="text-sm font-semibold text-slate-900">
                    {formatMoney(b.serviceSnapshot.priceMinor, b.serviceSnapshot.currency)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Availability Controls */}
      {ownProvider ? (
        <div className="grid gap-6 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader className="flex flex-row items-center justify-between gap-2">
              <div>
                <CardTitle>Weekly Working Hours</CardTitle>
                <CardDescription>Timezone: {ownProvider.timezone}</CardDescription>
              </div>
              <Button
                size="sm"
                loading={saveRulesMutation.isPending}
                onClick={() => saveRulesMutation.mutate()}
              >
                Save Hours
              </Button>
            </CardHeader>
            <CardContent className="space-y-2.5">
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
                        <span className="text-xs font-medium text-slate-500">Unavailable</span>
                      )}
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Time Off &amp; Exceptions</CardTitle>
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
                      e.target.value as 'HOLIDAY_CLOSED' | 'BLOCKED_WINDOW' | 'CUSTOM_HOURS',
                    )
                  }
                  options={[
                    { value: 'HOLIDAY_CLOSED', label: 'Unavailable All Day' },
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
                  placeholder="Out of office"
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
                  <div key={ex._id} className="flex items-center justify-between py-2 text-xs">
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
        <Alert variant="info">
          No provider profile is linked to your account in this workspace yet. Ask your Tenant Admin
          to create your provider profile.
        </Alert>
      )}
    </div>
  );
}
