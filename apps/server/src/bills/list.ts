/** Bill due dates as they are shown: what has been paid on each, and whether it is late. */
import { and, asc, eq, gte, inArray, lte, not, sql } from 'drizzle-orm';
import { z } from 'zod';
import { addDays } from '@hha/shared';
import type { Db } from '../db/client.js';
import { billInstances, bills } from '../db/schema.js';

export const instanceSchema = z.object({
  id: z.string(),
  billId: z.string(),
  name: z.string(),
  dueDate: z.string(),
  amountDueCents: z.number(),
  paidCents: z.number(),
  status: z.enum(['upcoming', 'part_paid', 'paid', 'skipped']),
  skipReason: z.string().nullable(),
  overdue: z.boolean(),
  dueSoon: z.boolean(),
});

const OPEN = ['upcoming', 'part_paid'];

export async function listInstances(
  db: Db,
  now: string,
  options: {
    id?: string;
    status?: 'open' | 'paid' | 'skipped' | 'all';
    from?: string;
    to?: string;
  } = {},
) {
  const { id, status = 'all', from, to } = options;
  const rows = await db
    .select({
      instance: billInstances,
      bill: bills,
      paid: sql<string>`(SELECT coalesce(-sum(amount_cents), 0) FROM financial_entries
                            WHERE bill_instance_id = ${billInstances.id})`,
    })
    .from(billInstances)
    .innerJoin(bills, eq(bills.id, billInstances.billId))
    .where(
      and(
        id ? eq(billInstances.id, id) : undefined,
        status === 'open' ? inArray(billInstances.status, OPEN) : undefined,
        status === 'paid' || status === 'skipped' ? eq(billInstances.status, status) : undefined,
        from ? gte(billInstances.dueDate, from) : undefined,
        to ? lte(billInstances.dueDate, to) : undefined,
        // A switched-off bill still owes what already fell due, but nothing to come.
        not(
          and(
            eq(bills.active, false),
            eq(billInstances.status, 'upcoming'),
            gte(billInstances.dueDate, now),
          )!,
        ),
      ),
    )
    .orderBy(asc(billInstances.dueDate), asc(billInstances.id));
  return rows.map(({ instance, bill, paid }) => {
    const open = OPEN.includes(instance.status);
    const overdue = open && instance.dueDate < now;
    return {
      id: instance.id,
      billId: instance.billId,
      name: bill.name,
      dueDate: instance.dueDate,
      amountDueCents: instance.amountDueCents,
      paidCents: Number(paid),
      status: instance.status as z.infer<typeof instanceSchema>['status'],
      skipReason: instance.skipReason,
      overdue,
      dueSoon: open && !overdue && instance.dueDate <= addDays(now, bill.remindDaysBefore),
    };
  });
}
