import { describe, expect, it } from 'vitest';
import { driftText, loanRequest, rateText, statementRequest } from '../src/loan-logic.js';

const typed = {
  accountId: 'loan',
  lender: ' Big Bank ',
  principal: '600,000',
  settlementDate: '2024-03-01',
  termYears: '30',
  repaymentType: 'principal_and_interest',
  repaymentFrequency: 'monthly',
  repayment: '3200',
};

describe('what the loan form sends', () => {
  it('turns years into months and money into cents', () => {
    expect(loanRequest(typed).body).toEqual({
      accountId: 'loan',
      lender: 'Big Bank',
      originalPrincipalCents: 60_000_000,
      settlementDate: '2024-03-01',
      termMonths: 360,
      repaymentType: 'principal_and_interest',
      repaymentFrequency: 'monthly',
      scheduledRepaymentCents: 320_000,
    });
  });

  it.each([
    [{ principal: '' }, /borrowed/i],
    [{ repayment: '0' }, /repayment/i],
    [{ termYears: 'long' }, /years/i],
    [{ settlementDate: '' }, /date/i],
    [{ accountId: '' }, /account/i],
  ])('says what is wrong with %o', (over, problem) => {
    expect(loanRequest({ ...typed, ...over }).problem).toMatch(problem);
  });
});

describe('what a statement entry sends', () => {
  it('takes a balance that may be negative', () => {
    expect(statementRequest('2026-11-30', '-1,250.10').body).toEqual({
      statementDate: '2026-11-30',
      balanceCents: -125_010,
    });
  });

  it('wants a date and an amount', () => {
    expect(statementRequest('', '1').problem).toMatch(/date/i);
    expect(statementRequest('2026-11-30', 'lots').problem).toMatch(/balance/i);
  });
});

describe('describing the gap to a statement', () => {
  it.each([
    [0, 'Matches the ledger'],
    [1_250, 'Statement is $12.50 higher than the ledger'],
    [-1, 'Statement is $0.01 lower than the ledger'],
  ])('%i cents', (drift, text) => {
    expect(driftText(drift)).toBe(text);
  });
});

describe('showing a rate', () => {
  it('writes basis points as a yearly percentage', () => {
    expect(rateText(614)).toBe('6.14 % p.a.');
    expect(rateText(null)).toBe('No rate recorded');
  });
});
