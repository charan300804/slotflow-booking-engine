import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Clock, FileText, User } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { apiFetch } from '../lib/api';
import {
  formatDateInZone,
  formatDateTimeInZone,
  formatTimeInZone,
  getLocalDateKeyInZone,
} from '../lib/format';
import type { BookingItem } from '../pages/dashboards/admin/types';
import { getErrorMessage, statusBadgeVariant } from '../pages/dashboards/admin/utils';
import { useToast } from './Toast';
import {
  Alert,
  Badge,
  Button,
  Drawer,
  Input,
  Skeleton,
  Textarea,
  formatMoney,
} from './Ui';

interface AvailableSlotDto {
  slotStartUtc: string;
  serviceEndUtc: string;
  localStartDisplay: string;
  localOffset: string;
}

interface AvailabilityResponseDto {
  providerTimezone: string;
  slots: AvailableSlotDto[];
}

export interface BookingDetailDrawerProps {
  booking: BookingItem | null;
  timezone: string;
  onClose: () => void;
  onReschedule?: (booking: BookingItem) => void;
  onCancel?: (booking: BookingItem) => void;
  canCancel?: boolean;
}

export function BookingDetailDrawer({
  booking,
  timezone,
  onClose,
  onReschedule,
  onCancel,
  canCancel = true,
}: BookingDetailDrawerProps) {
  const canMutate =
    booking?.status === 'CONFIRMED' || booking?.status === 'PENDING_PAYMENT';
  const displayZone = booking?.providerTimezone || timezone || 'UTC';

  return (
    <Drawer
      open={Boolean(booking)}
      onClose={onClose}
      title={booking ? `Booking ${booking.bookingCode}` : 'Booking Details'}
      description={
        booking
          ? `${booking.serviceSnapshot.name} · ${booking.providerSnapshot.displayName}`
          : undefined
      }
      size="md"
    >
      {booking ? (
        <div className="space-y-5 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <div className="space-y-1">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Status
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={statusBadgeVariant(booking.status)}>{booking.status}</Badge>
                {booking.reconciliation && booking.reconciliation.status !== 'NONE' ? (
                  <Badge variant={statusBadgeVariant(booking.reconciliation.status)}>
                    {booking.reconciliation.status}
                  </Badge>
                ) : null}
              </div>
            </div>
            <div className="text-right">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Total
              </p>
              <p className="font-display text-lg font-bold text-slate-900 tabular-nums">
                {formatMoney(booking.pricing.totalMinor, booking.pricing.currency)}
              </p>
            </div>
          </div>

          <div className="space-y-3 rounded-xl border border-slate-200 p-4">
            <div className="flex items-start gap-2.5">
              <CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-[#0F766E]" />
              <div>
                <p className="font-semibold text-slate-900">
                  {formatDateInZone(booking.serviceStartUtc, displayZone)}
                </p>
                <p className="text-xs text-slate-600 tabular-nums">
                  {formatTimeInZone(booking.serviceStartUtc, displayZone)} –{' '}
                  {formatTimeInZone(booking.serviceEndUtc, displayZone)} ({displayZone})
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {booking.serviceSnapshot.durationMinutes} min session
                  {booking.serviceSnapshot.beforeBufferMinutes ||
                  booking.serviceSnapshot.afterBufferMinutes
                    ? ` · Buffers ${booking.serviceSnapshot.beforeBufferMinutes ?? 0}m / ${
                        booking.serviceSnapshot.afterBufferMinutes ?? 0
                      }m`
                    : ''}
                </p>
              </div>
            </div>

            <div className="flex items-start gap-2.5 border-t border-slate-100 pt-3">
              <User className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
              <div>
                <p className="font-semibold text-slate-900">
                  {booking.customerSnapshot.fullName}
                </p>
                <p className="text-xs text-slate-600">{booking.customerSnapshot.email}</p>
              </div>
            </div>

            {booking.notes ? (
              <div className="flex items-start gap-2.5 border-t border-slate-100 pt-3">
                <FileText className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
                <div>
                  <p className="text-xs font-medium text-slate-700">Notes</p>
                  <p className="text-xs text-slate-600">{booking.notes}</p>
                </div>
              </div>
            ) : null}
          </div>

          <dl className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 p-4 text-xs">
            <div>
              <dt className="text-slate-500">Provider</dt>
              <dd className="mt-0.5 font-medium text-slate-900">
                {booking.providerSnapshot.displayName}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Refunded</dt>
              <dd className="mt-0.5 font-medium text-slate-900 tabular-nums">
                {formatMoney(booking.pricing.refundedMinor, booking.pricing.currency)}
              </dd>
            </div>
            {booking.hold?.expiresAt && booking.status === 'PENDING_PAYMENT' ? (
              <div className="col-span-2">
                <dt className="text-slate-500">Hold Expires</dt>
                <dd className="mt-0.5 font-medium text-amber-800">
                  {formatDateTimeInZone(booking.hold.expiresAt, displayZone)}
                </dd>
              </div>
            ) : null}
            {booking.cancellation?.cancelledAt ? (
              <div className="col-span-2 space-y-1 border-t border-slate-100 pt-2">
                <dt className="font-semibold text-rose-800">Cancellation Details</dt>
                <dd className="text-slate-700">
                  Cancelled at {formatDateTimeInZone(booking.cancellation.cancelledAt, displayZone)}
                  {booking.cancellation.cancelledByRole
                    ? ` by ${booking.cancellation.cancelledByRole}`
                    : ''}
                </dd>
                {booking.cancellation.reason ? (
                  <dd className="text-slate-600">Reason: {booking.cancellation.reason}</dd>
                ) : null}
              </div>
            ) : null}
          </dl>

          {canMutate && (onReschedule || (canCancel && onCancel)) ? (
            <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-4">
              {onReschedule ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    onClose();
                    onReschedule(booking);
                  }}
                >
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                  Reschedule
                </Button>
              ) : null}
              {canCancel && onCancel ? (
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => {
                    onClose();
                    onCancel(booking);
                  }}
                >
                  Cancel Booking
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </Drawer>
  );
}

export interface RescheduleBookingDrawerProps {
  booking: BookingItem | null;
  tenantId: string;
  tenantSlug?: string;
  fallbackTimezone: string;
  onClose: () => void;
  invalidateKeys: unknown[][];
}

export function RescheduleBookingDrawer({
  booking,
  tenantId,
  tenantSlug,
  fallbackTimezone,
  onClose,
  invalidateKeys,
}: RescheduleBookingDrawerProps) {
  const queryClient = useQueryClient();
  const toast = useToast();

  const zone = booking?.providerTimezone || fallbackTimezone || 'UTC';
  const todayLocal = useMemo(() => getLocalDateKeyInZone(new Date(), zone), [zone]);

  const [selectedDate, setSelectedDate] = useState('');
  const [selectedSlotUtc, setSelectedSlotUtc] = useState('');
  const [reason, setReason] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (booking) {
      setSelectedDate(getLocalDateKeyInZone(booking.serviceStartUtc, zone) || todayLocal);
      setSelectedSlotUtc('');
      setReason('');
      setErrorMsg(null);
    }
  }, [booking, zone, todayLocal]);

  const availabilityQuery = useQuery({
    queryKey: [
      'reschedule-availability',
      tenantSlug,
      booking?.providerId,
      booking?.serviceId,
      selectedDate,
    ],
    enabled: Boolean(booking && tenantSlug && selectedDate),
    queryFn: () => {
      const baseMs = Date.parse(`${selectedDate}T00:00:00.000Z`);
      const fromUtc = new Date(baseMs - 14 * 3_600_000).toISOString();
      const toUtc = new Date(baseMs + 38 * 3_600_000).toISOString();
      const params = new URLSearchParams({
        providerId: booking!.providerId,
        serviceId: booking!.serviceId,
        fromUtc,
        toUtc,
      });
      return apiFetch<AvailabilityResponseDto>(
        `/api/v1/t/${tenantSlug}/availability?${params.toString()}`,
      );
    },
  });

  const daySlots = useMemo(() => {
    const raw = availabilityQuery.data?.slots ?? [];
    const targetZone = availabilityQuery.data?.providerTimezone || zone;
    return raw.filter((s) => getLocalDateKeyInZone(s.slotStartUtc, targetZone) === selectedDate);
  }, [availabilityQuery.data, zone, selectedDate]);

  const rescheduleMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/v1/tenants/${tenantId}/bookings/${booking!._id}/reschedule`, {
        method: 'POST',
        body: {
          serviceStartUtc: selectedSlotUtc,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        },
      }),
    onSuccess: () => {
      toast.success(`Booking ${booking?.bookingCode} rescheduled.`);
      for (const key of invalidateKeys) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
      onClose();
    },
    onError: (err) => {
      const msg = getErrorMessage(err);
      setErrorMsg(msg);
      toast.error(msg, 'Reschedule failed');
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!selectedSlotUtc) {
      setErrorMsg('Please select a new available time slot.');
      return;
    }
    setErrorMsg(null);
    rescheduleMutation.mutate();
  };

  return (
    <Drawer
      open={Boolean(booking)}
      onClose={onClose}
      title={booking ? `Reschedule ${booking.bookingCode}` : 'Reschedule Booking'}
      description={
        booking
          ? `${booking.serviceSnapshot.name} · Current: ${formatDateTimeInZone(
              booking.serviceStartUtc,
              zone,
            )}`
          : undefined
      }
      size="md"
    >
      {booking ? (
        <form onSubmit={handleSubmit} className="space-y-4">
          {errorMsg ? <Alert variant="error">{errorMsg}</Alert> : null}

          <Input
            label={`New Date (${zone})`}
            type="date"
            min={todayLocal || undefined}
            value={selectedDate}
            onChange={(e) => {
              setSelectedDate(e.target.value);
              setSelectedSlotUtc('');
            }}
            required
          />

          <div>
            <p className="mb-2 text-sm font-medium text-slate-800">
              Available Time Slots
            </p>
            {!tenantSlug ? (
              <Alert variant="warning">
                Storefront slug unavailable for slot lookup.
              </Alert>
            ) : availabilityQuery.isLoading ? (
              <div className="grid grid-cols-3 gap-2">
                {Array.from({ length: 6 }).map((_, i) => (
                  <Skeleton key={i} className="h-9 w-full rounded-lg" />
                ))}
              </div>
            ) : availabilityQuery.error ? (
              <Alert variant="error">{getErrorMessage(availabilityQuery.error)}</Alert>
            ) : daySlots.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-300 p-4 text-center text-xs text-slate-600">
                No bookable slots available on {selectedDate}. Try another date.
              </p>
            ) : (
              <div className="grid max-h-56 grid-cols-3 gap-2 overflow-y-auto pr-1">
                {daySlots.map((slot) => {
                  const active = selectedSlotUtc === slot.slotStartUtc;
                  return (
                    <button
                      key={slot.slotStartUtc}
                      type="button"
                      onClick={() => {
                        setSelectedSlotUtc(slot.slotStartUtc);
                        if (errorMsg) setErrorMsg(null);
                      }}
                      className={`rounded-lg border px-2.5 py-2 text-xs font-medium tabular-nums transition-colors ${
                        active
                          ? 'border-[#0F766E] bg-[#0F766E] text-white'
                          : 'border-slate-200 bg-white text-slate-800 hover:border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      {formatTimeInZone(slot.slotStartUtc, zone)}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <Textarea
            label="Reason (optional)"
            placeholder="Rescheduled per customer or provider request..."
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
          />

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              loading={rescheduleMutation.isPending}
              disabled={!selectedSlotUtc}
            >
              Confirm Reschedule
            </Button>
          </div>
        </form>
      ) : null}
    </Drawer>
  );
}
