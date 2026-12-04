/**
 * An estimate of what a principal-and-interest home loan costs each period, assuming the rate
 * never changes. Lenders round and charge interest their own way, so theirs will differ a little.
 */

export const PERIODS_PER_YEAR = {
  weekly: 52,
  fortnightly: 26,
  monthly: 12,
  quarterly: 4,
  yearly: 1,
} as const;
export type RepaymentPeriod = keyof typeof PERIODS_PER_YEAR;

export function repaymentCents(input: {
  principalCents: number;
  rateBps: number;
  years: number;
  period: RepaymentPeriod;
}): number {
  const { principalCents, rateBps, years, period } = input;
  const perYear = PERIODS_PER_YEAR[period];
  const payments = years * perYear;
  const rate = rateBps / 10_000 / perYear;
  if (rate === 0) return Math.round(principalCents / payments);
  return Math.round((principalCents * rate) / (1 - (1 + rate) ** -payments));
}

/** Body corporate fees are charged at the same periods, and often half-yearly. */
export const BODY_CORP_PERIODS = {
  weekly: 52,
  fortnightly: 26,
  monthly: 12,
  quarterly: 4,
  half_yearly: 2,
  yearly: 1,
} as const;
export type BodyCorpPeriod = keyof typeof BODY_CORP_PERIODS;

/** What an amount charged one way comes to at another, over a year. */
export function spreadCents(cents: number, from: BodyCorpPeriod, to: BodyCorpPeriod): number {
  return Math.round((cents * BODY_CORP_PERIODS[from]) / BODY_CORP_PERIODS[to]);
}
