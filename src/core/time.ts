import { DateTime, IANAZone } from 'luxon';
import { ValidationError } from './errors';

export const SLOT_GRID_MINUTES = 15;
export const SLOT_GRID_MS = SLOT_GRID_MINUTES * 60 * 1000;

export type SlotSegmentType = 'BEFORE_BUFFER' | 'SERVICE' | 'AFTER_BUFFER';

export interface OccupiedSlotSegment {
  slotStartUtc: Date;
  segmentType: SlotSegmentType;
}

export interface DiscretizeOccupiedSlotsInput {
  serviceStartUtc: Date;
  durationMinutes: number;
  beforeBufferMinutes?: number;
  afterBufferMinutes?: number;
}

export interface DiscretizeOccupiedSlotsResult {
  effectiveStartUtc: Date;
  serviceEndUtc: Date;
  effectiveEndUtc: Date;
  segments: OccupiedSlotSegment[];
  occupiedSlotsUtc: Date[];
}

export function isAlignedTo15MinUtc(value: Date | number): boolean {
  const ms = value instanceof Date ? value.getTime() : value;
  return Number.isFinite(ms) && ms % SLOT_GRID_MS === 0;
}

export function assertAlignedTo15MinUtc(date: Date, fieldName = 'serviceStartUtc'): void {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new ValidationError(`${fieldName} must be a valid UTC date`, [
      { field: fieldName, issue: 'Invalid date' },
    ]);
  }
  if (!isAlignedTo15MinUtc(date)) {
    throw new ValidationError(`${fieldName} must be aligned to a 15-minute UTC boundary`, [
      {
        field: fieldName,
        issue: 'Timestamp must fall on :00, :15, :30, or :45 UTC with 00s/000ms',
      },
    ]);
  }
}

export function discretizeOccupiedSlots(
  input: DiscretizeOccupiedSlotsInput,
): DiscretizeOccupiedSlotsResult {
  const {
    serviceStartUtc,
    durationMinutes,
    beforeBufferMinutes = 0,
    afterBufferMinutes = 0,
  } = input;

  assertAlignedTo15MinUtc(serviceStartUtc, 'serviceStartUtc');

  if (!Number.isInteger(durationMinutes) || durationMinutes < 15 || durationMinutes % 15 !== 0) {
    throw new ValidationError('durationMinutes must be a positive multiple of 15', [
      { field: 'durationMinutes', issue: 'Must be an integer >= 15 and divisible by 15' },
    ]);
  }
  if (
    !Number.isInteger(beforeBufferMinutes) ||
    beforeBufferMinutes < 0 ||
    beforeBufferMinutes % 15 !== 0
  ) {
    throw new ValidationError('beforeBufferMinutes must be a non-negative multiple of 15', [
      { field: 'beforeBufferMinutes', issue: 'Must be an integer >= 0 and divisible by 15' },
    ]);
  }
  if (
    !Number.isInteger(afterBufferMinutes) ||
    afterBufferMinutes < 0 ||
    afterBufferMinutes % 15 !== 0
  ) {
    throw new ValidationError('afterBufferMinutes must be a non-negative multiple of 15', [
      { field: 'afterBufferMinutes', issue: 'Must be an integer >= 0 and divisible by 15' },
    ]);
  }

  const serviceStartMs = serviceStartUtc.getTime();
  const effectiveStartMs = serviceStartMs - beforeBufferMinutes * 60_000;
  const serviceEndMs = serviceStartMs + durationMinutes * 60_000;
  const effectiveEndMs = serviceEndMs + afterBufferMinutes * 60_000;

  const effectiveStartUtc = new Date(effectiveStartMs);
  const serviceEndUtc = new Date(serviceEndMs);
  const effectiveEndUtc = new Date(effectiveEndMs);

  const firstSlotMs = Math.floor(effectiveStartMs / SLOT_GRID_MS) * SLOT_GRID_MS;
  const endBoundaryMs = Math.ceil(effectiveEndMs / SLOT_GRID_MS) * SLOT_GRID_MS;

  const segments: OccupiedSlotSegment[] = [];
  for (let t = firstSlotMs; t < endBoundaryMs; t += SLOT_GRID_MS) {
    let segmentType: SlotSegmentType = 'SERVICE';
    if (t + SLOT_GRID_MS <= serviceStartMs) {
      segmentType = 'BEFORE_BUFFER';
    } else if (t >= serviceEndMs) {
      segmentType = 'AFTER_BUFFER';
    }
    segments.push({ slotStartUtc: new Date(t), segmentType });
  }

  return {
    effectiveStartUtc,
    serviceEndUtc,
    effectiveEndUtc,
    segments,
    occupiedSlotsUtc: segments.map((s) => s.slotStartUtc),
  };
}

const OFFSET_OR_ABBR_PATTERN = /^(?:[+-]\d{2}:?\d{2}|(?:UTC|GMT)[+-]\d+(?::\d{2})?)$/i;

export function isValidIanaZone(zone: string): boolean {
  if (typeof zone !== 'string' || zone.trim().length === 0 || zone !== zone.trim()) {
    return false;
  }
  if (OFFSET_OR_ABBR_PATTERN.test(zone)) {
    return false;
  }
  return IANAZone.isValidZone(zone);
}

export function assertValidIanaZone(zone: string, fieldName = 'timezone'): void {
  if (!isValidIanaZone(zone)) {
    throw new ValidationError(`Invalid IANA timezone: ${zone}`, [
      {
        field: fieldName,
        issue: 'Must be a valid IANA timezone identifier (e.g. America/New_York)',
      },
    ]);
  }
}

const TICK_TIME_PATTERN = /^([01]\d|2[0-4]):(00|15|30|45)$/;

export function parseTickTime(
  hhmm: string,
  allow2400 = true,
): { hour: number; minute: number; totalMinutes: number; is2400: boolean } {
  const match = TICK_TIME_PATTERN.exec(hhmm);
  if (!match) {
    throw new ValidationError(`Invalid 15-minute tick time: ${hhmm}`, [
      { field: 'time', issue: 'Must be HH:mm on a 15-minute boundary (:00, :15, :30, :45)' },
    ]);
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const is2400 = hour === 24 && minute === 0;
  if (hour === 24 && minute !== 0) {
    throw new ValidationError(`Invalid time beyond 24:00: ${hhmm}`);
  }
  if (is2400 && !allow2400) {
    throw new ValidationError('startTime cannot be 24:00');
  }
  return {
    hour,
    minute,
    totalMinutes: hour * 60 + minute,
    is2400,
  };
}

export function isValidTickTime(hhmm: string, allow2400 = true): boolean {
  try {
    parseTickTime(hhmm, allow2400);
    return true;
  } catch {
    return false;
  }
}

const LOCAL_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseLocalDateParts(dateLocal: string): { year: number; month: number; day: number } {
  const match = LOCAL_DATE_PATTERN.exec(dateLocal);
  if (!match) {
    throw new ValidationError(`Invalid local date format: ${dateLocal}`, [
      { field: 'dateLocal', issue: 'Must be YYYY-MM-DD' },
    ]);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = DateTime.fromObject({ year, month, day }, { zone: 'UTC' });
  if (!check.isValid || check.year !== year || check.month !== month || check.day !== day) {
    throw new ValidationError(`Invalid calendar date: ${dateLocal}`, [
      { field: 'dateLocal', issue: 'Calendar date does not exist' },
    ]);
  }
  return { year, month, day };
}

export interface ParsedLocalInstant {
  dt: DateTime;
  earliest: DateTime;
  latest: DateTime;
  wasSkipped: boolean;
  wasAmbiguous: boolean;
}

function findDstTransitionInstant(lowerMs: number, upperMs: number, zone: string): DateTime {
  const lowerOffset = DateTime.fromMillis(lowerMs, { zone }).offset;
  let lo = lowerMs;
  let hi = upperMs;
  while (hi - lo > 1000) {
    const mid = Math.floor((lo + hi) / 2);
    const midOffset = DateTime.fromMillis(mid, { zone }).offset;
    if (midOffset === lowerOffset) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  // Align to the exact minute boundary where the new offset takes effect
  const roundedHi = Math.ceil(hi / 60_000) * 60_000;
  const candidate = DateTime.fromMillis(roundedHi, { zone });
  return candidate.offset !== lowerOffset ? candidate : DateTime.fromMillis(hi, { zone });
}

export function parseLocalTimeInstant(
  dateLocal: string,
  timeStr: string,
  zone: string,
  ambiguityPreference: 'earliest' | 'latest' = 'earliest',
): ParsedLocalInstant {
  assertValidIanaZone(zone);
  const baseDate = parseLocalDateParts(dateLocal);
  const parsedTime = parseTickTime(timeStr, true);

  let targetDate = DateTime.fromObject(baseDate, { zone: 'UTC' });
  let targetHour = parsedTime.hour;
  let targetMinute = parsedTime.minute;
  if (parsedTime.is2400) {
    targetDate = targetDate.plus({ days: 1 });
    targetHour = 0;
    targetMinute = 0;
  }

  const probe = DateTime.fromObject(
    {
      year: targetDate.year,
      month: targetDate.month,
      day: targetDate.day,
      hour: targetHour,
      minute: targetMinute,
      second: 0,
      millisecond: 0,
    },
    { zone },
  );

  if (!probe.isValid) {
    throw new ValidationError(`Unable to resolve local time ${dateLocal} ${timeStr} in ${zone}`);
  }

  // Spring-forward: requested wall-clock does not exist, so Luxon shifts forward.
  const matchesWallClock = (cand: DateTime): boolean =>
    cand.isValid &&
    cand.year === targetDate.year &&
    cand.month === targetDate.month &&
    cand.day === targetDate.day &&
    cand.hour === targetHour &&
    cand.minute === targetMinute;

  if (!matchesWallClock(probe)) {
    const clamped = findDstTransitionInstant(
      probe.toMillis() - 4 * 3_600_000,
      probe.toMillis(),
      zone,
    );
    return {
      dt: clamped,
      earliest: clamped,
      latest: clamped,
      wasSkipped: true,
      wasAmbiguous: false,
    };
  }

  // Fall-back check: probe +/- 3h to detect repeated wall-clock times across DST fold.
  const earlierProbe = probe.minus({ hours: 3 });
  const laterProbe = probe.plus({ hours: 3 });
  const offsetDropMinutes = earlierProbe.offset - laterProbe.offset;

  if (offsetDropMinutes > 0) {
    const candidates = [
      probe.minus({ minutes: offsetDropMinutes }),
      probe,
      probe.plus({ minutes: offsetDropMinutes }),
    ]
      .filter(matchesWallClock)
      .sort((a, b) => a.toMillis() - b.toMillis());

    // Deduplicate identical millisecond values
    const uniqueCandidates: DateTime[] = [];
    for (const c of candidates) {
      if (!uniqueCandidates.some((u) => u.toMillis() === c.toMillis())) {
        uniqueCandidates.push(c);
      }
    }

    if (uniqueCandidates.length > 1) {
      const earliest = uniqueCandidates[0]!;
      const latest = uniqueCandidates[uniqueCandidates.length - 1]!;
      return {
        dt: ambiguityPreference === 'latest' ? latest : earliest,
        earliest,
        latest,
        wasSkipped: false,
        wasAmbiguous: true,
      };
    }
  }

  return {
    dt: probe,
    earliest: probe,
    latest: probe,
    wasSkipped: false,
    wasAmbiguous: false,
  };
}

export interface UtcInterval {
  startUtc: Date;
  endUtc: Date;
}

/**
 * Resolves a local wall-clock window `[startTime, endTime)` on `dateLocal` in `zone`
 * onto a deterministic UTC interval, applying ADR-006 spring-forward clamping and
 * fall-back disambiguation rules. Returns `null` if the window collapses inside a skipped gap.
 */
export function resolveLocalWindowToUtc(
  dateLocal: string,
  startTime: string,
  endTime: string,
  zone: string,
  mode: 'working' | 'block' = 'working',
): UtcInterval | null {
  const startTicks = parseTickTime(startTime, false);
  const endTicks = parseTickTime(endTime, true);
  if (endTicks.totalMinutes <= startTicks.totalMinutes) {
    throw new ValidationError('Window endTime must be strictly after startTime', [
      { field: 'endTime', issue: `endTime (${endTime}) must be > startTime (${startTime})` },
    ]);
  }

  const startInfo = parseLocalTimeInstant(dateLocal, startTime, zone, 'earliest');
  const endInfo = parseLocalTimeInstant(
    dateLocal,
    endTime,
    zone,
    mode === 'working' ? 'latest' : 'earliest',
  );

  // Entire window collapsed inside the same spring-forward DST gap
  if (startInfo.wasSkipped && endInfo.wasSkipped) {
    return null;
  }

  const startUtc = startInfo.dt.toJSDate();
  let endUtc = endInfo.dt.toJSDate();

  // For breaks/blocks starting inside a repeated fall-back hour (e.g. 01:00 - 02:00),
  // block only the first occurrence by capping at wall-clock elapsed duration when end hits the fold exit.
  if (mode === 'block' && startInfo.wasAmbiguous && !endInfo.wasAmbiguous) {
    const foldSpanMinutes = startInfo.earliest.offset - startInfo.latest.offset;
    const wallSpanMinutes = endTicks.totalMinutes - startTicks.totalMinutes;
    if (foldSpanMinutes > 0 && wallSpanMinutes <= foldSpanMinutes) {
      const firstOccurrenceEndMs = startUtc.getTime() + wallSpanMinutes * 60_000;
      if (firstOccurrenceEndMs < endUtc.getTime()) {
        endUtc = new Date(firstOccurrenceEndMs);
      }
    }
  }

  if (endUtc.getTime() <= startUtc.getTime()) {
    return null;
  }

  return { startUtc, endUtc };
}

export function formatLocalDisplay(
  dateUtc: Date,
  zone: string,
): { localStartDisplay: string; localOffset: string; dateLocal: string } {
  assertValidIanaZone(zone);
  const dt = DateTime.fromJSDate(dateUtc, { zone });
  if (!dt.isValid) {
    throw new ValidationError('Invalid UTC date for local formatting');
  }
  const localStartDisplay = dt.toISO({ suppressMilliseconds: true }) ?? '';
  const dateLocal = dt.toISODate() ?? '';
  const offsetSign = dt.offset >= 0 ? '+' : '-';
  const absOffset = Math.abs(dt.offset);
  const offsetHours = String(Math.floor(absOffset / 60)).padStart(2, '0');
  const offsetMinutes = String(absOffset % 60).padStart(2, '0');
  const localOffset = `${offsetSign}${offsetHours}:${offsetMinutes}`;

  return { localStartDisplay, localOffset, dateLocal };
}

export function getLocalDateRange(fromUtc: Date, toUtc: Date, zone: string, padDays = 1): string[] {
  assertValidIanaZone(zone);
  if (toUtc.getTime() < fromUtc.getTime()) {
    throw new ValidationError('toUtc must be >= fromUtc');
  }

  const startLocal = DateTime.fromJSDate(fromUtc, { zone }).startOf('day').minus({ days: padDays });
  const endLocal = DateTime.fromJSDate(toUtc, { zone }).startOf('day').plus({ days: padDays });

  const dates: string[] = [];
  for (let cursor = startLocal; cursor <= endLocal; cursor = cursor.plus({ days: 1 })) {
    const iso = cursor.toISODate();
    if (iso) {
      dates.push(iso);
    }
  }
  return dates;
}

export function getIsoDayOfWeek(dateLocal: string, zone: string): number {
  assertValidIanaZone(zone);
  const { year, month, day } = parseLocalDateParts(dateLocal);
  const dt = DateTime.fromObject({ year, month, day, hour: 12 }, { zone });
  return dt.weekday;
}

export function formatUtcBookingDateStamp(dateUtc: Date): string {
  const dt = DateTime.fromJSDate(dateUtc, { zone: 'UTC' });
  return dt.toFormat('yyyyLLdd');
}
