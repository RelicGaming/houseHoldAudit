/** Reading the audit log back: for the list, for downloads and for verification. */
import { and, asc, desc, eq, lt, or, sql, type SQL } from 'drizzle-orm';
import {
  verifyAuditChain,
  type AuditDiff,
  type AuditFilter,
  type AuditPayload,
  type AuditRef,
  type ChainHead,
  type ExportedAuditEvent,
  type ExportReport,
} from '@hha/shared';
import type { Db, Tx } from '../db/client.js';
import { auditHead, auditLog } from '../db/schema.js';

export interface ReadOptions {
  filter?: AuditFilter;
  /** The record whose history is wanted: entries about it, or about things inside it. */
  historyOf?: AuditRef;
  /** Only entries older than this one. */
  before?: number;
  newestFirst?: boolean;
  limit?: number;
  /** For date filters. */
  timeZone?: string;
}

/** `type` or `type:id`. */
function entityCondition(entity: string): SQL {
  const [type, ...rest] = entity.split(':');
  const id = rest.join(':');
  return and(eq(auditLog.entityType, type!), id ? eq(auditLog.entityId, id) : undefined)!;
}

function conditions(options: ReadOptions): (SQL | undefined)[] {
  const { filter = {}, historyOf, before, timeZone = 'UTC' } = options;
  const day = sql`(${auditLog.occurredAt} AT TIME ZONE ${timeZone})::date`;
  return [
    filter.from ? sql`${day} >= ${filter.from}::date` : undefined,
    filter.to ? sql`${day} <= ${filter.to}::date` : undefined,
    filter.actor ? sql`lower(${auditLog.actorUsername}) = lower(${filter.actor})` : undefined,
    filter.entity ? entityCondition(filter.entity) : undefined,
    filter.action ? eq(auditLog.action, filter.action) : undefined,
    historyOf
      ? or(
          and(eq(auditLog.entityType, historyOf.type), eq(auditLog.entityId, historyOf.id)),
          and(eq(auditLog.scopeType, historyOf.type), eq(auditLog.scopeId, historyOf.id)),
        )
      : undefined,
    before ? lt(auditLog.seq, before) : undefined,
  ];
}

/** Entries as they are exported, built from the stored columns so edits to them show up. */
export async function readEvents(
  db: Db | Tx,
  options: ReadOptions = {},
): Promise<ExportedAuditEvent[]> {
  const query = db
    .select({
      row: auditLog,
      occurredAt: sql<string>`to_char(${auditLog.occurredAt} AT TIME ZONE 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
    })
    .from(auditLog)
    .where(and(...conditions(options)))
    .orderBy(options.newestFirst ? desc(auditLog.seq) : asc(auditLog.seq))
    .$dynamic();
  const rows = await (options.limit ? query.limit(options.limit) : query);
  return rows.map(({ row, occurredAt }) => ({
    v: row.hashVersion as AuditPayload['v'],
    seq: row.seq,
    occurred_at: occurredAt,
    actor: { id: row.actorUserId, username: row.actorUsername },
    entity: { type: row.entityType, id: row.entityId },
    scope: row.scopeType === null ? null : { type: row.scopeType, id: row.scopeId! },
    action: row.action,
    summary: row.summary,
    diff: row.diff as AuditDiff,
    meta: (row.meta ?? null) as AuditPayload['meta'],
    prev_hash: row.prevHash,
    canonical: row.canonical,
    entry_hash: row.entryHash,
  }));
}

export async function readHead(db: Db | Tx): Promise<ChainHead> {
  const [head] = await db
    .select({ seq: auditHead.seq, entry_hash: auditHead.entryHash })
    .from(auditHead);
  return head!;
}

/** Re-hashes the whole stored chain and compares it with the recorded head. */
export function checkStoredChain(db: Db) {
  return db.transaction(
    async (tx) => {
      const events = await readEvents(tx);
      const expectedHead = await readHead(tx);
      const result = await verifyAuditChain(events, { complete: true, expectedHead });
      return { ...result, events };
    },
    // One snapshot, so entries added meanwhile cannot look like a mismatch.
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

/** The stored chain as a verifier report, for `verify-audit --db`. */
export async function databaseReport(db: Db): Promise<ExportReport> {
  const { ok, checked, head, problems } = await checkStoredChain(db);
  return { ok, format: 'database', checked, complete: true, head, problems, warnings: [] };
}
