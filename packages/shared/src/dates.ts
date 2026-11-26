import { DEFAULT_TIMEZONE } from './locale.js';

/**
 * Calendar dates are ISO `YYYY-MM-DD` strings meaning a day in the household's timezone.
 * They are never Date objects, so they can't drift across midnight UTC (ADR-006).
 */

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const AU_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

function isRealDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false;
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d <= daysInMonth;
}

export function isIsoDate(value: string): boolean {
  const m = ISO_DATE.exec(value);
  return !!m && isRealDate(Number(m[1]), Number(m[2]), Number(m[3]));
}

/** "2026-11-27" → "27/11/2026" */
export function formatDateAU(isoDate: string): string {
  const m = ISO_DATE.exec(isoDate);
  if (!m || !isIsoDate(isoDate)) throw new RangeError(`Not an ISO date: ${isoDate}`);
  return `${m[3]}/${m[2]}/${m[1]}`;
}

/** "27/11/2026" or "7/1/2026" → "2026-11-27" / "2026-01-07"; null when invalid. */
export function parseDateAU(input: string): string | null {
  const m = AU_DATE.exec(input.trim());
  if (!m) return null;
  const d = Number(m[1]);
  const mo = Number(m[2]);
  const y = Number(m[3]);
  if (!isRealDate(y, mo, d)) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function partsInZone(instant: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-AU', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
    second: get('second'),
  };
}

/** Today's calendar date in the household timezone, as `YYYY-MM-DD`. */
export function todayIn(timeZone = DEFAULT_TIMEZONE, now: Date = new Date()): string {
  const p = partsInZone(now, timeZone);
  return `${p.year}-${p.month}-${p.day}`;
}

/** An instant shown as "27/11/2026 11:23" in the household timezone. */
export function formatDateTimeAU(
  instant: Date | string,
  timeZone = DEFAULT_TIMEZONE,
  withSeconds = false,
): string {
  const p = partsInZone(typeof instant === 'string' ? new Date(instant) : instant, timeZone);
  const time = withSeconds ? `${p.hour}:${p.minute}:${p.second}` : `${p.hour}:${p.minute}`;
  return `${p.day}/${p.month}/${p.year} ${time}`;
}

/** UTC timestamp string used everywhere in the API and the audit log: always ms + "Z". */
export function toUtcMillis(instant: Date): string {
  return instant.toISOString();
}
