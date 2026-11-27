/** What the bills screen works out, kept apart from the markup so it can be tested. */
import { formatCents } from '@hha/shared';
import { percentToBps, sharesProblem } from './forms.js';
import { positiveCents } from './money-logic.js';

export const FREQUENCY_LABELS: Record<string, string> = {
  one_off: 'Just once',
  weekly: 'Every week',
  fortnightly: 'Every fortnight',
  monthly: 'Every month',
  quarterly: 'Every quarter',
  half_yearly: 'Every six months',
  yearly: 'Every year',
};

export interface Bill {
  id: string;
  name: string;
  payee: string;
  categoryId: string | null;
  defaultAccountId: string | null;
  frequency: string;
  anchorDate: string;
  expectedAmountCents: number;
  splitMode: string;
  active: boolean;
  notes: { total: number; open: number };
}

export interface BillInstance {
  id: string;
  billId: string;
  name: string;
  dueDate: string;
  amountDueCents: number;
  paidCents: number;
  status: 'upcoming' | 'part_paid' | 'paid' | 'skipped';
  skipReason: string | null;
  overdue: boolean;
  dueSoon: boolean;
}

export interface BillForm {
  name: string;
  payee: string;
  categoryId: string;
  defaultAccountId: string;
  frequency: string;
  anchorDate: string;
  amount: string;
  splitMode: string;
  /** Typed percentages by person. */
  shares: Record<string, string>;
  remindDaysBefore: string;
}

export function billRequest(typed: BillForm): {
  body?: Record<string, unknown>;
  problem?: string;
} {
  const amount = positiveCents(typed.amount);
  if (amount === null) return { problem: 'Give an amount of more than $0.00.' };
  if (!typed.anchorDate) return { problem: 'Choose the first due date.' };
  const days = typed.remindDaysBefore.trim() || '7';
  if (!/^\d{1,3}$/.test(days) || Number(days) > 365) {
    return { problem: 'Give the reminder as a number of days.' };
  }
  let customSplitBps: Record<string, number> | null = null;
  if (typed.splitMode === 'custom') {
    const chosen = Object.entries(typed.shares).filter(([, text]) => text.trim());
    const bps = chosen.map(([, text]) => percentToBps(text));
    const problem = sharesProblem(bps);
    if (problem) return { problem };
    customSplitBps = Object.fromEntries(chosen.map(([id], i) => [id, bps[i]!]));
  }
  return {
    body: {
      name: typed.name.trim(),
      payee: typed.payee.trim(),
      categoryId: typed.categoryId || null,
      defaultAccountId: typed.defaultAccountId || null,
      frequency: typed.frequency,
      anchorDate: typed.anchorDate,
      expectedAmountCents: amount,
      splitMode: typed.splitMode,
      customSplitBps,
      remindDaysBefore: Number(days),
    },
  };
}

type Due = Pick<
  BillInstance,
  'status' | 'overdue' | 'dueSoon' | 'paidCents' | 'amountDueCents' | 'dueDate'
>;

export function dueState(instance: Due): string {
  if (instance.status === 'paid') return 'Paid';
  if (instance.status === 'skipped') return 'Skipped';
  if (instance.status === 'part_paid') {
    const left = formatCents(instance.amountDueCents - instance.paidCents);
    return instance.overdue ? `Overdue, ${left} to go` : `${left} to go`;
  }
  if (instance.overdue) return 'Overdue';
  return instance.dueSoon ? 'Due soon' : 'Upcoming';
}

export function groupInstances<T extends Due>(list: T[]) {
  const open = list.filter((i) => i.status === 'upcoming' || i.status === 'part_paid');
  return {
    overdue: open.filter((i) => i.overdue),
    upcoming: open.filter((i) => !i.overdue),
    settled: list.filter((i) => !open.includes(i)).reverse(),
  };
}
