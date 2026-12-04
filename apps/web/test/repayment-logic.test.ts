import { describe, expect, it } from 'vitest';
import {
  bodyCorpTotal,
  currentRateBps,
  estimate,
  listRepayment,
  startingFigures,
} from '../src/repayment-logic.js';

const typed = { price: '850000', deposit: '170000', rate: '6', years: '30', period: 'monthly' };

describe('the figures the estimate starts with', () => {
  it('takes the listing’s price, a fifth as deposit, thirty years, monthly', () => {
    expect(startingFigures(85_000_000, 589)).toEqual({
      price: '850000',
      deposit: '170000',
      rate: '5.89',
      years: '30',
      period: 'monthly',
    });
  });

  it('assumes 6 % without a loan of your own, and leaves an unknown price empty', () => {
    expect(startingFigures(null, null)).toMatchObject({ price: '', deposit: '', rate: '6' });
  });

  it('uses the rate your own loan has today', () => {
    const rates = [
      { effectiveDate: '2027-01-01', rateBps: 700 },
      { effectiveDate: '2026-06-01', rateBps: 589 },
      { effectiveDate: '2025-01-01', rateBps: 620 },
    ];
    expect(currentRateBps([{ rates }], '2026-11-28')).toBe(589);
    expect(currentRateBps([], '2026-11-28')).toBeNull();
  });
});

describe('the estimate', () => {
  it('borrows the price less the deposit', () => {
    expect(estimate(typed)).toEqual({
      cents: 407_694,
      period: 'monthly',
      repayment: '$4,076.94 a month',
      borrowing: 'Borrowing $680,000.00, 80 % of the price',
      interest: 'About $787,698.40 of interest over 30 years',
    });
  });

  it.each([
    ['weekly', '$940.19 a week'],
    ['fortnightly', '$1,880.76 a fortnight'],
    ['quarterly', '$12,252.59 a quarter'],
    ['yearly', '$49,401.26 a year'],
  ])('can be paid %s', (period, repayment) => {
    expect(estimate({ ...typed, period })).toMatchObject({ repayment });
  });

  it.each([
    [{ price: '' }, 'Enter the price.'],
    [{ deposit: 'lots' }, 'Enter the deposit as an amount.'],
    [{ deposit: '900000' }, 'The deposit covers the price: nothing to borrow.'],
    [{ rate: '' }, 'Enter the interest rate, for example 6.25.'],
    [{ rate: '40' }, 'Enter the interest rate, for example 6.25.'],
    [{ years: '0' }, 'Enter the term in years, from 1 to 50.'],
    [{ period: 'daily' }, 'Choose how often to pay.'],
  ])('says what is missing: %o', (wrong, problem) => {
    expect(estimate({ ...typed, ...wrong })).toEqual({ problem });
  });
});

describe('the repayment shown in the list', () => {
  it('assumes a fifth down over thirty years, paid as chosen', () => {
    expect(listRepayment(85_000_000, null, 'monthly')).toBe('About $4,076.94 a month');
    expect(listRepayment(85_000_000, null, 'weekly')).toBe('About $940.19 a week');
  });

  it('says nothing for a listing without a price figure', () => {
    expect(listRepayment(null, null, 'monthly')).toBeNull();
  });
});

describe('repayments with a body corporate fee', () => {
  const fee = { bodyCorpCents: 110_000, bodyCorpPeriod: 'quarterly' as const };

  it('adds the fee, spread over the same period, to the repayment', () => {
    expect(bodyCorpTotal(200_000, fee, 'monthly')).toBe(
      'With body corp ($366.67): $2,366.67 a month',
    );
  });

  it('says nothing without a fee', () => {
    expect(bodyCorpTotal(200_000, { ...fee, bodyCorpCents: null }, 'monthly')).toBeNull();
  });

  it('gives the estimate its repayment in cents to add to', () => {
    const result = estimate(startingFigures(68_000_000, 600));
    expect(result).toMatchObject({ cents: 326_155, period: 'monthly' });
  });
});
