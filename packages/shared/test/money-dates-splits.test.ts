import { describe, expect, it } from 'vitest';
import {
  formatCents,
  formatDateAU,
  formatDateTimeAU,
  parseDateAU,
  parseMoneyInput,
  resplit,
  splitByBps,
  splitEqually,
  todayIn,
} from '../src/index.js';

describe('money', () => {
  it.each([
    ['$1,234.5', 123450],
    ['1234', 123400],
    ['-12.30', -1230],
    ['(12.30)', -1230],
    ['$-0.05', -5],
    ['.5', 50],
    ['AUD 20', 2000],
    ['0', 0],
  ])('parses %s', (input, cents) => {
    expect(parseMoneyInput(input)).toBe(cents);
  });

  it.each(['', '12.345', 'abc', '1,23', '$', '1.2.3'])('rejects %j', (input) => {
    expect(parseMoneyInput(input)).toBeNull();
  });

  it('formats AUD for en-AU', () => {
    expect(formatCents(123450)).toBe('$1,234.50');
    expect(formatCents(-5)).toBe('-$0.05');
    expect(() => formatCents(1.5)).toThrow();
  });
});

describe('dates', () => {
  it('formats and parses DD/MM/YYYY', () => {
    expect(formatDateAU('2026-11-27')).toBe('27/11/2026');
    expect(parseDateAU('27/11/2026')).toBe('2026-11-27');
    expect(parseDateAU('7/1/2026')).toBe('2026-01-07');
    expect(parseDateAU('31/02/2026')).toBeNull();
    expect(parseDateAU('2026-11-27')).toBeNull();
    expect(() => formatDateAU('2026-02-30')).toThrow();
  });

  it('works out "today" in Brisbane, not UTC', () => {
    // 15:30 UTC on 26/11 is 01:30 on 27/11 in Brisbane (UTC+10, no daylight saving).
    const instant = new Date('2026-11-26T15:30:00.000Z');
    expect(todayIn('Australia/Brisbane', instant)).toBe('2026-11-27');
    expect(formatDateTimeAU(instant)).toBe('27/11/2026 01:30');
  });
});

describe('splits', () => {
  it('splits equal thirds and keeps every cent', () => {
    const shares = splitEqually(10_000, ['a', 'b', 'c']);
    expect(shares.map((s) => s.shareCents)).toEqual([3334, 3333, 3333]);
    expect(splitEqually(-100, ['a', 'b', 'c']).map((s) => s.shareCents)).toEqual([-34, -33, -33]);
  });

  it('splits by basis points with exact totals', () => {
    const shares = splitByBps(10_001, [
      { userId: 'a', bps: 5000 },
      { userId: 'b', bps: 2500 },
      { userId: 'c', bps: 2500 },
    ]);
    expect(shares.reduce((acc, s) => acc + s.shareCents, 0)).toBe(10_001);
    expect(() => splitByBps(100, [{ userId: 'a', bps: 9000 }])).toThrow();
  });
});

describe('sharing a changed amount the same way as before', () => {
  const shares = (...cents: number[]) =>
    cents.map((shareCents, i) => ({ userId: `u${i}`, shareCents }));

  it('stays exactly equal when it was equal, odd cents and all', () => {
    expect(resplit(shares(3334, 3333, 3333), 12_000)).toEqual(shares(4000, 4000, 4000));
  });

  it('keeps unequal proportions', () => {
    expect(resplit(shares(7_500, 2_500), 20_000)).toEqual(shares(15_000, 5_000));
  });

  it('adds up exactly when the proportions do not divide evenly', () => {
    expect(resplit(shares(200, 100), 100)).toEqual(shares(67, 33));
  });

  it('leaves one person carrying all of it', () => {
    expect(resplit(shares(500), 999)).toEqual(shares(999));
  });
});
