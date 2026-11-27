import { describe, expect, it } from 'vitest';
import { entriesUrl, entryMark, entryRequest, type EntryForm } from '../src/money-logic.js';
import { screenFor } from '../src/screens.js';

const typed: EntryForm = {
  entryDate: '2026-11-10',
  accountId: 'acc',
  kind: 'expense',
  amount: '$1,200',
  payee: ' Bunnings ',
  description: '',
  categoryId: '',
  paidBy: '',
  shares: null,
};

describe('what the entry form sends', () => {
  it('leaves the payer and split to the server unless chosen', () => {
    expect(entryRequest(typed)).toEqual({
      body: {
        entryDate: '2026-11-10',
        accountId: 'acc',
        kind: 'expense',
        amountCents: 120_000,
        payee: 'Bunnings',
        description: '',
        categoryId: null,
      },
    });
  });

  it('says the joint pool or a person when one is chosen', () => {
    expect(entryRequest({ ...typed, paidBy: 'joint' }).body).toMatchObject({ paidByUserId: null });
    expect(entryRequest({ ...typed, paidBy: 'sam' }).body).toMatchObject({ paidByUserId: 'sam' });
  });

  it('sends chosen shares, leaving out empty ones', () => {
    const shares = { alex: '1000', sam: '200', jordan: '' };
    expect(entryRequest({ ...typed, shares }).body).toMatchObject({
      splits: [
        { userId: 'alex', shareCents: 100_000 },
        { userId: 'sam', shareCents: 20_000 },
      ],
    });
  });

  it('says how far the shares are from the amount', () => {
    expect(entryRequest({ ...typed, shares: { alex: '1000' } })).toEqual({
      problem: 'The shares add up to $1,000.00, not $1,200.00.',
    });
    expect(entryRequest({ ...typed, shares: { alex: 'half' } }).problem).toMatch(/share/i);
  });

  it('ignores shares on income', () => {
    const body = entryRequest({ ...typed, kind: 'income', shares: { alex: '1' } }).body;
    expect(body).not.toHaveProperty('splits');
  });

  it.each([
    ['amount', '0', /more than/i],
    ['amount', '-4', /more than/i],
    ['amount', 'ten', /more than/i],
    ['entryDate', '', /date/i],
    ['accountId', '', /account/i],
  ])('says what is wrong with %s "%s"', (name, value, problem) => {
    expect(entryRequest({ ...typed, [name]: value }).problem).toMatch(problem);
  });
});

describe('asking for entries', () => {
  it('sends only the filters that are set', () => {
    expect(entriesUrl({ accountId: '', q: 'rates & water', from: '2026-01-01' })).toBe(
      '/api/v1/entries?q=rates+%26+water&from=2026-01-01',
    );
    expect(entriesUrl({})).toBe('/api/v1/entries');
    expect(entriesUrl({}, '2026-01-01_x')).toBe('/api/v1/entries?cursor=2026-01-01_x');
  });
});

describe('marking an entry', () => {
  const plain = {
    kind: 'expense',
    reversedByEntryId: null,
    replacedByEntryId: null,
    replacesEntryId: null,
  };

  it.each([
    [plain, null],
    [{ ...plain, reversedByEntryId: 'r' }, 'Reversed'],
    [{ ...plain, reversedByEntryId: 'r', replacedByEntryId: 'n' }, 'Corrected'],
    [{ ...plain, kind: 'reversal' }, 'Reversal'],
    [{ ...plain, replacesEntryId: 'o' }, 'Correction'],
  ])('says what happened: %o', (entry, mark) => {
    expect(entryMark(entry)).toBe(mark);
  });
});

describe('the money screen', () => {
  const user = { id: '1', username: 's', displayName: 'S', role: 'member' as const };

  it('is at /money for anyone signed in', () => {
    const state = { path: '/money', setupRequired: false, user: { ...user, totpEnabled: false } };
    expect(screenFor(state)).toBe('money');
  });
});
