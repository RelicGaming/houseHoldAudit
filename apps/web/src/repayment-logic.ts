/** What the repayment estimate works out, kept apart from the markup. */
import {
  formatCents,
  parseMoneyInput,
  PERIODS_PER_YEAR,
  repaymentCents,
  spreadCents,
  type BodyCorpPeriod,
  type RepaymentPeriod,
} from '@hha/shared';
import { bpsToPercent, percentToBps } from './forms.js';

export const PERIOD_LABELS: Record<RepaymentPeriod, { choice: string; per: string }> = {
  weekly: { choice: 'Weekly', per: 'a week' },
  fortnightly: { choice: 'Fortnightly', per: 'a fortnight' },
  monthly: { choice: 'Monthly', per: 'a month' },
  quarterly: { choice: 'Quarterly', per: 'a quarter' },
  yearly: { choice: 'Yearly', per: 'a year' },
};

/** Assumed until the household has a loan of its own to go by. */
const ASSUMED_RATE_BPS = 600;
const HIGHEST_RATE_BPS = 3000;

export interface Figures {
  price: string;
  deposit: string;
  rate: string;
  years: string;
  period: string;
}

export function startingFigures(priceCents: number | null, rateBps: number | null): Figures {
  const dollars = (cents: number) => String(Math.round(cents / 100));
  return {
    price: priceCents === null ? '' : dollars(priceCents),
    deposit: priceCents === null ? '' : dollars(priceCents * 0.2),
    rate: bpsToPercent(rateBps ?? ASSUMED_RATE_BPS),
    years: '30',
    period: 'monthly',
  };
}

export function currentRateBps(
  loans: { rates: { effectiveDate: string; rateBps: number }[] }[],
  today: string,
): number | null {
  const inForce = (loans[0]?.rates ?? [])
    .filter((r) => r.effectiveDate <= today)
    .sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate));
  return inForce[0]?.rateBps ?? null;
}

export type Estimate =
  | { problem: string }
  | {
      cents: number;
      period: RepaymentPeriod;
      repayment: string;
      borrowing: string;
      interest: string;
    };

export function estimate(figures: Figures): Estimate {
  const price = parseMoneyInput(figures.price);
  if (price === null || price <= 0) return { problem: 'Enter the price.' };
  const deposit = figures.deposit.trim() ? parseMoneyInput(figures.deposit) : 0;
  if (deposit === null || deposit < 0) return { problem: 'Enter the deposit as an amount.' };
  const borrowed = price - deposit;
  if (borrowed <= 0) return { problem: 'The deposit covers the price: nothing to borrow.' };
  const rateBps = percentToBps(figures.rate);
  if (rateBps === null || rateBps > HIGHEST_RATE_BPS) {
    return { problem: 'Enter the interest rate, for example 6.25.' };
  }
  const years = Number(figures.years);
  if (!Number.isInteger(years) || years < 1 || years > 50) {
    return { problem: 'Enter the term in years, from 1 to 50.' };
  }
  if (!(figures.period in PERIODS_PER_YEAR)) return { problem: 'Choose how often to pay.' };
  const period = figures.period as RepaymentPeriod;

  const each = repaymentCents({ principalCents: borrowed, rateBps, years, period });
  const interest = Math.max(0, each * years * PERIODS_PER_YEAR[period] - borrowed);
  return {
    cents: each,
    period,
    repayment: `${formatCents(each)} ${PERIOD_LABELS[period].per}`,
    borrowing: `Borrowing ${formatCents(borrowed)}, ${Math.round((borrowed / price) * 100)} % of the price`,
    interest: `About ${formatCents(interest)} of interest over ${years} years`,
  };
}

export function listRepayment(
  priceCents: number | null,
  rateBps: number | null,
  period: RepaymentPeriod,
): string | null {
  const result = estimate({ ...startingFigures(priceCents, rateBps), period });
  return 'repayment' in result ? `About ${result.repayment}` : null;
}

/** The repayment and the body corporate fee together, for places that have one. */
export function bodyCorpTotal(
  repayment: number,
  fee: { bodyCorpCents: number | null; bodyCorpPeriod: BodyCorpPeriod },
  period: RepaymentPeriod,
): string | null {
  if (fee.bodyCorpCents === null) return null;
  const share = spreadCents(fee.bodyCorpCents, fee.bodyCorpPeriod, period);
  return `With body corp (${formatCents(share)}): ${formatCents(repayment + share)} ${PERIOD_LABELS[period].per}`;
}
