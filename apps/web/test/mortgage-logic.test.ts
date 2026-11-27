import { describe, expect, it } from 'vitest';
import {
  accountsFor,
  movementRequest,
  repaymentRequest,
  MOVEMENT_KINDS,
} from '../src/mortgage-logic.js';
import { screenFor } from '../src/screens.js';

const movement = {
  entryDate: '2026-11-10',
  kind: 'offset_deposit',
  accountId: 'off',
  amount: '3,000',
  paidBy: 'sam',
  description: ' Pay day ',
  intoAccountId: '',
};

describe('what the movement form sends', () => {
  it('sends the depositor with a deposit', () => {
    expect(movementRequest(movement).body).toEqual({
      entryDate: '2026-11-10',
      kind: 'offset_deposit',
      accountId: 'off',
      amountCents: 300_000,
      description: 'Pay day',
      paidByUserId: 'sam',
    });
  });

  it('drops a depositor left over from another kind', () => {
    expect(movementRequest({ ...movement, kind: 'interest' }).body).not.toHaveProperty(
      'paidByUserId',
    );
  });

  it('sends where a redraw went', () => {
    const body = movementRequest({ ...movement, kind: 'redraw', intoAccountId: 'off' }).body;
    expect(body).toMatchObject({ intoAccountId: 'off' });
  });

  it('wants an amount and an account', () => {
    expect(movementRequest({ ...movement, amount: '' }).problem).toMatch(/amount/i);
    expect(movementRequest({ ...movement, accountId: '' }).problem).toMatch(/account/i);
  });

  it('knows which accounts each kind can use', () => {
    const accounts = [
      { id: 'o', type: 'offset', archived: false },
      { id: 'l', type: 'loan', archived: false },
      { id: 'x', type: 'offset', archived: true },
      { id: 'e', type: 'transaction', archived: false },
    ];
    expect(accountsFor('offset_deposit', accounts).map((a) => a.id)).toEqual(['o']);
    expect(accountsFor('fee', accounts).map((a) => a.id)).toEqual(['o', 'l']);
    expect(accountsFor('interest', accounts).map((a) => a.id)).toEqual(['l']);
    expect(Object.keys(MOVEMENT_KINDS)).toHaveLength(5);
  });
});

describe('what the repayment form sends', () => {
  const repayment = {
    entryDate: '2026-11-10',
    loanAccountId: 'loan',
    from: 'off',
    amount: '3200',
    principal: '1200',
    interest: '2000',
    extra: false,
    description: '',
  };

  it('takes it from the offset', () => {
    expect(repaymentRequest(repayment).body).toEqual({
      entryDate: '2026-11-10',
      loanAccountId: 'loan',
      fromAccountId: 'off',
      amountCents: 320_000,
      principalCents: 120_000,
      interestCents: 200_000,
      extra: false,
      description: '',
    });
  });

  it('records a person when it came from their own money', () => {
    const body = repaymentRequest({ ...repayment, from: 'person:sam' }).body;
    expect(body).toMatchObject({ paidByUserId: 'sam' });
    expect(body).not.toHaveProperty('fromAccountId');
  });

  it('leaves the split out when not given', () => {
    const body = repaymentRequest({ ...repayment, principal: '', interest: '' }).body;
    expect(body).not.toHaveProperty('principalCents');
  });

  it('says when principal and interest do not add up', () => {
    expect(repaymentRequest({ ...repayment, interest: '1' }).problem).toMatch(/add up/i);
  });
});

describe('the mortgage screen', () => {
  it('is at /mortgage', () => {
    const user = { id: '1', username: 's', displayName: 'S', role: 'member' as const };
    const state = {
      path: '/mortgage',
      setupRequired: false,
      user: { ...user, totpEnabled: false },
    };
    expect(screenFor(state)).toBe('mortgage');
  });
});
