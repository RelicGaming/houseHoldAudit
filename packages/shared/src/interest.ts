/**
 * An estimate of home loan interest: the balance after the offset, at the yearly rate, for a
 * number of days. Lenders charge daily on the actual balance, so statements remain the truth.
 */
export function estimateInterest(netCents: number, rateBps: number, days: number): number {
  if (netCents <= 0) return 0;
  const numerator = BigInt(netCents) * BigInt(rateBps) * BigInt(days);
  const denominator = 10_000n * 365n;
  return Number((numerator * 2n + denominator) / (denominator * 2n));
}

/** The number of days in the month that a `YYYY-MM-DD` date falls in. */
export function daysInMonth(date: string): number {
  const [year, month] = date.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
