/** What the money screens work out, kept apart from the markup so it can be tested. */
import { formatCents, parseMoneyInput } from '@hha/shared';

export interface Entry {
  id: string;
  entryDate: string;
  accountId: string;
  amountCents: number;
  kind: string;
  paidByUserId: string | null;
  payee: string;
  description: string;
  categoryId: string | null;
  projectId: string | null;
  reversesEntryId: string | null;
  replacesEntryId: string | null;
  reversedByEntryId: string | null;
  replacedByEntryId: string | null;
  splits: { userId: string; shareCents: number }[];
  notes: { total: number; open: number };
  attachments: { id: string; linkId: string; name: string; sizeBytes: number }[];
}

export interface Member {
  id: string;
  displayName: string;
  active: boolean;
}

export const KIND_LABELS: Record<string, string> = {
  expense: 'Expense',
  bill_payment: 'Bill payment',
  income: 'Income',
  refund: 'Refund',
  adjustment: 'Adjustment',
  reversal: 'Reversal',
};

export interface EntryForm {
  entryDate: string;
  accountId: string;
  kind: string;
  amount: string;
  payee: string;
  description: string;
  categoryId: string;
  /** '' for the usual payer, 'joint', or a person's id. */
  paidBy: string;
  /** Typed amounts by person, or null for the household's usual split. */
  shares: Record<string, string> | null;
  /** Left out when there are no projects to choose from. */
  projectId?: string;
}

/** An amount that has to be above zero, in cents; null otherwise. */
export function positiveCents(typed: string): number | null {
  const cents = parseMoneyInput(typed);
  return cents !== null && cents > 0 ? cents : null;
}

export function sharesOf(typed: Record<string, string>) {
  const splits = [];
  for (const [userId, text] of Object.entries(typed)) {
    if (!text.trim()) continue;
    const shareCents = parseMoneyInput(text);
    if (shareCents === null || shareCents < 0) return null;
    splits.push({ userId, shareCents });
  }
  return splits;
}

export function entryRequest(typed: EntryForm): {
  body?: Record<string, unknown>;
  problem?: string;
} {
  if (!typed.accountId) return { problem: 'Choose the account.' };
  if (!typed.entryDate) return { problem: 'Choose the date.' };
  const amountCents = positiveCents(typed.amount);
  if (amountCents === null) return { problem: 'Give an amount of more than $0.00.' };

  let splits;
  if (typed.shares && typed.kind !== 'income') {
    splits = sharesOf(typed.shares);
    if (!splits) return { problem: 'Each share needs to be an amount.' };
    const total = splits.reduce((sum, s) => sum + s.shareCents, 0);
    if (total !== amountCents) {
      return {
        problem: `The shares add up to ${formatCents(total)}, not ${formatCents(amountCents)}.`,
      };
    }
  }
  return {
    body: {
      entryDate: typed.entryDate,
      accountId: typed.accountId,
      kind: typed.kind,
      amountCents,
      payee: typed.payee.trim(),
      description: typed.description.trim(),
      categoryId: typed.categoryId || null,
      ...(typed.projectId !== undefined && { projectId: typed.projectId || null }),
      ...(typed.paidBy && { paidByUserId: typed.paidBy === 'joint' ? null : typed.paidBy }),
      ...(splits && { splits }),
    },
  };
}

export function entriesUrl(filters: Record<string, string>, cursor?: string | null): string {
  const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value));
  if (cursor) query.set('cursor', cursor);
  const text = query.toString();
  return text ? `/api/v1/entries?${text}` : '/api/v1/entries';
}

export function entryMark(
  entry: Pick<Entry, 'kind' | 'reversedByEntryId' | 'replacedByEntryId' | 'replacesEntryId'>,
): string | null {
  if (entry.kind === 'reversal') return 'Reversal';
  if (entry.replacedByEntryId) return 'Corrected';
  if (entry.reversedByEntryId) return 'Reversed';
  return entry.replacesEntryId ? 'Correction' : null;
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
