import type { Types } from 'mongoose';
import { type UtcInterval, getIsoDayOfWeek, resolveLocalWindowToUtc } from '../../core/time';
import type { AvailabilityExceptionAttrs } from './availability-exception.model';
import type { AvailabilityRuleAttrs } from './availability-rule.model';

export function mergeUtcIntervals(intervals: UtcInterval[]): UtcInterval[] {
  if (intervals.length === 0) return [];
  const sorted = [...intervals]
    .filter((iv) => iv.endUtc.getTime() > iv.startUtc.getTime())
    .sort((a, b) => a.startUtc.getTime() - b.startUtc.getTime());

  if (sorted.length === 0) return [];

  const merged: UtcInterval[] = [{ startUtc: sorted[0]!.startUtc, endUtc: sorted[0]!.endUtc }];
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = merged[merged.length - 1]!;
    const curr = sorted[i]!;
    if (curr.startUtc.getTime() <= prev.endUtc.getTime()) {
      if (curr.endUtc.getTime() > prev.endUtc.getTime()) {
        prev.endUtc = curr.endUtc;
      }
    } else {
      merged.push({ startUtc: curr.startUtc, endUtc: curr.endUtc });
    }
  }
  return merged;
}

export function subtractUtcIntervals(
  baseIntervals: UtcInterval[],
  blockIntervals: UtcInterval[],
): UtcInterval[] {
  const mergedBase = mergeUtcIntervals(baseIntervals);
  const mergedBlocks = mergeUtcIntervals(blockIntervals);
  if (mergedBase.length === 0 || mergedBlocks.length === 0) {
    return mergedBase;
  }

  let current = mergedBase;
  for (const block of mergedBlocks) {
    const bStart = block.startUtc.getTime();
    const bEnd = block.endUtc.getTime();
    const next: UtcInterval[] = [];

    for (const iv of current) {
      const iStart = iv.startUtc.getTime();
      const iEnd = iv.endUtc.getTime();

      if (bEnd <= iStart || bStart >= iEnd) {
        next.push(iv);
        continue;
      }
      if (bStart > iStart) {
        next.push({ startUtc: iv.startUtc, endUtc: block.startUtc });
      }
      if (bEnd < iEnd) {
        next.push({ startUtc: block.endUtc, endUtc: iv.endUtc });
      }
    }
    current = next;
    if (current.length === 0) break;
  }

  return current;
}

function isRuleEffectiveOnDate(rule: AvailabilityRuleAttrs, dateLocal: string): boolean {
  if (!rule.isActive) return false;
  if (rule.effectiveFrom && rule.effectiveFrom > dateLocal) return false;
  if (rule.effectiveTo && rule.effectiveTo < dateLocal) return false;
  return true;
}

export function selectWinningRulesForDate(
  rules: readonly AvailabilityRuleAttrs[],
  dateLocal: string,
  dayOfWeek: number,
  serviceId: Types.ObjectId,
): AvailabilityRuleAttrs[] {
  const matching = rules.filter(
    (r) => r.dayOfWeek === dayOfWeek && isRuleEffectiveOnDate(r, dateLocal),
  );
  if (matching.length === 0) return [];

  const isServiceMatch = (r: AvailabilityRuleAttrs) =>
    r.serviceId != null && r.serviceId.equals(serviceId);
  const isGeneric = (r: AvailabilityRuleAttrs) => r.serviceId == null;
  const isSeasonal = (r: AvailabilityRuleAttrs) => r.effectiveFrom != null || r.effectiveTo != null;

  const tiers: AvailabilityRuleAttrs[][] = [
    matching.filter((r) => isServiceMatch(r) && isSeasonal(r)),
    matching.filter((r) => isServiceMatch(r) && !isSeasonal(r)),
    matching.filter((r) => isGeneric(r) && isSeasonal(r)),
    matching.filter((r) => isGeneric(r) && !isSeasonal(r)),
  ];

  for (const tier of tiers) {
    if (tier.length > 0) {
      return tier;
    }
  }
  return [];
}

export function computeWorkingIntervalsForDate(
  dateLocal: string,
  providerTz: string,
  rules: readonly AvailabilityRuleAttrs[],
  exceptions: readonly AvailabilityExceptionAttrs[],
  serviceId: Types.ObjectId,
): UtcInterval[] {
  const dayExceptions = exceptions.filter((ex) => ex.dateLocal === dateLocal);

  if (dayExceptions.some((ex) => ex.type === 'HOLIDAY_CLOSED')) {
    return [];
  }

  let baseIntervals: UtcInterval[] = [];

  const customHoursExceptions = dayExceptions.filter((ex) => ex.type === 'CUSTOM_HOURS');
  if (customHoursExceptions.length > 0) {
    const resolved: UtcInterval[] = [];
    for (const ex of customHoursExceptions) {
      for (const win of ex.windows) {
        const utc = resolveLocalWindowToUtc(
          dateLocal,
          win.startTime,
          win.endTime,
          providerTz,
          'working',
        );
        if (utc) resolved.push(utc);
      }
    }
    baseIntervals = mergeUtcIntervals(resolved);
  } else {
    const dayOfWeek = getIsoDayOfWeek(dateLocal, providerTz);
    const winningRules = selectWinningRulesForDate(rules, dateLocal, dayOfWeek, serviceId);
    const ruleIntervals: UtcInterval[] = [];

    for (const rule of winningRules) {
      if (!rule.isWorkingDay) continue;
      const workWins: UtcInterval[] = [];
      for (const win of rule.workingWindows) {
        const utc = resolveLocalWindowToUtc(
          dateLocal,
          win.startTime,
          win.endTime,
          providerTz,
          'working',
        );
        if (utc) workWins.push(utc);
      }
      const breakWins: UtcInterval[] = [];
      for (const brk of rule.breaks) {
        const utc = resolveLocalWindowToUtc(
          dateLocal,
          brk.startTime,
          brk.endTime,
          providerTz,
          'block',
        );
        if (utc) breakWins.push(utc);
      }
      ruleIntervals.push(...subtractUtcIntervals(workWins, breakWins));
    }

    baseIntervals = mergeUtcIntervals(ruleIntervals);
  }

  if (baseIntervals.length === 0) {
    return [];
  }

  const blockedWindows: UtcInterval[] = [];
  for (const ex of dayExceptions) {
    if (ex.type !== 'BLOCKED_WINDOW') continue;
    for (const win of ex.windows) {
      const utc = resolveLocalWindowToUtc(
        dateLocal,
        win.startTime,
        win.endTime,
        providerTz,
        'block',
      );
      if (utc) blockedWindows.push(utc);
    }
  }

  return subtractUtcIntervals(baseIntervals, blockedWindows);
}

export function isWindowCoveredByIntervals(
  effectiveStartUtc: Date,
  effectiveEndUtc: Date,
  workingIntervals: readonly UtcInterval[],
): boolean {
  const startMs = effectiveStartUtc.getTime();
  const endMs = effectiveEndUtc.getTime();
  return workingIntervals.some(
    (iv) => iv.startUtc.getTime() <= startMs && endMs <= iv.endUtc.getTime(),
  );
}
