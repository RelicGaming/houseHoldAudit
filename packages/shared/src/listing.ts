/** Houses the household is thinking of buying. */

export const LISTING_STATUSES = ['considering', 'shortlisted', 'ruled_out', 'bought'] as const;
export type ListingStatus = (typeof LISTING_STATUSES)[number];

/** Anything under this is not the price of a house (a time, a date, a deposit per week). */
const SMALLEST_PRICE = 10_000;
const AMOUNT = /\$\s*(\d[\d,]*(?:\.\d+)?)\s*(million|m\b|k\b)?/gi;
const SCALE: Record<string, number> = { k: 1_000, m: 1_000_000, million: 1_000_000 };

/**
 * The price a listing states, in cents, or null when it states none ("Auction"). Of a range,
 * the top, so that repayments are not understated.
 */
export function priceFromText(text: string): number | null {
  let highest: number | null = null;
  for (const [, digits, unit] of text.matchAll(AMOUNT)) {
    const dollars = Number(digits!.replace(/,/g, '')) * (SCALE[unit?.toLowerCase() ?? ''] ?? 1);
    if (dollars >= SMALLEST_PRICE && dollars > (highest ?? 0)) highest = dollars;
  }
  return highest === null ? null : Math.round(highest * 100);
}
