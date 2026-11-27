/**
 * The only code that writes money to the expense ledger (ADR-004). Entries are never edited
 * or removed: a mistake is reversed, and a correction is a reversal plus a replacement.
 */
import { asc, eq, inArray } from 'drizzle-orm';
import {
  formatCents,
  formatDateAU,
  splitByBps,
  splitEqually,
  type JsonValue,
  type Share,
} from '@hha/shared';
import type { Recorded } from '../audit/changes.js';
import { syncBillInstance } from '../bills/service.js';
import type { SignedInUser } from '../auth/sessions.js';
import type { Tx } from '../db/client.js';
import type { Recorder } from '../db/ledger-tx.js';
import {
  accounts,
  categories,
  entrySplits,
  financialEntries,
  household,
  projects,
  users,
} from '../db/schema.js';
import { Refused } from '../http/errors.js';
import { bridgeEntry } from '../mortgage/service.js';

export type EntryRow = typeof financialEntries.$inferSelect;
export type AccountRow = typeof accounts.$inferSelect;

export interface EntryInput {
  entryDate: string;
  accountId: string;
  kind: 'expense' | 'income' | 'refund' | 'bill_payment';
  /** Always positive here; the kind says which way the money went. */
  amountCents: number;
  payee: string;
  description: string;
  categoryId: string | null;
  /** Undefined: decide from the account. Null: the joint pool. */
  paidByUserId?: string | null;
  /** Undefined: the household's usual split. */
  splits?: Share[];
  /** The bill this pays. */
  billInstanceId?: string | null;
  /** The project it was for. */
  projectId?: string | null;
}

const SPLIT_KINDS = new Set(['expense', 'bill_payment', 'refund']);
const signed = (input: Pick<EntryInput, 'kind' | 'amountCents'>) =>
  input.kind === 'expense' || input.kind === 'bill_payment'
    ? -input.amountCents
    : input.amountCents;

async function lockAccount(tx: Tx, accountId: string, keeping?: string): Promise<AccountRow> {
  const [account] = await tx.select().from(accounts).where(eq(accounts.id, accountId)).for('share');
  const wrong = (why: string) => new Refused(400, 'wrong_account', why);
  if (!account) throw wrong('No such account.');
  if (account.archivedAt && account.id !== keeping) throw wrong('That account is archived.');
  if (account.type === 'loan') throw wrong('Loan movements go on the Mortgage page.');
  return account;
}

export async function checkMoneyCategory(tx: Tx, categoryId: string | null) {
  if (!categoryId) return;
  const [category] = await tx.select().from(categories).where(eq(categories.id, categoryId));
  if (!category || category.appliesTo !== 'money' || category.archivedAt) {
    throw new Refused(400, 'unknown_category', 'Choose a money category that is in use.');
  }
}

export async function checkProjectLink(tx: Tx, projectId: string | null | undefined) {
  if (!projectId) return;
  const [project] = await tx.select().from(projects).where(eq(projects.id, projectId));
  if (!project || project.status === 'archived') {
    throw new Refused(400, 'unknown_project', 'Choose a project that is not archived.');
  }
}

async function payerFor(tx: Tx, account: AccountRow, asked: string | null | undefined) {
  if (account.type === 'offset') {
    if (!asked) return null;
    throw new Refused(
      400,
      'no_payer_here',
      'The offset is the household’s money. Record someone’s money as an offset deposit.',
    );
  }
  const payer = asked === undefined ? account.ownerUserId : asked;
  if (!payer) {
    if (account.type === 'personal_external') {
      throw new Refused(400, 'payer_needed', 'Say who paid from that outside account.');
    }
    return null;
  }
  const [person] = await tx.select({ id: users.id }).from(users).where(eq(users.id, payer));
  if (!person) throw new Refused(400, 'unknown_payer', 'That person is not in the household.');
  return payer;
}

/** The household's usual split (decision D3): equal, or its custom shares. */
export async function householdSplit(tx: Tx, amountCents: number): Promise<Share[]> {
  const [home] = await tx.select().from(household);
  const custom = home!.defaultSplitMode === 'custom' ? home!.defaultSplitBps : null;
  if (custom) {
    const weights = Object.entries(custom as Record<string, number>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([userId, bps]) => ({ userId, bps }));
    return splitByBps(amountCents, weights);
  }
  const members = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.status, 'active'))
    .orderBy(asc(users.id));
  return splitEqually(
    amountCents,
    members.map((m) => m.id),
  );
}

async function checkSplits(tx: Tx, splits: Share[], amountCents: number) {
  const bad = () =>
    new Refused(400, 'bad_split', 'Shares must be for people here and add up to the amount.');
  const ids = splits.map((s) => s.userId);
  if (new Set(ids).size !== ids.length) throw bad();
  if (splits.reduce((sum, s) => sum + s.shareCents, 0) !== amountCents) throw bad();
  const known = await tx.select({ id: users.id }).from(users).where(inArray(users.id, ids));
  if (known.length !== ids.length) throw bad();
}

async function splitsFor(tx: Tx, input: EntryInput): Promise<Share[]> {
  if (!SPLIT_KINDS.has(input.kind)) {
    if (input.splits?.length) {
      throw new Refused(400, 'bad_split', 'Money coming in as income is not split.');
    }
    return [];
  }
  if (input.splits) await checkSplits(tx, input.splits, input.amountCents);
  const splits = input.splits ?? (await householdSplit(tx, input.amountCents));
  return splits.filter((s) => s.shareCents > 0);
}

export async function splitsOf(tx: Tx, entryId: string): Promise<Share[]> {
  return tx
    .select({ userId: entrySplits.userId, shareCents: entrySplits.shareCents })
    .from(entrySplits)
    .where(eq(entrySplits.entryId, entryId))
    .orderBy(asc(entrySplits.userId));
}

export const recordedEntry = (row: EntryRow, splits: Share[]): Recorded => ({
  entry_date: row.entryDate,
  account_id: row.accountId,
  amount_cents: row.amountCents,
  kind: row.kind,
  paid_by_user_id: row.paidByUserId,
  reverses_entry_id: row.reversesEntryId,
  replaces_entry_id: row.replacesEntryId,
  payee: row.payee,
  description: row.description,
  category_id: row.categoryId,
  bill_instance_id: row.billInstanceId,
  project_id: row.projectId,
  splits: splits
    .map((s) => ({ user_id: s.userId, share_cents: s.shareCents }))
    .sort((a, b) => a.user_id.localeCompare(b.user_id)) as JsonValue,
});

const describe = (row: EntryRow) =>
  `${formatCents(Math.abs(row.amountCents))}${row.payee ? ` (${row.payee})` : ''} on ${formatDateAU(row.entryDate)}`;

async function insert(tx: Tx, values: typeof financialEntries.$inferInsert, splits: Share[]) {
  const [row] = await tx.insert(financialEntries).values(values).returning();
  if (splits.length > 0) {
    await tx.insert(entrySplits).values(splits.map((s) => ({ ...s, entryId: row!.id })));
  }
  return row!;
}

interface Replacing {
  original: EntryRow;
  before: Recorded;
}

export async function createEntry(
  tx: Tx,
  record: Recorder,
  actor: SignedInUser,
  input: EntryInput,
  replacing?: Replacing,
): Promise<EntryRow> {
  const account = await lockAccount(tx, input.accountId, replacing?.original.accountId);
  // A correction may keep a category that has been archived since.
  if (input.categoryId !== replacing?.original.categoryId) {
    await checkMoneyCategory(tx, input.categoryId);
  }
  // A correction may keep a project that has been archived since.
  if (input.projectId !== replacing?.original.projectId) {
    await checkProjectLink(tx, input.projectId);
  }
  const paidByUserId = await payerFor(tx, account, input.paidByUserId);
  const splits = await splitsFor(tx, input);
  const row = await insert(
    tx,
    {
      entryDate: input.entryDate,
      accountId: account.id,
      amountCents: signed(input),
      kind: input.kind,
      paidByUserId,
      replacesEntryId: replacing?.original.id,
      payee: input.payee,
      description: input.description,
      categoryId: input.categoryId,
      billInstanceId: input.billInstanceId,
      projectId: input.projectId,
      createdBy: actor.id,
      updatedBy: actor.id,
    },
    splits,
  );
  record({
    entity: { type: 'entry', id: row.id },
    scope: replacing ? { type: 'entry', id: replacing.original.id } : null,
    action: replacing ? 'entry.corrected' : 'entry.created',
    summary: replacing
      ? `${actor.displayName} corrected ${describe(replacing.original)} to ${describe(row)}`
      : `${actor.displayName} added ${row.kind.replace('_', ' ')} ${describe(row)}`,
    diff: { before: replacing?.before ?? null, after: recordedEntry(row, splits) },
  });
  await bridgeEntry(tx, record, actor, row, account.type);
  await syncBillInstance(tx, record, actor, row);
  return row;
}

/** Locks an entry so only one reversal can happen, and checks that one may. */
export async function lockForReversal(tx: Tx, entryId: string) {
  const [original] = await tx
    .select()
    .from(financialEntries)
    .where(eq(financialEntries.id, entryId))
    .for('update');
  if (!original) throw new Refused(404, 'not_found', 'No such entry.');
  if (original.kind === 'reversal') {
    throw new Refused(409, 'is_reversal', 'A reversal cannot be reversed. Add the entry again.');
  }
  const [existing] = await tx
    .select({ id: financialEntries.id })
    .from(financialEntries)
    .where(eq(financialEntries.reversesEntryId, original.id));
  if (existing) throw new Refused(409, 'already_reversed', 'That entry was already reversed.');
  return original;
}

/** `original` must come from lockForReversal. */
export async function reverseEntry(
  tx: Tx,
  record: Recorder,
  actor: SignedInUser,
  original: EntryRow,
  reason: string,
): Promise<EntryRow> {
  const splits = await splitsOf(tx, original.id);
  const row = await insert(
    tx,
    {
      entryDate: original.entryDate,
      accountId: original.accountId,
      amountCents: -original.amountCents,
      kind: 'reversal',
      paidByUserId: original.paidByUserId,
      reversesEntryId: original.id,
      payee: original.payee,
      description: reason || `Reversal of ${describe(original)}`,
      categoryId: original.categoryId,
      billInstanceId: original.billInstanceId,
      createdBy: actor.id,
      updatedBy: actor.id,
    },
    splits,
  );
  record({
    entity: { type: 'entry', id: row.id },
    scope: { type: 'entry', id: original.id },
    action: 'entry.reversed',
    summary: `${actor.displayName} reversed ${describe(original)}`,
    diff: { before: null, after: recordedEntry(row, splits) },
  });
  await bridgeEntry(tx, record, actor, row, null);
  await syncBillInstance(tx, record, actor, row);
  return row;
}

/** Closes the gap to a real statement. It is visible, audited, and shared by nobody. */
export async function addAdjustment(
  tx: Tx,
  record: Recorder,
  actor: SignedInUser,
  values: { entryDate: string; accountId: string; amountCents: number; description: string },
): Promise<EntryRow> {
  const row = await insert(
    tx,
    {
      ...values,
      kind: 'adjustment',
      payee: 'Statement adjustment',
      createdBy: actor.id,
      updatedBy: actor.id,
    },
    [],
  );
  record({
    entity: { type: 'entry', id: row.id },
    action: 'entry.created',
    summary: `${actor.displayName} adjusted by ${formatCents(row.amountCents)} to match a statement`,
    diff: { before: null, after: recordedEntry(row, []) },
  });
  return row;
}
