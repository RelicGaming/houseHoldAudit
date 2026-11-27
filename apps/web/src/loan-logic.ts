/** What the loan and statement screens work out, kept apart from the markup. */
import { formatCents, parseMoneyInput } from '@hha/shared';
import { bpsToPercent } from './forms.js';
import { positiveCents } from './money-logic.js';

export interface MortgageSummary {
  month: string;
  totals: { loanCents: number; offsetCents: number; netCents: number };
  loans: {
    accountId: string;
    loanId: string | null;
    name: string;
    balanceCents: number;
    offsetCents: number;
    netCents: number;
    rateBps: number | null;
    estimatedInterestCents: number | null;
    savedByOffsetCents: number | null;
    scheduledRepaymentCents: number | null;
    repaymentFrequency: string | null;
  }[];
}

export interface Balance {
  accountId: string;
  balanceCents: number;
  statement: {
    id: string;
    statementDate: string;
    balanceCents: number;
    driftCents: number;
  } | null;
}

export interface Loan {
  id: string;
  accountId: string;
  lender: string;
  originalPrincipalCents: number;
  settlementDate: string;
  termMonths: number;
  scheduledRepaymentCents: number;
  rates: { id: string; effectiveDate: string; rateBps: number; note: string }[];
}

type Request = { body?: Record<string, unknown>; problem?: string };

export interface LoanForm {
  accountId: string;
  lender: string;
  principal: string;
  settlementDate: string;
  termYears: string;
  repaymentType: string;
  repaymentFrequency: string;
  repayment: string;
}

export function loanRequest(typed: LoanForm): Request {
  if (!typed.accountId) return { problem: 'Choose the loan account.' };
  const principal = positiveCents(typed.principal);
  if (principal === null) return { problem: 'Give the amount borrowed.' };
  if (!typed.settlementDate) return { problem: 'Choose the settlement date.' };
  if (!/^\d{1,2}$/.test(typed.termYears.trim()) || Number(typed.termYears) === 0) {
    return { problem: 'Give the term in whole years.' };
  }
  const repayment = positiveCents(typed.repayment);
  if (repayment === null) return { problem: 'Give the scheduled repayment.' };
  return {
    body: {
      accountId: typed.accountId,
      lender: typed.lender.trim(),
      originalPrincipalCents: principal,
      settlementDate: typed.settlementDate,
      termMonths: Number(typed.termYears) * 12,
      repaymentType: typed.repaymentType,
      repaymentFrequency: typed.repaymentFrequency,
      scheduledRepaymentCents: repayment,
    },
  };
}

export function statementRequest(statementDate: string, typed: string): Request {
  if (!statementDate) return { problem: 'Choose the statement date.' };
  const balanceCents = parseMoneyInput(typed);
  if (balanceCents === null) return { problem: 'The balance is not an amount of money.' };
  return { body: { statementDate, balanceCents } };
}

export function driftText(driftCents: number): string {
  if (driftCents === 0) return 'Matches the ledger';
  const way = driftCents > 0 ? 'higher' : 'lower';
  return `Statement is ${formatCents(Math.abs(driftCents))} ${way} than the ledger`;
}

export const rateText = (rateBps: number | null): string =>
  rateBps === null ? 'No rate recorded' : `${bpsToPercent(rateBps)} % p.a.`;
