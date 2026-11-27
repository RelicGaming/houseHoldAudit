/** What the account screens work out, kept apart from the markup so it can be tested. */
import { parseMoneyInput } from '@hha/shared';

export const ACCOUNT_TYPE_LABELS = {
  transaction: 'Everyday account',
  offset: 'Offset account',
  loan: 'Home loan',
  savings: 'Savings',
  credit_card: 'Credit card',
  personal_external: 'Someone’s own account (outside the household)',
} as const;

export type AccountType = keyof typeof ACCOUNT_TYPE_LABELS;

export interface Account {
  id: string;
  name: string;
  type: AccountType;
  ownerUserId: string | null;
  institution: string | null;
  last4: string | null;
  openingBalanceCents: number;
  openingDate: string;
  tracksBalance: boolean;
  linkedLoanId: string | null;
  archived: boolean;
}

export interface Category {
  id: string;
  name: string;
  appliesTo: 'money' | 'project';
  archived: boolean;
}

export const accountLabel = (account: { name: string; last4: string | null }): string =>
  account.last4 ? `${account.name} ··${account.last4}` : account.name;

export interface AccountForm {
  name: string;
  type: string;
  ownerUserId: string;
  institution: string;
  last4: string;
  openingBalance: string;
  openingDate: string;
}

export function accountRequest(typed: AccountForm) {
  const balance = typed.openingBalance.trim() ? parseMoneyInput(typed.openingBalance) : 0;
  if (balance === null) return { problem: 'The opening balance is not an amount of money.' };
  if (!typed.openingDate) return { problem: 'Choose the date of the opening balance.' };
  const last4 = typed.last4.trim();
  if (last4 && !/^\d{4}$/.test(last4)) return { problem: 'Give just the last four digits.' };
  return {
    body: {
      name: typed.name.trim(),
      type: typed.type,
      ownerUserId: typed.ownerUserId || null,
      institution: typed.institution.trim() || null,
      last4: last4 || null,
      openingBalanceCents: balance,
      openingDate: typed.openingDate,
    },
  };
}
