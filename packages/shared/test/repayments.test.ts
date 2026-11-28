import { describe, expect, it } from 'vitest';
import { repaymentCents } from '../src/repayments.js';

// $680,000 at 6 % over 30 years; the expected figures were worked out separately.
const loan = { principalCents: 68_000_000, rateBps: 600, years: 30 };

describe('estimated home loan repayments', () => {
  it.each([
    ['weekly', 94_019],
    ['fortnightly', 188_076],
    ['monthly', 407_694],
    ['quarterly', 1_225_259],
    ['yearly', 4_940_126],
  ] as const)('works out the %s repayment', (period, cents) => {
    expect(repaymentCents({ ...loan, period })).toBe(cents);
  });

  it('matches the usual published figure of $599.55 a month on $100,000', () => {
    expect(repaymentCents({ ...loan, principalCents: 10_000_000, period: 'monthly' })).toBe(59_955);
  });

  it('just shares the loan out when there is no interest', () => {
    expect(
      repaymentCents({ principalCents: 36_000_000, rateBps: 0, years: 30, period: 'monthly' }),
    ).toBe(100_000);
  });

  it('is nothing when nothing is borrowed', () => {
    expect(repaymentCents({ ...loan, principalCents: 0, period: 'monthly' })).toBe(0);
  });
});
