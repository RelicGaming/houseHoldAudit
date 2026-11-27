import { describe, expect, it } from 'vitest';
import { billLine, chainLine, moneyRows, voteLine } from '../src/dashboard-logic.js';

const brisbane = 'Australia/Brisbane';

describe('a vote waiting for you', () => {
  it('gives the estimate and when it closes, in local time', () => {
    expect(
      voteLine({ estimatedCostCents: 90_000, closesAt: '2026-12-04T07:00:00.000Z' }, brisbane),
    ).toBe('Estimate $900.00 · closes 04/12/2026 17:00');
  });

  it('says only what there is', () => {
    expect(voteLine({ estimatedCostCents: null, closesAt: null }, brisbane)).toBe(
      'No closing date',
    );
  });
});

describe('a bill coming up', () => {
  it('gives what is left and when it is due', () => {
    expect(billLine({ remainingCents: 20_000, dueDate: '2026-12-11', overdue: false })).toBe(
      '$200.00 due 11/12/2026',
    );
  });

  it('says when it is already late', () => {
    expect(billLine({ remainingCents: 30_000, dueDate: '2026-11-25', overdue: true })).toBe(
      '$300.00 overdue since 25/11/2026',
    );
  });
});

describe('the money figures', () => {
  it('lists the cash and the mortgage', () => {
    expect(
      moneyRows({
        cashCents: 210_000,
        mortgage: { loanCents: 50_000_000, offsetCents: 8_000_000, netCents: 42_000_000 },
      }),
    ).toEqual([
      ['Joint cash', '$2,100.00'],
      ['Loan', '$500,000.00'],
      ['Offset', '$80,000.00'],
      ['Interest-bearing', '$420,000.00'],
    ]);
  });

  it('leaves out what has no account', () => {
    expect(moneyRows({ cashCents: null, mortgage: null })).toEqual([]);
  });
});

describe('the audit chain line', () => {
  const checkedAt = '2026-11-26T17:30:00.000Z';

  it('says when it last checked out', () => {
    expect(chainLine({ ok: true, checkedAt, problemSeq: null }, brisbane)).toBe(
      'Checked out in full on 27/11/2026 03:30',
    );
  });

  it('says where it stopped checking out', () => {
    expect(chainLine({ ok: false, checkedAt, problemSeq: 12 }, brisbane)).toBe(
      'Does not check out from entry #12 (checked 27/11/2026 03:30)',
    );
  });

  it('says so before any check has finished', () => {
    expect(chainLine({ ok: null, checkedAt: null, problemSeq: null }, brisbane)).toBe(
      'Not checked yet',
    );
  });
});
