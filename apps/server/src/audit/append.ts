/**
 * The one way to write to the audit log (Audit Log Spec §6). Call it inside the same
 * transaction as the change it describes, so both commit or neither does.
 *
 * Only allow-listed diff fields are stored (see diff-fields.ts). Slice 1 adds
 * verification and exports on top of this.
 */
import { sql } from 'drizzle-orm';
import {
  AUDIT_HASH_VERSION,
  hashAuditPayload,
  toUtcMillis,
  type AuditActor,
  type AuditDiff,
  type AuditPayload,
  type AuditRef,
  type JsonValue,
} from '@hha/shared';
import type { Tx } from '../db/client.js';
import { allowedDiff } from './diff-fields.js';

/** Serialises appenders. Advisory locks need no table privileges, so hha_app can take it. */
export const AUDIT_LOCK_KEY = 7_461_001;

export const SYSTEM_ACTOR: AuditActor = { id: null, username: 'system' };

export interface AuditEventInput {
  actor: AuditActor;
  entity: AuditRef;
  scope?: AuditRef | null;
  action: string;
  summary: string;
  diff: AuditDiff;
  meta?: { [key: string]: JsonValue } | null;
}

export interface AppendedAuditEvent {
  seq: number;
  entryHash: string;
  occurredAt: string;
}

export async function appendAudit(tx: Tx, event: AuditEventInput): Promise<AppendedAuditEvent> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${AUDIT_LOCK_KEY})`);
  // Raw rows come back unparsed through Drizzle, so ask Postgres for plain numbers/strings.
  const [head] = (await tx.execute(
    sql`SELECT seq::text AS seq, entry_hash,
               (extract(epoch FROM occurred_at) * 1000)::bigint::text AS occurred_ms
          FROM audit_head WHERE id = 1`,
  )) as unknown as { seq: string; entry_hash: string; occurred_ms: string | null }[];
  if (!head) throw new Error('audit_head row is missing; has migration 0002 run?');

  // Never go backwards in time, even if the clock was adjusted.
  const lastMs = head.occurred_ms === null ? 0 : Number(head.occurred_ms);
  const now = new Date(Math.max(Date.now(), lastMs));

  const payload: AuditPayload = {
    v: AUDIT_HASH_VERSION,
    seq: Number(head.seq) + 1,
    occurred_at: toUtcMillis(now),
    actor: event.actor,
    entity: event.entity,
    scope: event.scope ?? null,
    action: event.action,
    summary: event.summary,
    diff: allowedDiff(event.entity.type, event.diff),
    meta: event.meta ?? null,
    prev_hash: head.entry_hash,
  };
  const { canonical, entry_hash } = await hashAuditPayload(payload);

  await tx.execute(sql`
    INSERT INTO audit_log (
      seq, occurred_at, actor_user_id, actor_username, entity_type, entity_id,
      scope_type, scope_id, action, summary, diff, meta, prev_hash, entry_hash, canonical, hash_version
    ) VALUES (
      ${payload.seq}, ${payload.occurred_at}::timestamptz, ${payload.actor.id}::uuid, ${payload.actor.username},
      ${payload.entity.type}, ${payload.entity.id}, ${payload.scope?.type ?? null}, ${payload.scope?.id ?? null},
      ${payload.action}, ${payload.summary}, ${JSON.stringify(payload.diff)}::jsonb,
      ${payload.meta === null ? null : JSON.stringify(payload.meta)}::jsonb,
      ${payload.prev_hash}, ${entry_hash}, ${canonical}, ${AUDIT_HASH_VERSION}
    )`);

  return { seq: payload.seq, entryHash: entry_hash, occurredAt: payload.occurred_at };
}
