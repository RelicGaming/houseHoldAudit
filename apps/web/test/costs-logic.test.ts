import { describe, expect, it } from 'vitest';
import { entryRequest } from '../src/money-logic.js';
import { costText } from '../src/projects-logic.js';

describe('comparing what was spent with the estimate', () => {
  it.each([
    [0, null, 'Nothing spent yet.'],
    [0, 60_000, 'Nothing spent yet of $600.00 estimated.'],
    [55_000, null, '$550.00 spent. There is no estimate to compare.'],
    [55_000, 60_000, '$550.00 spent of $600.00 estimated · $50.00 left'],
    [60_000, 60_000, '$600.00 spent of $600.00 estimated · on the estimate'],
    [65_000, 60_000, '$650.00 spent of $600.00 estimated · $50.00 over'],
  ])('%i spent against %s', (actual, estimate, text) => {
    expect(costText(actual, estimate)).toBe(text);
  });
});

describe('the project on a new entry', () => {
  const typed = {
    entryDate: '2026-11-10',
    accountId: 'a',
    kind: 'expense',
    amount: '1',
    payee: '',
    description: '',
    categoryId: '',
    paidBy: '',
    shares: null,
  };

  it('is sent, or said to be none, when the form offers one', () => {
    expect(entryRequest({ ...typed, projectId: 'p' }).body).toMatchObject({ projectId: 'p' });
    expect(entryRequest({ ...typed, projectId: '' }).body).toMatchObject({ projectId: null });
  });

  it('is left to the server when the form does not', () => {
    expect(entryRequest(typed).body).not.toHaveProperty('projectId');
  });
});
