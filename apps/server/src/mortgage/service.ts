/**
 * The only code that writes to the loan and offset ledger (ADR-004). Two-sided movements
 * (a repayment out of the offset, a redraw into it) are rows that share a transfer group
 * and are reversed and corrected together.
 */
import { randomUUID } from 'node:crypto';
import { asc, eq, inArray } from 'drizzle-orm';
import { formatCents, formatDateAU } from '@hha/shared';
import type { Recorded } from '../audit/changes.js';
import type { SignedInUser } from '../auth/sessions.js';
import type { Tx } from '../db/client.js';
import type { Recorder } from '../db/ledger-tx.js';
import { accounts, financialEntries, mortgageOffsetEntries, users } from '../db/schema.js';
import { Refused } from '../http/errors.js';

export type MovementRow = typeof mortgageOffsetEntries.$inferSelect;
type NewMovement = Omit<typeof mortgageOffsetEntries.$inferInsert, 'createdBy' | 'updatedBy'>;
type EntryRow = typeof financialEntries.$inferSelect;
const table = mortgageOffsetEntries;

export const recordedMovement = (row: MovementRow): Recorded => ({
  entry_date: row.entryDate,
  account_id: row.accountId,
  amount_cents: row.amountCents,
  kind: row.kind,
  transfer_group_id: row.transferGroupId,
  principal_cents: row.principalCents,
  interest_cents: row.interestCents,
  paid_by_user_id: row.paidByUserId,
  financial_entry_id: row.financialEntryId,
  reverses_entry_id: row.reversesEntryId,
  replaces_entry_id: row.replacesEntryId,
  description: row.description,
});

const describe = (row: MovementRow) =>
  `${row.kind.replaceAll('_', ' ')} of ${formatCents(Math.abs(row.amountCents))} on ${formatDateAU(row.entryDate)}`;

async function write(
  tx: Tx,
  record: Recorder,
  actor: SignedInUser,
  values: NewMovement,
  verb: 'created' | 'reversed' | 'corrected',
  scope: { type: string; id: string } | null,
  before: Recorded | null = null,
): Promise<MovementRow> {
  const [row] = await tx
    .insert(table)
    .values({ ...values, createdBy: actor.id, updatedBy: actor.id })
    .returning();
  const did = { created: 'recorded', reversed: 'reversed', corrected: 'corrected to' }[verb];
  record({
    entity: { type: 'mortgage_entry', id: row!.id },
    scope,
    action: `mortgage_entry.${verb}`,
    summary: `${actor.displayName} ${did} ${verb === 'reversed' ? 'a movement: ' : 'a '}${describe(row!)}`,
    diff: { before, after: recordedMovement(row!) },
  });
  return row!;
}

/** An account of one of these types that can still take movements. */
export async function movementAccount(
  tx: Tx,
  accountId: string,
  types: readonly string[],
  keeping = false,
) {
  const [account] = await tx.select().from(accounts).where(eq(accounts.id, accountId)).for('share');
  if (!account || !types.includes(account.type) || (account.archivedAt && !keeping)) {
    throw new Refused(400, 'wrong_account', `Choose ${types.join(' or ')} account that is in use.`);
  }
  return account;
}

export async function checkDepositor(tx: Tx, userId: string | null | undefined) {
  if (!userId) return;
  const [person] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId));
  if (!person) throw new Refused(400, 'unknown_payer', 'That person is not in the household.');
}

export type Leg = Pick<
  NewMovement,
  'accountId' | 'amountCents' | 'kind' | 'principalCents' | 'interestCents' | 'paidByUserId'
>;

/** Writes one movement of one or two legs. */
export async function addMovement(
  tx: Tx,
  record: Recorder,
  actor: SignedInUser,
  shared: { entryDate: string; description: string },
  legs: Leg[],
): Promise<MovementRow[]> {
  const transferGroupId = legs.length > 1 ? randomUUID() : null;
  const rows = [];
  for (const leg of legs) {
    rows.push(
      await write(
        tx,
        record,
        actor,
        // Only these two come from `shared`, which is often a whole request body.
        { entryDate: shared.entryDate, description: shared.description, ...leg, transferGroupId },
        'created',
        null,
      ),
    );
  }
  return rows;
}

/** All the legs of the movement `id` belongs to, locked, and checked that they may be reversed. */
export async function lockMovement(tx: Tx, id: string): Promise<MovementRow[]> {
  const [row] = await tx.select().from(table).where(eq(table.id, id));
  if (!row) throw new Refused(404, 'not_found', 'No such movement.');
  if (row.financialEntryId) {
    throw new Refused(409, 'from_an_expense', 'Reverse or correct the expense instead.');
  }
  if (row.kind === 'reversal') {
    throw new Refused(409, 'is_reversal', 'A reversal cannot be reversed. Record it again.');
  }
  const legs = await tx
    .select()
    .from(table)
    .where(
      row.transferGroupId ? eq(table.transferGroupId, row.transferGroupId) : eq(table.id, row.id),
    )
    .orderBy(asc(table.id))
    .for('update');
  const undone = await tx
    .select({ id: table.id })
    .from(table)
    .where(
      inArray(
        table.reversesEntryId,
        legs.map((l) => l.id),
      ),
    );
  if (undone.length > 0) {
    throw new Refused(409, 'already_reversed', 'That movement was already reversed.');
  }
  return legs;
}

const opposite = (row: MovementRow, description: string): NewMovement => ({
  entryDate: row.entryDate,
  accountId: row.accountId,
  amountCents: -row.amountCents,
  kind: 'reversal',
  paidByUserId: row.paidByUserId,
  reversesEntryId: row.id,
  description,
});

/** `legs` must come from lockMovement. */
export async function reverseMovement(
  tx: Tx,
  record: Recorder,
  actor: SignedInUser,
  legs: MovementRow[],
  reason: string,
): Promise<MovementRow[]> {
  const transferGroupId = legs.length > 1 ? randomUUID() : null;
  const rows = [];
  for (const leg of legs) {
    const values = {
      ...opposite(leg, reason || `Reversal of ${describe(leg)}`),
      transferGroupId,
    };
    const scope = { type: 'mortgage_entry', id: leg.id };
    rows.push(await write(tx, record, actor, values, 'reversed', scope));
  }
  return rows;
}

export interface Correction {
  entryDate: string;
  amountCents: number;
  description: string;
  principalCents?: number | null;
  interestCents?: number | null;
  paidByUserId?: string | null;
}

/** The same legs again with the right date and amount. Call after reverseMovement. */
export async function replaceMovement(
  tx: Tx,
  record: Recorder,
  actor: SignedInUser,
  legs: MovementRow[],
  correction: Correction,
): Promise<MovementRow[]> {
  const transferGroupId = legs.length > 1 ? randomUUID() : null;
  const rows = [];
  for (const leg of legs) {
    // The principal and interest split belongs on the loan's side of a repayment.
    const { type } = await movementAccount(tx, leg.accountId, ['loan', 'offset'], true);
    const values: NewMovement = {
      entryDate: correction.entryDate,
      description: correction.description,
      accountId: leg.accountId,
      kind: leg.kind,
      amountCents: Math.sign(leg.amountCents) * correction.amountCents,
      transferGroupId,
      principalCents: type === 'loan' ? (correction.principalCents ?? null) : null,
      interestCents: type === 'loan' ? (correction.interestCents ?? null) : null,
      paidByUserId: correction.paidByUserId ?? null,
      replacesEntryId: leg.id,
    };
    const scope = { type: 'mortgage_entry', id: leg.id };
    rows.push(await write(tx, record, actor, values, 'corrected', scope, recordedMovement(leg)));
  }
  return rows;
}

const bridgeOf = async (tx: Tx, entryId: string) => {
  const [row] = await tx.select().from(table).where(eq(table.financialEntryId, entryId));
  return row;
};

/**
 * The bridge (decision D2): whatever happens on an offset account in the expense ledger is
 * mirrored here, in the same transaction, so the offset balance comes from one table.
 */
export async function bridgeEntry(
  tx: Tx,
  record: Recorder,
  actor: SignedInUser,
  entry: EntryRow,
  accountType: string | null,
): Promise<void> {
  const scope = { type: 'entry', id: entry.id };
  if (entry.reversesEntryId) {
    const mirrored = await bridgeOf(tx, entry.reversesEntryId);
    if (!mirrored) return;
    const values = { ...opposite(mirrored, entry.description), financialEntryId: entry.id };
    await write(tx, record, actor, values, 'reversed', scope);
    return;
  }
  if (accountType !== 'offset') return;
  const replaced = entry.replacesEntryId ? await bridgeOf(tx, entry.replacesEntryId) : undefined;
  const values: NewMovement = {
    entryDate: entry.entryDate,
    accountId: entry.accountId,
    amountCents: entry.amountCents,
    kind: entry.amountCents < 0 ? 'offset_withdrawal' : 'offset_deposit',
    financialEntryId: entry.id,
    replacesEntryId: replaced?.id,
    description: entry.payee,
  };
  await write(
    tx,
    record,
    actor,
    values,
    replaced ? 'corrected' : 'created',
    scope,
    replaced ? recordedMovement(replaced) : null,
  );
}
