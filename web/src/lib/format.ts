function resolveDate(isoUtc: string | Date): Date | null {
  const date = isoUtc instanceof Date ? isoUtc : new Date(isoUtc);
  return Number.isNaN(date.getTime()) ? null : date;
}

function safeFormat(
  isoUtc: string | Date,
  timeZone: string | undefined,
  options: Intl.DateTimeFormatOptions,
): string {
  const date = resolveDate(isoUtc);
  if (!date) {
    return typeof isoUtc === 'string' ? isoUtc : '';
  }

  const zone = timeZone?.trim() || 'UTC';
  try {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: zone }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(date);
  }
}

/**
 * Formats an ISO UTC timestamp as a localized clock time in the given IANA timezone (e.g. "9:00 AM").
 */
export function formatTimeInZone(isoUtc: string | Date, timeZone: string): string {
  return safeFormat(isoUtc, timeZone, {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

/**
 * Formats an ISO UTC timestamp as a short weekday + date in the given IANA timezone (e.g. "Fri, Nov 27").
 */
export function formatDateInZone(isoUtc: string | Date, timeZone: string): string {
  return safeFormat(isoUtc, timeZone, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

/**
 * Formats an ISO UTC timestamp as date and time in the given IANA timezone (e.g. "Fri, Nov 27, 9:00 AM").
 */
export function formatDateTimeInZone(isoUtc: string | Date, timeZone: string): string {
  return safeFormat(isoUtc, timeZone, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

/**
 * Returns the calendar date key (`YYYY-MM-DD`) of an ISO UTC timestamp in the given IANA timezone.
 */
export function getLocalDateKeyInZone(isoUtc: string | Date, timeZone: string): string {
  const date = resolveDate(isoUtc);
  if (!date) {
    return '';
  }

  const zone = timeZone?.trim() || 'UTC';
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
  } catch {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
  }

  const year = parts.find((p) => p.type === 'year')?.value ?? '0000';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

export type CsvCellValue = string | number | boolean | null | undefined;

const FORMULA_PREFIX_RE = /^[\s\uFEFF\xA0]*[=+\-@\t\r]/;

function sanitizeCsvCell(value: CsvCellValue): string {
  if (value === null || value === undefined) {
    return '';
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }

  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }

  const str = String(value);
  // Neutralize spreadsheet formula injection (=, +, -, @, tab, CR) even after leading whitespace.
  const neutralized = FORMULA_PREFIX_RE.test(str) ? `'${str}` : str;

  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

/**
 * Generates and downloads a UTF-8 CSV file with formula-injection neutralization.
 */
export function downloadCsv(
  filename: string,
  headers: string[],
  rows: CsvCellValue[][],
): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    return;
  }

  const safeName = filename.toLowerCase().endsWith('.csv') ? filename : `${filename}.csv`;
  const lines = [
    headers.map((h) => sanitizeCsvCell(h)).join(','),
    ...rows.map((row) => row.map((cell) => sanitizeCsvCell(cell)).join(',')),
  ];
  const csvContent = `\uFEFF${lines.join('\r\n')}`;

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = safeName;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(objectUrl);
}
