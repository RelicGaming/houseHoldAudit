import { describe, expect, it } from 'vitest';
import { addDays, dueDates, type Frequency } from '../src/schedule.js';

describe('adding days to a calendar date', () => {
  it.each([
    ['2026-01-31', 1, '2026-02-01'],
    ['2028-02-28', 1, '2028-02-29'],
    ['2026-01-01', -1, '2025-12-31'],
    // Daylight saving elsewhere must not shift a day.
    ['2026-10-03', 2, '2026-10-05'],
  ])('%s %i days on is %s', (from, days, expected) => {
    expect(addDays(from, days)).toBe(expected);
  });
});

describe('when a bill falls due', () => {
  const upTo = (frequency: Frequency, anchor: string, today: string) =>
    dueDates({ anchor, frequency, today, aheadDays: 60 });

  it('falls once for a one-off, however far away', () => {
    expect(upTo('one_off', '2027-06-01', '2026-01-01')).toEqual(['2027-06-01']);
  });

  it.each([
    ['weekly', ['2026-01-01', '2026-01-08', '2026-01-15']],
    ['fortnightly', ['2026-01-01', '2026-01-15', '2026-01-29']],
  ] as const)('repeats %s', (frequency, first) => {
    expect(upTo(frequency, '2026-01-01', '2026-01-01').slice(0, 3)).toEqual(first);
  });

  it('keeps the day of the month, using the last day of short months', () => {
    expect(upTo('monthly', '2026-01-31', '2026-03-01')).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
    ]);
  });

  it.each([
    ['quarterly', '2026-04-15'],
    ['half_yearly', '2026-07-15'],
    ['yearly', '2027-01-15'],
  ] as const)('counts months for %s', (frequency, second) => {
    expect(upTo(frequency, '2026-01-15', second).slice(0, 2)).toEqual(['2026-01-15', second]);
  });

  it('returns to the 29th of February when a leap year comes', () => {
    expect(upTo('yearly', '2028-02-29', '2032-01-01')).toContain('2032-02-29');
    expect(upTo('yearly', '2028-02-29', '2029-01-01')).toContain('2029-02-28');
  });

  it('looks ahead only so far', () => {
    expect(upTo('monthly', '2026-01-10', '2026-01-01')).toEqual(['2026-01-10', '2026-02-10']);
  });

  it('always includes the next one, even beyond that', () => {
    expect(upTo('yearly', '2025-06-01', '2026-01-01')).toEqual(['2025-06-01', '2026-06-01']);
  });

  it('shows nothing extra before a first date far off', () => {
    expect(upTo('monthly', '2027-01-01', '2026-01-01')).toEqual(['2027-01-01']);
  });

  it('does not run away on a very old start', () => {
    expect(upTo('weekly', '1900-01-01', '2026-01-01').length).toBeLessThanOrEqual(520);
  });
});
