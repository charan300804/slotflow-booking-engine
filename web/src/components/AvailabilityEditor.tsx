import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarOff, Clock, Info, Plus, Save, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { apiFetch } from '../lib/api';
import { getLocalDateKeyInZone } from '../lib/format';
import { ConfirmDialog } from './ConfirmDialog';
import { useToast } from './Toast';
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
  Skeleton,
} from './Ui';

export interface AvailabilityTimeWindow {
  startTime: string;
  endTime: string;
}

export interface AvailabilityRuleItem {
  _id?: string;
  serviceId?: string | null;
  dayOfWeek: number;
  isWorkingDay: boolean;
  workingWindows: AvailabilityTimeWindow[];
  breaks: AvailabilityTimeWindow[];
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
  isActive: boolean;
}

export interface AvailabilityExceptionItem {
  _id: string;
  dateLocal: string;
  type: 'HOLIDAY_CLOSED' | 'BLOCKED_WINDOW' | 'CUSTOM_HOURS';
  windows: AvailabilityTimeWindow[];
  reason?: string;
}

export interface AvailabilityEditorProps {
  tenantId: string;
  providerId: string;
  providerTimezone: string;
  providerName?: string;
  queryKeyPrefix?: string[];
  onErrorMessage?: (err: unknown) => string;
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

const START_TICKS = TICK_OPTIONS.slice(0, -1);
const END_TICKS = TICK_OPTIONS.slice(1);

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function defaultErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Request failed';
}

function buildDefaultWeeklyDraft(): AvailabilityRuleItem[] {
  return [1, 2, 3, 4, 5, 6, 7].map((day) => ({
    dayOfWeek: day,
    isWorkingDay: day <= 5,
    workingWindows: day <= 5 ? [{ startTime: '09:00', endTime: '17:00' }] : [],
    breaks: [],
    effectiveFrom: null,
    effectiveTo: null,
    isActive: true,
  }));
}

function validateNonOverlappingWindows(
  windows: AvailabilityTimeWindow[],
  label: string,
): string | null {
  for (const w of windows) {
    if (toMinutes(w.endTime) <= toMinutes(w.startTime)) {
      return `${label}: end time (${w.endTime}) must be after start time (${w.startTime}).`;
    }
  }
  if (windows.length <= 1) {
    return null;
  }
  const sorted = [...windows].sort((a, b) => toMinutes(a.startTime) - toMinutes(b.startTime));
  for (let i = 1; i < sorted.length; i += 1) {
    if (toMinutes(sorted[i].startTime) < toMinutes(sorted[i - 1].endTime)) {
      return `${label}: time windows cannot overlap (${sorted[i - 1].startTime}–${sorted[i - 1].endTime} and ${sorted[i].startTime}–${sorted[i].endTime}).`;
    }
  }
  return null;
}

const EXCEPTION_TYPE_LABELS: Record<AvailabilityExceptionItem['type'], string> = {
  HOLIDAY_CLOSED: 'Unavailable All Day',
  BLOCKED_WINDOW: 'Blocked Window',
  CUSTOM_HOURS: 'Custom Hours',
};

export function AvailabilityEditor({
  tenantId,
  providerId,
  providerTimezone,
  providerName,
  queryKeyPrefix = ['availability-editor'],
  onErrorMessage = defaultErrorMessage,
}: AvailabilityEditorProps) {
  const queryClient = useQueryClient();
  const toast = useToast();

  const rulesQueryKey = [...queryKeyPrefix, tenantId, 'rules', providerId];
  const exceptionsQueryKey = [...queryKeyPrefix, tenantId, 'exceptions', providerId];

  const rulesQuery = useQuery({
    queryKey: rulesQueryKey,
    enabled: Boolean(tenantId) && Boolean(providerId),
    queryFn: () =>
      apiFetch<AvailabilityRuleItem[]>(
        `/api/v1/tenants/${tenantId}/providers/${providerId}/availability-rules`,
      ),
  });

  const exceptionsQuery = useQuery({
    queryKey: exceptionsQueryKey,
    enabled: Boolean(tenantId) && Boolean(providerId),
    queryFn: () =>
      apiFetch<AvailabilityExceptionItem[]>(
        `/api/v1/tenants/${tenantId}/providers/${providerId}/availability-exceptions`,
      ),
  });

  const [weeklyDraft, setWeeklyDraft] = useState<AvailabilityRuleItem[]>(buildDefaultWeeklyDraft);
  const [scheduleValidationError, setScheduleValidationError] = useState<string | null>(null);

  // Preserve seasonal rules (rules with effectiveFrom or effectiveTo on serviceId === null)
  const preservedSeasonalRules = useMemo(() => {
    if (!rulesQuery.data) return [];
    return rulesQuery.data.filter(
      (r) => !r.serviceId && Boolean(r.effectiveFrom || r.effectiveTo),
    );
  }, [rulesQuery.data]);

  useEffect(() => {
    if (!rulesQuery.data) {
      setWeeklyDraft(buildDefaultWeeklyDraft());
      return;
    }
    const byDay = new Map<number, AvailabilityRuleItem>();
    for (const r of rulesQuery.data) {
      if (!r.serviceId && !r.effectiveFrom && !r.effectiveTo) {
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
                ? existing.workingWindows.map((w) => ({ ...w }))
                : existing.isWorkingDay
                  ? [{ startTime: '09:00', endTime: '17:00' }]
                  : [],
            breaks: (existing.breaks ?? []).map((b) => ({ ...b })),
            effectiveFrom: null,
            effectiveTo: null,
            isActive: existing.isActive,
          };
        }
        return {
          dayOfWeek: day,
          isWorkingDay: day <= 5,
          workingWindows: day <= 5 ? [{ startTime: '09:00', endTime: '17:00' }] : [],
          breaks: [],
          effectiveFrom: null,
          effectiveTo: null,
          isActive: true,
        };
      }),
    );
    setScheduleValidationError(null);
  }, [rulesQuery.data, providerId]);

  const saveRulesMutation = useMutation({
    mutationFn: () => {
      const weeklyPayload = weeklyDraft.map((r) => ({
        dayOfWeek: r.dayOfWeek,
        isWorkingDay: r.isWorkingDay,
        workingWindows: r.isWorkingDay ? r.workingWindows : [],
        breaks: r.isWorkingDay ? (r.breaks ?? []) : [],
        effectiveFrom: null,
        effectiveTo: null,
        isActive: true,
      }));

      // Preserve existing seasonal rules so saving weekly hours never silently deletes them.
      const seasonalPayload = preservedSeasonalRules.map((r) => ({
        dayOfWeek: r.dayOfWeek,
        isWorkingDay: r.isWorkingDay,
        workingWindows: r.isWorkingDay ? r.workingWindows : [],
        breaks: r.breaks ?? [],
        effectiveFrom: r.effectiveFrom ?? null,
        effectiveTo: r.effectiveTo ?? null,
        isActive: r.isActive,
      }));

      return apiFetch<AvailabilityRuleItem[]>(
        `/api/v1/tenants/${tenantId}/providers/${providerId}/availability-rules`,
        {
          method: 'PUT',
          body: {
            serviceId: null,
            rules: [...weeklyPayload, ...seasonalPayload],
          },
        },
      );
    },
    onSuccess: () => {
      setScheduleValidationError(null);
      toast.success('Weekly availability rules saved.');
      void queryClient.invalidateQueries({ queryKey: rulesQueryKey });
    },
    onError: (err) => {
      const msg = onErrorMessage(err);
      setScheduleValidationError(msg);
      toast.error(msg, 'Failed to save schedule');
    },
  });

  const handleSaveRules = () => {
    for (const rule of weeklyDraft) {
      if (!rule.isWorkingDay) continue;
      if (rule.workingWindows.length === 0) {
        setScheduleValidationError(
          `${DAY_NAMES[rule.dayOfWeek]} is marked as working — add at least one shift window.`,
        );
        return;
      }
      const shiftErr = validateNonOverlappingWindows(
        rule.workingWindows,
        `${DAY_NAMES[rule.dayOfWeek]} shifts`,
      );
      if (shiftErr) {
        setScheduleValidationError(shiftErr);
        return;
      }
      const breakErr = validateNonOverlappingWindows(
        rule.breaks,
        `${DAY_NAMES[rule.dayOfWeek]} breaks`,
      );
      if (breakErr) {
        setScheduleValidationError(breakErr);
        return;
      }
    }
    setScheduleValidationError(null);
    saveRulesMutation.mutate();
  };

  // Exceptions state
  const todayLocal = useMemo(
    () => getLocalDateKeyInZone(new Date(), providerTimezone),
    [providerTimezone],
  );
  const [exDate, setExDate] = useState('');
  const [exType, setExType] = useState<'HOLIDAY_CLOSED' | 'BLOCKED_WINDOW' | 'CUSTOM_HOURS'>(
    'HOLIDAY_CLOSED',
  );
  const [exWindows, setExWindows] = useState<AvailabilityTimeWindow[]>([
    { startTime: '09:00', endTime: '12:00' },
  ]);
  const [exReason, setExReason] = useState('');
  const [exError, setExError] = useState<string | null>(null);
  const [deletingException, setDeletingException] =
    useState<AvailabilityExceptionItem | null>(null);

  const createExceptionMutation = useMutation({
    mutationFn: () =>
      apiFetch<AvailabilityExceptionItem>(
        `/api/v1/tenants/${tenantId}/providers/${providerId}/availability-exceptions`,
        {
          method: 'POST',
          body: {
            dateLocal: exDate,
            type: exType,
            windows: exType === 'HOLIDAY_CLOSED' ? [] : exWindows,
            ...(exReason.trim() ? { reason: exReason.trim() } : {}),
          },
        },
      ),
    onSuccess: () => {
      setExDate('');
      setExReason('');
      setExWindows([{ startTime: '09:00', endTime: '12:00' }]);
      setExError(null);
      toast.success('Date exception added.');
      void queryClient.invalidateQueries({ queryKey: exceptionsQueryKey });
    },
    onError: (err) => {
      const msg = onErrorMessage(err);
      setExError(msg);
      toast.error(msg, 'Failed to add exception');
    },
  });

  const deleteExceptionMutation = useMutation({
    mutationFn: (exceptionId: string) =>
      apiFetch(
        `/api/v1/tenants/${tenantId}/providers/${providerId}/availability-exceptions/${exceptionId}`,
        { method: 'DELETE' },
      ),
    onSuccess: () => {
      setDeletingException(null);
      toast.success('Availability exception removed.');
      void queryClient.invalidateQueries({ queryKey: exceptionsQueryKey });
    },
    onError: (err) => {
      toast.error(onErrorMessage(err), 'Failed to delete exception');
    },
  });

  const handleCreateException = (e: React.FormEvent) => {
    e.preventDefault();
    if (!exDate) {
      setExError('Please select a date.');
      return;
    }
    if (todayLocal && exDate < todayLocal) {
      setExError(`Date cannot be in the past (${todayLocal} or later).`);
      return;
    }
    if (exType !== 'HOLIDAY_CLOSED') {
      const winErr = validateNonOverlappingWindows(exWindows, 'Exception windows');
      if (winErr) {
        setExError(winErr);
        return;
      }
    }
    setExError(null);
    createExceptionMutation.mutate();
  };

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      {/* Weekly Schedule */}
      <Card className="lg:col-span-2">
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle>Weekly Working Hours</CardTitle>
            <CardDescription>
              {providerName ? `${providerName} · ` : ''}
              Times are evaluated in <span className="font-mono text-xs">{providerTimezone}</span>{' '}
              on a 15-minute grid. Split shifts and breaks are supported.
            </CardDescription>
          </div>
          <Button
            size="sm"
            loading={saveRulesMutation.isPending}
            onClick={handleSaveRules}
          >
            <Save className="h-4 w-4" aria-hidden="true" />
            Save Weekly Schedule
          </Button>
        </CardHeader>

        <CardContent className="space-y-3">
          {preservedSeasonalRules.length > 0 ? (
            <Alert variant="info">
              <div className="flex items-center gap-2 text-xs">
                <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {preservedSeasonalRules.length} seasonal override rule
                  {preservedSeasonalRules.length === 1 ? '' : 's'} active for this provider —
                  saving weekly hours will preserve them automatically.
                </span>
              </div>
            </Alert>
          ) : null}

          {scheduleValidationError ? (
            <Alert variant="error">{scheduleValidationError}</Alert>
          ) : null}

          {rulesQuery.isLoading ? (
            <div className="space-y-2.5">
              {Array.from({ length: 7 }).map((_, i) => (
                <Skeleton key={i} className="h-14 w-full rounded-lg" />
              ))}
            </div>
          ) : (
            weeklyDraft.map((rule, dayIdx) => (
              <div
                key={rule.dayOfWeek}
                className="rounded-xl border border-slate-200 bg-slate-50/40 p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex cursor-pointer items-center gap-2.5 text-sm font-semibold text-slate-900">
                    <input
                      type="checkbox"
                      checked={rule.isWorkingDay}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setWeeklyDraft((prev) =>
                          prev.map((item, i) =>
                            i === dayIdx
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
                      className="h-4 w-4 rounded border-slate-300 text-[#0F766E] focus:ring-[#0F766E]"
                    />
                    <span>{DAY_NAMES[rule.dayOfWeek]}</span>
                  </label>

                  {rule.isWorkingDay ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          setWeeklyDraft((prev) =>
                            prev.map((item, i) => {
                              if (i !== dayIdx) return item;
                              const last = item.workingWindows[item.workingWindows.length - 1];
                              const nextStart =
                                last && toMinutes(last.endTime) < 22 * 60
                                  ? last.endTime
                                  : '13:00';
                              const nextEnd =
                                toMinutes(nextStart) + 180 <= 24 * 60
                                  ? TICK_OPTIONS[
                                      Math.min(
                                        TICK_OPTIONS.length - 1,
                                        TICK_OPTIONS.indexOf(nextStart) + 12,
                                      )
                                    ]
                                  : '24:00';
                              return {
                                ...item,
                                workingWindows: [
                                  ...item.workingWindows,
                                  { startTime: nextStart, endTime: nextEnd },
                                ],
                              };
                            }),
                          )
                        }
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        Shift
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          setWeeklyDraft((prev) =>
                            prev.map((item, i) =>
                              i === dayIdx
                                ? {
                                    ...item,
                                    breaks: [
                                      ...item.breaks,
                                      { startTime: '12:00', endTime: '13:00' },
                                    ],
                                  }
                                : item,
                            ),
                          )
                        }
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        Break
                      </Button>
                    </div>
                  ) : (
                    <Badge variant="neutral">Closed</Badge>
                  )}
                </div>

                {rule.isWorkingDay ? (
                  <div className="mt-3 space-y-2.5 border-t border-slate-200/70 pt-3">
                    {/* Working Windows */}
                    <div className="space-y-2">
                      <p className="text-xs font-medium uppercase tracking-wide text-slate-600">
                        Working Shifts
                      </p>
                      {rule.workingWindows.map((win, wIdx) => (
                        <div key={wIdx} className="flex flex-wrap items-center gap-2">
                          <Clock className="h-3.5 w-3.5 text-teal-700" aria-hidden="true" />
                          <select
                            aria-label={`${DAY_NAMES[rule.dayOfWeek]} shift ${wIdx + 1} start`}
                            value={win.startTime}
                            onChange={(e) => {
                              const startTime = e.target.value;
                              setWeeklyDraft((prev) =>
                                prev.map((item, i) =>
                                  i === dayIdx
                                    ? {
                                        ...item,
                                        workingWindows: item.workingWindows.map((w, j) =>
                                          j === wIdx ? { ...w, startTime } : w,
                                        ),
                                      }
                                    : item,
                                ),
                              );
                            }}
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm tabular-nums focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-teal-600/20"
                          >
                            {START_TICKS.map((t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            ))}
                          </select>
                          <span className="text-xs text-slate-500">to</span>
                          <select
                            aria-label={`${DAY_NAMES[rule.dayOfWeek]} shift ${wIdx + 1} end`}
                            value={win.endTime}
                            onChange={(e) => {
                              const endTime = e.target.value;
                              setWeeklyDraft((prev) =>
                                prev.map((item, i) =>
                                  i === dayIdx
                                    ? {
                                        ...item,
                                        workingWindows: item.workingWindows.map((w, j) =>
                                          j === wIdx ? { ...w, endTime } : w,
                                        ),
                                      }
                                    : item,
                                ),
                              );
                            }}
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm tabular-nums focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-teal-600/20"
                          >
                            {END_TICKS.map((t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            ))}
                          </select>
                          {rule.workingWindows.length > 1 ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={`Remove ${DAY_NAMES[rule.dayOfWeek]} shift ${wIdx + 1}`}
                              onClick={() =>
                                setWeeklyDraft((prev) =>
                                  prev.map((item, i) =>
                                    i === dayIdx
                                      ? {
                                          ...item,
                                          workingWindows: item.workingWindows.filter(
                                            (_, j) => j !== wIdx,
                                          ),
                                        }
                                      : item,
                                  ),
                                )
                              }
                            >
                              <Trash2 className="h-3.5 w-3.5 text-rose-600" aria-hidden="true" />
                            </Button>
                          ) : null}
                        </div>
                      ))}
                    </div>

                    {/* Breaks */}
                    {rule.breaks.length > 0 ? (
                      <div className="space-y-2 border-t border-slate-200/60 pt-2">
                        <p className="text-xs font-medium uppercase tracking-wide text-slate-600">
                          Breaks
                        </p>
                        {rule.breaks.map((brk, bIdx) => (
                          <div key={bIdx} className="flex flex-wrap items-center gap-2">
                            <CalendarOff
                              className="h-3.5 w-3.5 text-amber-700"
                              aria-hidden="true"
                            />
                            <select
                              aria-label={`${DAY_NAMES[rule.dayOfWeek]} break ${bIdx + 1} start`}
                              value={brk.startTime}
                              onChange={(e) => {
                                const startTime = e.target.value;
                                setWeeklyDraft((prev) =>
                                  prev.map((item, i) =>
                                    i === dayIdx
                                      ? {
                                          ...item,
                                          breaks: item.breaks.map((b, j) =>
                                            j === bIdx ? { ...b, startTime } : b,
                                          ),
                                        }
                                      : item,
                                  ),
                                );
                              }}
                              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm tabular-nums focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-teal-600/20"
                            >
                              {START_TICKS.map((t) => (
                                <option key={t} value={t}>
                                  {t}
                                </option>
                              ))}
                            </select>
                            <span className="text-xs text-slate-500">to</span>
                            <select
                              aria-label={`${DAY_NAMES[rule.dayOfWeek]} break ${bIdx + 1} end`}
                              value={brk.endTime}
                              onChange={(e) => {
                                const endTime = e.target.value;
                                setWeeklyDraft((prev) =>
                                  prev.map((item, i) =>
                                    i === dayIdx
                                      ? {
                                          ...item,
                                          breaks: item.breaks.map((b, j) =>
                                            j === bIdx ? { ...b, endTime } : b,
                                          ),
                                        }
                                      : item,
                                  ),
                                );
                              }}
                              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm tabular-nums focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-teal-600/20"
                            >
                              {END_TICKS.map((t) => (
                                <option key={t} value={t}>
                                  {t}
                                </option>
                              ))}
                            </select>
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={`Remove ${DAY_NAMES[rule.dayOfWeek]} break ${bIdx + 1}`}
                              onClick={() =>
                                setWeeklyDraft((prev) =>
                                  prev.map((item, i) =>
                                    i === dayIdx
                                      ? {
                                          ...item,
                                          breaks: item.breaks.filter((_, j) => j !== bIdx),
                                        }
                                      : item,
                                  ),
                                )
                              }
                            >
                              <Trash2 className="h-3.5 w-3.5 text-rose-600" aria-hidden="true" />
                            </Button>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ))
          )}
        </CardContent>
      </Card>

      {/* Date Exceptions */}
      <Card>
        <CardHeader>
          <CardTitle>Time Off &amp; Exceptions</CardTitle>
          <CardDescription>
            Override specific dates for holidays, blocked hours, or special shifts.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={handleCreateException} className="space-y-3">
            {exError ? <Alert variant="error">{exError}</Alert> : null}
            <Input
              label="Date"
              type="date"
              min={todayLocal || undefined}
              value={exDate}
              onChange={(e) => {
                setExDate(e.target.value);
                if (exError) setExError(null);
              }}
              required
            />
            <Select
              label="Exception Type"
              value={exType}
              onChange={(e) => {
                setExType(
                  e.target.value as 'HOLIDAY_CLOSED' | 'BLOCKED_WINDOW' | 'CUSTOM_HOURS',
                );
                if (exError) setExError(null);
              }}
              options={[
                { value: 'HOLIDAY_CLOSED', label: 'Unavailable All Day' },
                { value: 'BLOCKED_WINDOW', label: 'Blocked Window' },
                { value: 'CUSTOM_HOURS', label: 'Custom Hours' },
              ]}
            />

            {exType !== 'HOLIDAY_CLOSED' ? (
              <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/60 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-700">Time Windows</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setExWindows((prev) => [...prev, { startTime: '13:00', endTime: '17:00' }])
                    }
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    Window
                  </Button>
                </div>
                {exWindows.map((win, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <Select
                      aria-label={`Exception window ${idx + 1} start`}
                      value={win.startTime}
                      onChange={(e) => {
                        const startTime = e.target.value;
                        setExWindows((prev) =>
                          prev.map((w, i) => (i === idx ? { ...w, startTime } : w)),
                        );
                        if (exError) setExError(null);
                      }}
                      options={START_TICKS.map((t) => ({ value: t, label: t }))}
                    />
                    <span className="text-xs text-slate-500">to</span>
                    <Select
                      aria-label={`Exception window ${idx + 1} end`}
                      value={win.endTime}
                      onChange={(e) => {
                        const endTime = e.target.value;
                        setExWindows((prev) =>
                          prev.map((w, i) => (i === idx ? { ...w, endTime } : w)),
                        );
                        if (exError) setExError(null);
                      }}
                      options={END_TICKS.map((t) => ({ value: t, label: t }))}
                    />
                    {exWindows.length > 1 ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Remove exception window ${idx + 1}`}
                        onClick={() =>
                          setExWindows((prev) => prev.filter((_, i) => i !== idx))
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5 text-rose-600" aria-hidden="true" />
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}

            <Input
              label="Reason (optional)"
              placeholder="Public holiday, personal leave, etc."
              value={exReason}
              onChange={(e) => setExReason(e.target.value)}
            />
            <Button
              type="submit"
              size="sm"
              className="w-full"
              loading={createExceptionMutation.isPending}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add Exception
            </Button>
          </form>

          <div className="divide-y divide-slate-100 border-t border-slate-100 pt-3">
            {exceptionsQuery.isLoading ? (
              <div className="space-y-2">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            ) : (exceptionsQuery.data?.length ?? 0) === 0 ? (
              <p className="text-xs text-slate-500">No date exceptions scheduled.</p>
            ) : (
              exceptionsQuery.data?.map((ex) => (
                <div key={ex._id} className="flex items-start justify-between gap-2 py-2.5 text-xs">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono font-semibold text-slate-900">
                        {ex.dateLocal}
                      </span>
                      <Badge
                        variant={
                          ex.type === 'HOLIDAY_CLOSED'
                            ? 'danger'
                            : ex.type === 'BLOCKED_WINDOW'
                              ? 'warning'
                              : 'info'
                        }
                      >
                        {EXCEPTION_TYPE_LABELS[ex.type]}
                      </Badge>
                    </div>
                    {ex.windows.length > 0 ? (
                      <p className="mt-1 font-mono text-slate-700">
                        {ex.windows.map((w) => `${w.startTime}–${w.endTime}`).join(', ')}
                      </p>
                    ) : null}
                    {ex.reason ? <p className="mt-0.5 text-slate-600">{ex.reason}</p> : null}
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setDeletingException(ex)}
                    aria-label={`Delete exception on ${ex.dateLocal}`}
                  >
                    <Trash2 className="h-3.5 w-3.5 text-rose-600" aria-hidden="true" />
                  </Button>
                </div>
              ))
            )}
          </div>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={Boolean(deletingException)}
        onClose={() => setDeletingException(null)}
        onConfirm={() => {
          if (deletingException) {
            deleteExceptionMutation.mutate(deletingException._id);
          }
        }}
        loading={deleteExceptionMutation.isPending}
        title="Delete availability exception?"
        description={
          deletingException
            ? `Remove the ${EXCEPTION_TYPE_LABELS[deletingException.type]} override on ${deletingException.dateLocal}? Weekly working hours will apply again for this date.`
            : undefined
        }
        confirmLabel="Delete Exception"
        variant="danger"
      />
    </div>
  );
}
