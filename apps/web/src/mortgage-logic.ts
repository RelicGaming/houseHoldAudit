/** What the mortgage screen works out, kept apart from the markup so it can be tested. */
import { parseMoneyInput } from '@hha/shared';
import { positiveCents } from './money-logic.js';

export interface Movement {
  id: string;
  entryDate: string;
  accountId: string;
  amountCents: number;
  kind: string;
  principalCents: number | null;
  interestCents: number | null;
  paidByUserId: string | null;
  financialEntryId: string | null;
  reversesEntryId: string | null;
  replacesEntryId: string | null;
  reversedByEntryId: string | null;
  replacedByEntryId: string | null;
  description: string;
}

/** The kinds typed in one at a time; repayments have their own form. */
export const MOVEMENT_KINDS: Record<string, { label: string; types: string[] }> = {
  offset_deposit: { label: 'Deposit into the offset', types: ['offset'] },
  offset_withdrawal: { label: 'Withdrawal from the offset', types: ['offset'] },
  interest: { label: 'Interest charged', types: ['loan'] },
  fee: { label: 'Fee', types: ['loan', 'offset'] },
  redraw: { label: 'Redraw from the loan', types: ['loan'] },
};

export const MOVEMENT_LABELS: Record<string, string> = {
  ...Object.fromEntries(Object.entries(MOVEMENT_KINDS).map(([kind, k]) => [kind, k.label])),
  repayment: 'Repayment',
  extra_repayment: 'Extra repayment',
  adjustment: 'Adjustment',
  reversal: 'Reversal',
};

export const accountsFor = <T extends { type: string; archived: boolean }>(
  kind: string,
  accounts: T[],
): T[] => accounts.filter((a) => !a.archived && MOVEMENT_KINDS[kind]?.types.includes(a.type));

export interface MovementForm {
  entryDate: string;
  kind: string;
  accountId: string;
  amount: string;
  paidBy: string;
  description: string;
  intoAccountId: string;
}

type Request = { body?: Record<string, unknown>; problem?: string };

export function movementRequest(typed: MovementForm): Request {
  if (!typed.accountId) return { problem: 'Choose the account.' };
  const amountCents = positiveCents(typed.amount);
  if (amountCents === null) return { problem: 'Give an amount of more than $0.00.' };
  return {
    body: {
      entryDate: typed.entryDate,
      kind: typed.kind,
      accountId: typed.accountId,
      amountCents,
      description: typed.description.trim(),
      ...(typed.kind === 'offset_deposit' && typed.paidBy && { paidByUserId: typed.paidBy }),
      ...(typed.kind === 'redraw' && typed.intoAccountId && { intoAccountId: typed.intoAccountId }),
    },
  };
}

export interface RepaymentForm {
  entryDate: string;
  loanAccountId: string;
  /** An offset account's id, 'person:<id>', or '' for neither. */
  from: string;
  amount: string;
  principal: string;
  interest: string;
  extra: boolean;
  description: string;
}

export function repaymentRequest(typed: RepaymentForm): Request {
  if (!typed.loanAccountId) return { problem: 'Choose the loan account.' };
  const amountCents = positiveCents(typed.amount);
  if (amountCents === null) return { problem: 'Give an amount of more than $0.00.' };

  const split: Record<string, number> = {};
  if (typed.principal.trim() || typed.interest.trim()) {
    const principal = parseMoneyInput(typed.principal.trim() || '0');
    const interest = parseMoneyInput(typed.interest.trim() || '0');
    if (principal === null || interest === null || principal + interest !== amountCents) {
      return { problem: 'Principal and interest must add up to the repayment.' };
    }
    split.principalCents = principal;
    split.interestCents = interest;
  }
  const person = typed.from.startsWith('person:') ? typed.from.slice('person:'.length) : null;
  return {
    body: {
      entryDate: typed.entryDate,
      loanAccountId: typed.loanAccountId,
      ...(person ? { paidByUserId: person } : typed.from && { fromAccountId: typed.from }),
      amountCents,
      ...split,
      extra: typed.extra,
      description: typed.description.trim(),
    },
  };
}
