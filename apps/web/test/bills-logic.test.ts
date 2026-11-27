import { describe, expect, it } from 'vitest';
import { billRequest, dueState, FREQUENCY_LABELS, groupInstances } from '../src/bills-logic.js';
import { screenFor } from '../src/screens.js';

const typed = {
  name: ' Water ',
  payee: '',
  categoryId: '',
  defaultAccountId: 'acc',
  frequency: 'quarterly',
  anchorDate: '2026-12-01',
  amount: '$310.50',
  splitMode: 'household_default',
  shares: {},
  remindDaysBefore: '10',
};

describe('what the bill form sends', () => {
  it('turns what was typed into a bill', () => {
    expect(billRequest(typed).body).toEqual({
      name: 'Water',
      payee: '',
      categoryId: null,
      defaultAccountId: 'acc',
      frequency: 'quarterly',
      anchorDate: '2026-12-01',
      expectedAmountCents: 31_050,
      splitMode: 'household_default',
      customSplitBps: null,
      remindDaysBefore: 10,
    });
  });

  it('sends custom shares as basis points', () => {
    const body = billRequest({
      ...typed,
      splitMode: 'custom',
      shares: { a: '75', b: '25', c: '' },
    }).body;
    expect(body).toMatchObject({ customSplitBps: { a: 7_500, b: 2_500 } });
  });

  it.each([
    [{ amount: '' }, /amount/i],
    [{ anchorDate: '' }, /date/i],
    [{ remindDaysBefore: 'soon' }, /days/i],
    [{ splitMode: 'custom', shares: { a: '50' } }, /100/],
  ])('says what is wrong with %o', (over, problem) => {
    expect(billRequest({ ...typed, ...over }).problem).toMatch(problem);
  });

  it('has words for every frequency', () => {
    expect(Object.keys(FREQUENCY_LABELS)).toHaveLength(7);
  });
});

describe('the bill list', () => {
  const instance = {
    status: 'upcoming' as const,
    overdue: false,
    dueSoon: false,
    paidCents: 0,
    amountDueCents: 5_000,
    dueDate: '2026-12-01',
  };

  it.each([
    [instance, 'Upcoming'],
    [{ ...instance, dueSoon: true }, 'Due soon'],
    [{ ...instance, overdue: true }, 'Overdue'],
    [{ ...instance, status: 'part_paid' as const, paidCents: 2_000 }, '$30.00 to go'],
    [{ ...instance, status: 'paid' as const }, 'Paid'],
    [{ ...instance, status: 'skipped' as const }, 'Skipped'],
  ])('describes %o', (given, text) => {
    expect(dueState(given)).toBe(text);
  });

  it('groups what needs attention from what is settled, newest settled first', () => {
    const list = [
      { ...instance, dueDate: '2026-01-01', status: 'paid' as const },
      { ...instance, dueDate: '2026-02-01', status: 'paid' as const },
      { ...instance, dueDate: '2026-03-01', overdue: true },
      { ...instance, dueDate: '2026-04-01' },
    ];
    const groups = groupInstances(list);
    expect(groups.overdue.map((i) => i.dueDate)).toEqual(['2026-03-01']);
    expect(groups.upcoming.map((i) => i.dueDate)).toEqual(['2026-04-01']);
    expect(groups.settled.map((i) => i.dueDate)).toEqual(['2026-02-01', '2026-01-01']);
  });
});

describe('the bills screen', () => {
  it('is at /bills', () => {
    const user = { id: '1', username: 's', displayName: 'S', role: 'member' as const };
    const state = { path: '/bills', setupRequired: false, user: { ...user, totpEnabled: false } };
    expect(screenFor(state)).toBe('bills');
  });
});
