/** When recurring things fall due. Calendar dates throughout, so no timezone can shift a day. */

export const FREQUENCIES = [
  'one_off',
  'weekly',
  'fortnightly',
  'monthly',
  'quarterly',
  'half_yearly',
  'yearly',
] as const;
export type Frequency = (typeof FREQUENCIES)[number];

const STEP_DAYS: Partial<Record<Frequency, number>> = { weekly: 7, fortnightly: 14 };
const STEP_MONTHS: Partial<Record<Frequency, number>> = {
  monthly: 1,
  quarterly: 3,
  half_yearly: 6,
  yearly: 12,
};
/** Ten years of weekly bills: far more than anyone should have. */
const MOST = 520;

const parts = (date: string) => date.split('-').map(Number) as [number, number, number];
const iso = (utc: Date) => utc.toISOString().slice(0, 10);

export function addDays(date: string, days: number): string {
  const [y, m, d] = parts(date);
  return iso(new Date(Date.UTC(y, m - 1, d + days)));
}

/** The same day of the month, or that month's last day when it is shorter. */
function addMonths(date: string, months: number): string {
  const [y, m, d] = parts(date);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return iso(new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))));
}

/** The nth date, always counted from the first so short months do not make it drift. */
function occurrence(anchor: string, frequency: Frequency, n: number): string | null {
  if (n === 0) return anchor;
  const days = STEP_DAYS[frequency];
  if (days) return addDays(anchor, days * n);
  const months = STEP_MONTHS[frequency];
  return months ? addMonths(anchor, months * n) : null;
}

/**
 * Every due date from the first one to `aheadDays` from today, plus the next one to come
 * even if it is further off than that.
 */
export function dueDates(input: {
  anchor: string;
  frequency: Frequency;
  today: string;
  aheadDays: number;
}): string[] {
  const horizon = addDays(input.today, input.aheadDays);
  const dates: string[] = [];
  for (let n = 0; dates.length < MOST; n += 1) {
    const date = occurrence(input.anchor, input.frequency, n);
    if (date === null) break;
    if (date > horizon && (dates.at(-1) ?? '') >= input.today) break;
    dates.push(date);
    if (date > horizon) break;
  }
  return dates;
}
