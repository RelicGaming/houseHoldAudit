import { DEFAULT_CURRENCY, DEFAULT_LOCALE } from './locale.js';

/**
 * Money is always an integer number of cents (ADR-006). These helpers are the only place
 * that turns cents into text or text into cents.
 */

export function assertCents(value: number, label = 'amount'): number {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} must be a whole number of cents, got ${value}`);
  }
  return value;
}

const formatters = new Map<string, Intl.NumberFormat>();

export function formatCents(
  cents: number,
  locale = DEFAULT_LOCALE,
  currency = DEFAULT_CURRENCY,
): string {
  assertCents(cents);
  const key = `${locale}|${currency}`;
  let fmt = formatters.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, { style: 'currency', currency });
    formatters.set(key, fmt);
  }
  // Format from the integer parts so large values never pass through float maths.
  return fmt.format(cents / 100);
}

/**
 * Parse what a person types into a money field: "$1,234.5", "1234", "-12.30", "(12.30)".
 * Returns cents, or null when the text isn't a valid amount (more than 2 decimals, letters, ...).
 */
export function parseMoneyInput(input: string): number | null {
  let text = input.trim().replace(/\s+/g, '');
  if (text === '') return null;

  let negative = false;
  if (text.startsWith('(') && text.endsWith(')')) {
    negative = true;
    text = text.slice(1, -1);
  }
  if (text.startsWith('-')) {
    negative = !negative;
    text = text.slice(1);
  }
  text = text.replace(/^(AUD|A?\$)/i, '');
  if (text.startsWith('-')) {
    negative = !negative;
    text = text.slice(1);
  }

  // Commas only as thousands separators.
  if (text.includes(',')) {
    if (!/^\d{1,3}(,\d{3})*(\.\d*)?$/.test(text)) return null;
    text = text.replace(/,/g, '');
  }
  const match = /^(\d*)(?:\.(\d{0,2}))?$/.exec(text);
  if (!match) return null;
  const [, whole = '', frac = ''] = match;
  if (whole === '' && frac === '') return null;

  const cents = Number(whole || '0') * 100 + Number(frac.padEnd(2, '0') || '0');
  if (!Number.isSafeInteger(cents)) return null;
  return negative && cents !== 0 ? -cents : cents;
}
