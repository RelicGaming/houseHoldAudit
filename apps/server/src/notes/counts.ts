/** How many notes sit behind each row, so a question is not missed for want of opening it. */
import { and, isNull, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { notes } from '../db/schema.js';

export const noteCounts = z.object({ total: z.number(), open: z.number() });
export type NoteCounts = z.infer<typeof noteCounts>;

export const NONE: NoteCounts = { total: 0, open: 0 };

interface Row {
  id: string;
  total: number;
  open: number;
}

const byId = (rows: Row[]) =>
  new Map<string, NoteCounts>(rows.map((r) => [r.id, { total: r.total, open: r.open }]));

/** An entry's count includes the notes on the entries it is a correction of. */
export async function entryNoteCounts(db: Db, entryIds: string[]) {
  if (entryIds.length === 0) return byId([]);
  const ids = sql.join(
    entryIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const rows = (await db.execute(sql`
    WITH RECURSIVE chain AS (
      SELECT id AS root, id, replaces_entry_id FROM financial_entries WHERE id IN (${ids})
      UNION ALL
      SELECT c.root, f.id, f.replaces_entry_id
        FROM financial_entries f JOIN chain c ON f.id = c.replaces_entry_id
    )
    SELECT c.root AS id,
           count(*)::int AS total,
           count(*) FILTER (WHERE n.resolution = 'open')::int AS open
      FROM chain c
      JOIN notes n ON n.financial_entry_id = c.id AND n.retracted_at IS NULL
     GROUP BY c.root`)) as unknown as Row[];
  return byId(rows);
}

export async function billNoteCounts(db: Db, billIds: string[]) {
  if (billIds.length === 0) return byId([]);
  const rows = await db
    .select({
      id: sql<string>`${notes.billId}`,
      total: sql<number>`count(*)::int`,
      open: sql<number>`count(*) FILTER (WHERE ${notes.resolution} = 'open')::int`,
    })
    .from(notes)
    .where(and(inArray(notes.billId, billIds), isNull(notes.retractedAt)))
    .groupBy(notes.billId);
  return byId(rows);
}
