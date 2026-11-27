/** Keeping each due date's status in step with the payments made against it. */
import { eq, sql } from 'drizzle-orm';
import type { SignedInUser } from '../auth/sessions.js';
import type { Tx } from '../db/client.js';
import type { Recorder } from '../db/ledger-tx.js';
import { billInstances, financialEntries } from '../db/schema.js';

export type InstanceRow = typeof billInstances.$inferSelect;

/**
 * Locks a due date so payments against it happen one at a time. "No key update" still lets
 * other transactions point new entries at the row, so two reversals cannot deadlock.
 */
export async function lockInstance(tx: Tx, id: string): Promise<InstanceRow | undefined> {
  const [row] = await tx
    .select()
    .from(billInstances)
    .where(eq(billInstances.id, id))
    .for('no key update');
  return row;
}

/** Money paid against a due date, net of reversals. */
export async function paidCents(tx: Tx, instanceId: string): Promise<number> {
  const [row] = await tx
    .select({ paid: sql<string>`coalesce(-sum(${financialEntries.amountCents}), 0)` })
    .from(financialEntries)
    .where(eq(financialEntries.billInstanceId, instanceId));
  return Number(row!.paid);
}

export function statusFor(paid: number, due: number, current: string): string {
  if (paid >= due) return 'paid';
  if (paid > 0) return 'part_paid';
  return current === 'skipped' ? 'skipped' : 'upcoming';
}

/** Call after writing an entry that pays a bill, or reverses such a payment. */
export async function syncBillInstance(
  tx: Tx,
  record: Recorder,
  actor: SignedInUser,
  entry: typeof financialEntries.$inferSelect,
): Promise<void> {
  if (!entry.billInstanceId) return;
  const instance = (await lockInstance(tx, entry.billInstanceId))!;
  const paid = await paidCents(tx, instance.id);
  const status = statusFor(paid, instance.amountDueCents, instance.status);
  await tx
    .update(billInstances)
    .set({ status, skipReason: null, updatedAt: new Date(), updatedBy: actor.id })
    .where(eq(billInstances.id, instance.id));
  // An entry of money out lowers its own amount below zero, so this was the total before it.
  const before = paid + entry.amountCents;
  const paying = entry.amountCents < 0;
  record({
    entity: { type: 'bill_instance', id: instance.id },
    scope: { type: 'bill', id: instance.billId },
    action: paying ? 'bill_instance.paid' : 'bill_instance.payment_reversed',
    summary: `${actor.displayName} ${paying ? 'paid' : 'reversed a payment of'} the bill due ${instance.dueDate}`,
    diff: {
      before: { status: instance.status, paid_cents: before },
      after: { status, paid_cents: paid },
    },
  });
}
