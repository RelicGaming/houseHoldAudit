/** Entries as the API shows them, with their splits and what has happened to each since. */
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gte,
  ilike,
  inArray,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { filesOf } from '../attachments/service.js';
import type { Db } from '../db/client.js';
import { entryNoteCounts, noteCounts, NONE } from '../notes/counts.js';
import { entrySplits, financialEntries } from '../db/schema.js';
import { dateField } from '../http/fields.js';

export const KINDS = [
  'expense',
  'bill_payment',
  'income',
  'refund',
  'adjustment',
  'reversal',
] as const;

export const entrySchema = z.object({
  id: z.string(),
  entryDate: z.string(),
  accountId: z.string(),
  amountCents: z.number(),
  kind: z.enum(KINDS),
  paidByUserId: z.string().nullable(),
  payee: z.string(),
  description: z.string(),
  categoryId: z.string().nullable(),
  billInstanceId: z.string().nullable(),
  projectId: z.string().nullable(),
  reversesEntryId: z.string().nullable(),
  replacesEntryId: z.string().nullable(),
  reversedByEntryId: z.string().nullable(),
  replacedByEntryId: z.string().nullable(),
  splits: z.array(z.object({ userId: z.string(), shareCents: z.number() })),
  notes: noteCounts,
  attachments: z.array(
    z.object({
      id: z.string(),
      linkId: z.string(),
      name: z.string(),
      mimeType: z.string(),
      sizeBytes: z.number(),
    }),
  ),
});
export type EntryView = z.infer<typeof entrySchema>;

export const entryQuery = z.object({
  accountId: z.uuid().optional(),
  categoryId: z.uuid().optional(),
  projectId: z.uuid().optional(),
  kind: z.enum(KINDS).optional(),
  from: dateField.optional(),
  to: dateField.optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  /** The `nextCursor` of the page before. */
  cursor: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}_[0-9a-f-]{36}$/)
    .optional(),
});
type Query = z.infer<typeof entryQuery>;

const reversal = alias(financialEntries, 'reversal');
const replacement = alias(financialEntries, 'replacement');
const entries = financialEntries;
/** A reversal belongs to whatever project the entry it undoes is linked to. */
const projectOf = sql<string | null>`CASE WHEN ${entries.reversesEntryId} IS NULL
  THEN ${entries.projectId}
  ELSE (SELECT o.project_id FROM financial_entries o WHERE o.id = ${entries.reversesEntryId})
  END`;

function conditions(query: Partial<Query>) {
  const like = query.q ? `%${query.q.replace(/[\\%_]/g, '\\$&')}%` : null;
  const [afterDate, afterId] = query.cursor?.split('_') ?? [];
  return and(
    query.accountId ? eq(entries.accountId, query.accountId) : undefined,
    query.categoryId ? eq(entries.categoryId, query.categoryId) : undefined,
    query.kind ? eq(entries.kind, query.kind) : undefined,
    query.projectId ? sql`${projectOf} = ${query.projectId}::uuid` : undefined,
    query.from ? gte(entries.entryDate, query.from) : undefined,
    query.to ? lte(entries.entryDate, query.to) : undefined,
    like ? or(ilike(entries.payee, like), ilike(entries.description, like)) : undefined,
    afterDate
      ? sql`(${entries.entryDate}, ${entries.id}) < (${afterDate}::date, ${afterId}::uuid)`
      : undefined,
  );
}

async function select(db: Db, where: ReturnType<typeof and>, limit: number): Promise<EntryView[]> {
  const rows = await db
    .select({
      ...getTableColumns(entries),
      projectId: projectOf,
      reversedByEntryId: reversal.id,
      replacedByEntryId: replacement.id,
    })
    .from(entries)
    .leftJoin(reversal, eq(reversal.reversesEntryId, entries.id))
    .leftJoin(replacement, eq(replacement.replacesEntryId, entries.id))
    .where(where)
    .orderBy(desc(entries.entryDate), desc(entries.id))
    .limit(limit);
  if (rows.length === 0) return [];
  const splits = await db
    .select()
    .from(entrySplits)
    .where(
      inArray(
        entrySplits.entryId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(asc(entrySplits.userId));
  const files = await filesOf(
    db,
    rows.map((r) => r.id),
  );
  const noted = await entryNoteCounts(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((row) => ({
    notes: noted.get(row.id) ?? NONE,
    ...row,
    kind: row.kind as EntryView['kind'],
    splits: splits
      .filter((s) => s.entryId === row.id)
      .map(({ userId, shareCents }) => ({ userId, shareCents })),
    attachments: files
      .filter((f) => f.entryId === row.id)
      .map(({ file, linkId }) => ({
        id: file.id,
        linkId,
        name: file.originalName,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
      })),
  }));
}

export async function listEntries(db: Db, query: Query) {
  // One more than asked for says whether there is another page.
  const found = await select(db, conditions(query), query.limit + 1);
  const page = found.slice(0, query.limit);
  const last = page.at(-1);
  return {
    entries: page,
    nextCursor: found.length > page.length && last ? `${last.entryDate}_${last.id}` : null,
  };
}

export async function readEntry(db: Db, id: string): Promise<EntryView> {
  const [entry] = await select(db, eq(entries.id, id), 1);
  return entry!;
}
