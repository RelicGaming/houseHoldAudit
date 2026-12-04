import { describe, expect, it } from 'vitest';
import { BODY_CORP_PERIODS, spreadCents } from '../src/index.js';

describe('a body corporate fee', () => {
  it('can be charged half-yearly as well as at the repayment periods', () => {
    expect(Object.keys(BODY_CORP_PERIODS)).toEqual([
      'weekly',
      'fortnightly',
      'monthly',
      'quarterly',
      'half_yearly',
      'yearly',
    ]);
  });

  it.each([
    [120_000, 'quarterly', 'monthly', 40_000],
    [120_000, 'quarterly', 'weekly', 9_231],
    [240_000, 'half_yearly', 'yearly', 480_000],
    [5_000, 'weekly', 'weekly', 5_000],
  ] as const)('spreads %i %s into %s amounts', (cents, from, to, expected) => {
    expect(spreadCents(cents, from, to)).toBe(expected);
  });
});
