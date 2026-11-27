import { describe, expect, it } from 'vitest';
import { accountLabel, accountRequest, ACCOUNT_TYPE_LABELS } from '../src/accounts-logic.js';

const typed = {
  name: ' Joint offset ',
  type: 'offset',
  ownerUserId: '',
  institution: '',
  last4: '',
  openingBalance: '12,500.50',
  openingDate: '2026-11-01',
};

describe('what the account form sends', () => {
  it('turns what was typed into cents and nulls', () => {
    expect(accountRequest(typed)).toEqual({
      body: {
        name: 'Joint offset',
        type: 'offset',
        ownerUserId: null,
        institution: null,
        last4: null,
        openingBalanceCents: 1_250_050,
        openingDate: '2026-11-01',
      },
    });
  });

  it('takes an empty balance as nothing', () => {
    expect(accountRequest({ ...typed, openingBalance: '' })).toMatchObject({
      body: { openingBalanceCents: 0 },
    });
  });

  it.each([
    ['openingBalance', 'lots', /balance/i],
    ['openingDate', '', /date/i],
    ['last4', '12', /four digits/i],
  ])('says what is wrong with %s "%s"', (name, value, problem) => {
    expect(accountRequest({ ...typed, [name]: value })).toEqual({
      problem: expect.stringMatching(problem),
    });
  });
});

describe('naming an account', () => {
  it('adds the last four digits when known', () => {
    expect(accountLabel({ name: 'Card', last4: '4321' })).toBe('Card ··4321');
    expect(accountLabel({ name: 'Card', last4: null })).toBe('Card');
  });

  it('has words for every type', () => {
    expect(ACCOUNT_TYPE_LABELS.personal_external).toMatch(/outside/i);
    expect(Object.keys(ACCOUNT_TYPE_LABELS)).toHaveLength(6);
  });
});
