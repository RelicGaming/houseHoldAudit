import { describe, expect, it } from 'vitest';
import { daysInMonth, estimateInterest } from '../src/interest.js';

describe('estimating interest', () => {
  it('charges the yearly rate for the days given, to the nearest cent', () => {
    // $500,000 at 6.00 % for 30 days: 500000 × 0.06 × 30 / 365 = 2465.75
    expect(estimateInterest(50_000_000, 600, 30)).toBe(246_575);
  });

  it('is nothing when the offset covers the loan', () => {
    expect(estimateInterest(-1_000, 600, 30)).toBe(0);
    expect(estimateInterest(0, 600, 30)).toBe(0);
  });

  it('stays exact for very large balances', () => {
    expect(estimateInterest(900_000_000_000, 10_000, 365)).toBe(900_000_000_000);
  });

  it('rounds a half cent up', () => {
    expect(estimateInterest(1_825, 1_000, 1)).toBe(1);
    expect(estimateInterest(1_824, 1_000, 1)).toBe(0);
  });

  it.each([
    ['2026-02-10', 28],
    ['2028-02-01', 29],
    ['2026-11-30', 30],
    ['2026-12-01', 31],
  ])('counts the days in the month of %s', (date, days) => {
    expect(daysInMonth(date)).toBe(days);
  });
});
