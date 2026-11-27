import { getLocalDateKeyInZone } from '../../lib/format';
import type { AvailableSlotDto, PaymentGatewayName } from './types';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function resolveBrandColor(raw?: string): string {
  if (raw && HEX_COLOR_RE.test(raw.trim())) {
    return raw.trim();
  }
  return '#0F766E';
}

export function getMonogram(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) {
    return 'SF';
  }
  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase();
  }
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

export function formatMinutesLabel(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) {
    return '0 min';
  }
  if (minutes % 1440 === 0) {
    const days = minutes / 1440;
    return days === 1 ? '24 hours' : `${days} days`;
  }
  if (minutes >= 60 && minutes % 60 === 0) {
    const hours = minutes / 60;
    return hours === 1 ? '1 hour' : `${hours} hours`;
  }
  return `${minutes} min`;
}

export function formatGatewayLabel(gateway: PaymentGatewayName): string {
  return gateway === 'STRIPE' ? 'Cards (Stripe)' : 'UPI & Cards (Razorpay)';
}

export function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `idem-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export interface DateStripItem {
  dateKey: string;
  weekday: string;
  dayNumber: string;
  month: string;
  isToday: boolean;
}

export function buildUpcomingDateStrip(timeZone: string, days = 7): DateStripItem[] {
  const todayKey = getLocalDateKeyInZone(new Date(), timeZone);
  const [y, m, d] = todayKey.split('-').map(Number);
  const baseUtc = Date.UTC(y || 2026, (m || 1) - 1, d || 1, 12, 0, 0);

  const weekdayFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
  });
  const monthFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    month: 'short',
  });
  const dayFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    day: 'numeric',
  });

  const items: DateStripItem[] = [];
  for (let i = 0; i < days; i += 1) {
    const current = new Date(baseUtc + i * 24 * 60 * 60 * 1000);
    const dateKey = current.toISOString().slice(0, 10);
    items.push({
      dateKey,
      weekday: weekdayFmt.format(current),
      month: monthFmt.format(current),
      dayNumber: dayFmt.format(current),
      isToday: i === 0,
    });
  }
  return items;
}

export function getHourInZone(isoUtc: string, timeZone: string): number {
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) {
    return 0;
  }
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone?.trim() || 'UTC',
      hour: 'numeric',
      hour12: false,
    }).formatToParts(date);
    const hourStr = parts.find((p) => p.type === 'hour')?.value ?? '0';
    const parsed = Number(hourStr);
    return parsed === 24 ? 0 : parsed;
  } catch {
    return date.getUTCHours();
  }
}

export interface GroupedSlots {
  morning: AvailableSlotDto[];
  afternoon: AvailableSlotDto[];
  evening: AvailableSlotDto[];
}

export function groupSlotsByDayPeriod(
  slots: AvailableSlotDto[],
  timeZone: string,
): GroupedSlots {
  const grouped: GroupedSlots = {
    morning: [],
    afternoon: [],
    evening: [],
  };
  for (const slot of slots) {
    const hour = getHourInZone(slot.slotStartUtc, timeZone);
    if (hour < 12) {
      grouped.morning.push(slot);
    } else if (hour < 17) {
      grouped.afternoon.push(slot);
    } else {
      grouped.evening.push(slot);
    }
  }
  return grouped;
}

export function formatCountdown(
  expiresAtIso: string,
  nowMs: number,
): { label: string; remainingSec: number } {
  const remainingSec = Math.max(0, Math.floor((Date.parse(expiresAtIso) - nowMs) / 1000));
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return {
    label: `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`,
    remainingSec,
  };
}
