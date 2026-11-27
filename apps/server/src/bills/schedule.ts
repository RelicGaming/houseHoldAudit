/**
 * Adds the dates bills fall due as they come into view. Runs at startup, nightly, and when a
 * bill is added or switched back on. A date is only ever added once.
 */
import { and, eq } from 'drizzle-orm';
import { dueDates, type Frequency } from '@hha/shared';
import { SYSTEM_ACTOR } from '../audit/append.js';
import type { Db, Tx } from '../db/client.js';
import { recordedTransaction, type Recorder } from '../db/ledger-tx.js';
import { billInstances, bills } from '../db/schema.js';

/** How far ahead dates are listed. */
const AHEAD_DAYS = 60;

export async function addDueDates(
  tx: Tx,
  record: Recorder,
  today: string,
  options: { billId?: string; userId?: string | null } = {},
): Promise<number> {
  const due = await tx
    .select()
    .from(bills)
    .where(and(eq(bills.active, true), options.billId ? eq(bills.id, options.billId) : undefined))
    .orderBy(bills.id);
  const added: { bill_id: string; due_date: string }[] = [];
  for (const bill of due) {
    const dates = dueDates({
      anchor: bill.anchorDate,
      frequency: bill.frequency as Frequency,
      today,
      aheadDays: AHEAD_DAYS,
    });
    const rows = await tx
      .insert(billInstances)
      .values(
        dates.map((dueDate) => ({
          billId: bill.id,
          dueDate,
          amountDueCents: bill.expectedAmountCents,
          createdBy: options.userId,
          updatedBy: options.userId,
        })),
      )
      .onConflictDoNothing()
      .returning({ billId: billInstances.billId, dueDate: billInstances.dueDate });
    added.push(...rows.map((r) => ({ bill_id: r.billId, due_date: r.dueDate })));
  }
  if (added.length > 0) {
    record({
      entity: { type: 'bill_schedule', id: today },
      action: 'system.bill_instances_generated',
      summary: `${added.length} bill ${added.length === 1 ? 'date' : 'dates'} added`,
      diff: { before: null, after: { instances: added } },
    });
  }
  return added.length;
}

export const runBillSchedule = (db: Db, today: string): Promise<number> =>
  recordedTransaction(db, SYSTEM_ACTOR, (tx, record) => addDueDates(tx, record, today));
