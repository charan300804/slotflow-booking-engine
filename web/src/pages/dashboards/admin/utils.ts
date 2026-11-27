import type { BadgeVariant } from '../../../components/Ui';
import { ApiError } from '../../../lib/api';

const ZERO_DECIMAL_CURRENCIES = new Set([
  'BIF',
  'CLP',
  'DJF',
  'GNF',
  'JPY',
  'KMF',
  'KRW',
  'MGA',
  'PYG',
  'RWF',
  'UGX',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF',
]);

export function isZeroDecimalCurrency(currency: string): boolean {
  return ZERO_DECIMAL_CURRENCIES.has((currency || 'USD').toUpperCase());
}

export function minorToDecimalInput(minor: number, currency = 'USD'): string {
  if (isZeroDecimalCurrency(currency)) {
    return String(Math.round(minor));
  }
  return (minor / 100).toFixed(2);
}

export function decimalInputToMinor(value: string, currency = 'USD'): number | null {
  const cleaned = value.trim();
  if (!cleaned || !/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    return null;
  }
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return null;
  }
  const factor = isZeroDecimalCurrency(currency) ? 1 : 100;
  return Math.round(parsed * factor);
}

export function slugify(raw: string, maxLength = 60): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength);
}

export function statusBadgeVariant(status: string): BadgeVariant {
  switch (status) {
    case 'CONFIRMED':
    case 'CAPTURED':
    case 'ACTIVE':
    case 'RECONCILED_REFUNDED':
    case 'LATE_CAPTURE_REFUNDED':
      return 'success';
    case 'PENDING_PAYMENT':
    case 'PENDING':
    case 'AUTHORIZED':
    case 'INVITED':
    case 'REFUND_PENDING':
    case 'MANUAL_ACTION_REQUIRED':
    case 'MANUAL_REVIEW_REQUIRED':
    case 'LATE_PAYMENT_DETECTED':
    case 'AUTO_REFUND_INITIATED':
    case 'LATE_CAPTURE_REFUND_PENDING':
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

export function getErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.details && err.details.length > 0) {
      return `${err.message} (${err.details.map((d) => `${d.field}: ${d.issue}`).join(', ')})`;
    }
    return err.message;
  }
  return err instanceof Error ? err.message : 'Something went wrong';
}

export function newIdempotencyKey(prefix = 'req'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export const COMMON_TIMEZONES: string[] = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Toronto',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
];
