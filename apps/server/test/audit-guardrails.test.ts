import { cpSync, mkdtempSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  canonicalize,
  sha256Hex,
  verifyAuditChain,
  type AuditPayload,
  type ExportedAuditEvent,
} from '@hha/shared';
import { appendAudit, SYSTEM_ACTOR } from '../src/audit/append.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDb, createSql, type Sql } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import { findMigrationsDir, migrate } from '../src/migrate.js';
import { seed } from '../src/seed.js';
import { createTestDb, hasTestDb, type TestDb } from './helpers/test-db.js';
import { getTableColumns, getTableName } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';

interface AuditRow {
  seq: string;
  occurred_iso: string;
  actor_user_id: string | null;
  actor_username: string;
  entity_type: string;
  entity_id: string;
  scope_type: string | null;
  scope_id: string | null;
  action: string;
  summary: string;
  diff: AuditPayload['diff'];
  meta: AuditPayload['meta'];
  prev_hash: string;
  entry_hash: string;
  canonical: string;
  hash_version: number;
}

/** Loads the log as export-shaped events and runs the shared verifier over it. */
async function verifyChain(sql: Sql): Promise<{ count: number }> {
  const rows = await sql<AuditRow[]>`
    SELECT *, to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS occurred_iso
      FROM audit_log ORDER BY seq`;
  const events: ExportedAuditEvent[] = rows.map((r) => ({
    v: 1,
    seq: Number(r.seq),
    occurred_at: r.occurred_iso,
    actor: { id: r.actor_user_id, username: r.actor_username },
    entity: { type: r.entity_type, id: r.entity_id },
    scope: r.scope_type ? { type: r.scope_type, id: r.scope_id! } : null,
    action: r.action,
    summary: r.summary,
    diff: r.diff,
    meta: r.meta,
    prev_hash: r.prev_hash,
    canonical: r.canonical,
    entry_hash: r.entry_hash,
  }));
  const [head] = await sql<
    { seq: string; entry_hash: string }[]
  >`SELECT seq, entry_hash FROM audit_head`;
  const result = await verifyAuditChain(events, {
    expectedHead: { seq: Number(head!.seq), entry_hash: head!.entry_hash },
  });
  expect(result.problems).toEqual([]);
  expect(result.fromGenesis || events.length === 0).toBe(true);
  expect(Number(head!.seq)).toBe(events.length);
  return { count: result.checked };
}

describe.skipIf(!hasTestDb)('database guardrails (Postgres)', () => {
  let t: TestDb;
  let appSql: Sql;
  let superSql: Sql;

  beforeAll(async () => {
    t = await createTestDb();
    appSql = createSql(t.app, { max: 20 });
    superSql = createSql(t.superuser, { max: 1 });
  });

  afterAll(async () => {
    await appSql?.end({ timeout: 5 });
    await superSql?.end({ timeout: 5 });
    await t?.drop();
  });

  describe('migrations', () => {
    it('are a no-op when run again', async () => {
      const again = await migrate(t.owner, undefined, () => {});
      expect(again.applied).toEqual([]);
      expect(again.alreadyApplied.length).toBeGreaterThanOrEqual(2);
    });

    it('refuse to run if an applied migration file was edited', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'hha-mig-'));
      try {
        cpSync(findMigrationsDir(), dir, { recursive: true });
        appendFileSync(join(dir, '0001_identity.sql'), '\n-- sneaky edit\n');
        await expect(migrate(t.owner, dir, () => {})).rejects.toThrow(
          /changed after it was applied/,
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('match the Drizzle schema column for column', async () => {
      const tables = Object.values(schema) as PgTable[];
      for (const table of tables) {
        const name = getTableName(table);
        const rows = await appSql<{ column_name: string }[]>`
          SELECT column_name FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = ${name}`;
        const dbCols = rows.map((r) => r.column_name).sort();
        const drizzleCols = Object.values(getTableColumns(table))
          .map((c) => c.name)
          .sort();
        expect(drizzleCols, `columns of ${name}`).toEqual(dbCols);
      }
    });
  });

  describe('seed and chain', () => {
    it('seeds through the audit log and the chain verifies', async () => {
      const result = await seed(createDb(appSql));
      expect(result?.credentials).toHaveLength(3);
      const { count } = await verifyChain(appSql);
      expect(count).toBe(5); // chain_initialized, household.created, 3 × user.created
      const [first] = await appSql<
        { action: string }[]
      >`SELECT action FROM audit_log WHERE seq = 1`;
      expect(first!.action).toBe('system.chain_initialized');
      const leaked = await appSql`SELECT 1 FROM audit_log WHERE canonical LIKE '%argon2%'`;
      expect(leaked).toHaveLength(0);
    });

    it('a second seed does nothing', async () => {
      expect(await seed(createDb(appSql))).toBeNull();
    });

    it('stays gapless and valid under 50 concurrent appends', async () => {
      const db = createDb(appSql);
      await Promise.all(
        Array.from({ length: 50 }, (_, i) =>
          db.transaction((tx) =>
            appendAudit(tx, {
              actor: SYSTEM_ACTOR,
              entity: { type: 'user', id: String(i) },
              action: 'test.concurrent',
              summary: `concurrent append ${i}`,
              diff: { before: null, after: { display_name: `Member ${i}` } },
            }),
          ),
        ),
      );
      const { count } = await verifyChain(appSql);
      expect(count).toBe(55);
    });

    it('rolls the audit entry back with a failed change', async () => {
      const db = createDb(appSql);
      const before = await verifyChain(appSql);
      await expect(
        db.transaction(async (tx) => {
          await appendAudit(tx, {
            actor: SYSTEM_ACTOR,
            entity: { type: 'user', id: 'rollback' },
            action: 'test.rollback',
            summary: 'should disappear',
            diff: { before: null, after: null },
          });
          throw new Error('change failed');
        }),
      ).rejects.toThrow('change failed');
      expect((await verifyChain(appSql)).count).toBe(before.count);
    });

    it('leaves fields that are not on the allow-list out of the stored entry', async () => {
      const db = createDb(appSql);
      const { seq } = await db.transaction((tx) =>
        appendAudit(tx, {
          actor: SYSTEM_ACTOR,
          entity: { type: 'user', id: 'secretive' },
          action: 'user.updated',
          summary: 'secrets passed by mistake',
          diff: {
            before: { display_name: 'Sam', password_hash: '$argon2id$old' },
            after: { display_name: 'Samuel', totp_secret_enc: 'sealed-secret' },
          },
        }),
      );
      const [row] = await appSql<{ diff: unknown; canonical: string }[]>`
        SELECT diff, canonical FROM audit_log WHERE seq = ${seq}`;
      expect(row!.diff).toEqual({
        before: { display_name: 'Sam' },
        after: { display_name: 'Samuel' },
      });
      expect(row!.canonical).not.toMatch(/argon2|sealed-secret/);
      await verifyChain(appSql);
    });

    it('refuses an entity type that has no allow-list', async () => {
      const db = createDb(appSql);
      const before = await verifyChain(appSql);
      await expect(
        db.transaction((tx) =>
          appendAudit(tx, {
            actor: SYSTEM_ACTOR,
            entity: { type: 'mystery', id: '1' },
            action: 'mystery.created',
            summary: 'nobody declared what this may record',
            diff: { before: null, after: { anything: 'at all' } },
          }),
        ),
      ).rejects.toThrow('no diff allow-list for entity type "mystery"');
      expect((await verifyChain(appSql)).count).toBe(before.count);
    });
  });

  describe('the app role cannot rewrite history', () => {
    it.each([
      ['UPDATE audit_log', `UPDATE audit_log SET summary = 'edited' WHERE seq = 1`],
      ['DELETE audit_log', `DELETE FROM audit_log WHERE seq = 1`],
      ['TRUNCATE audit_log', `TRUNCATE audit_log`],
      ['ALTER TABLE', `ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_update`],
      ['DROP TABLE', `DROP TABLE audit_log`],
      ['UPDATE audit_head', `UPDATE audit_head SET seq = 0`],
      ['DELETE users', `DELETE FROM users`],
      ['CREATE TABLE', `CREATE TABLE sneaky (id int)`],
    ])('%s is refused', async (_label, statement) => {
      await expect(appSql.unsafe(statement)).rejects.toThrow();
    });

    it('even the superuser is stopped by the append-only triggers', async () => {
      await expect(
        superSql.unsafe(`UPDATE audit_log SET summary = 'edited' WHERE seq = 1`),
      ).rejects.toThrow(/append-only/);
      await expect(superSql.unsafe(`DELETE FROM audit_log WHERE seq = 1`)).rejects.toThrow(
        /append-only/,
      );
      await expect(superSql.unsafe(`TRUNCATE audit_log`)).rejects.toThrow(/append-only/);
    });
  });

  describe('the insert trigger rejects bad links', () => {
    async function nextPayload(overrides: Partial<AuditPayload> = {}) {
      const [head] = await appSql<
        { seq: string; entry_hash: string }[]
      >`SELECT seq, entry_hash FROM audit_head`;
      const payload: AuditPayload = {
        v: 1,
        seq: Number(head!.seq) + 1,
        occurred_at: new Date().toISOString(),
        actor: SYSTEM_ACTOR,
        entity: { type: 'test', id: 'forged' },
        scope: null,
        action: 'test.forged',
        summary: 'forged entry',
        diff: { before: null, after: null },
        meta: null,
        prev_hash: head!.entry_hash,
        ...overrides,
      };
      const canonical = canonicalize(payload);
      return { payload, canonical, hash: await sha256Hex(canonical) };
    }

    function insert(
      p: AuditPayload,
      canonical: string,
      hash: string,
      columnOverrides: { summary?: string } = {},
    ) {
      return appSql`
        INSERT INTO audit_log (seq, occurred_at, actor_user_id, actor_username, entity_type, entity_id,
          scope_type, scope_id, action, summary, diff, meta, prev_hash, entry_hash, canonical)
        VALUES (${p.seq}, ${p.occurred_at}::timestamptz, NULL, ${p.actor.username}, ${p.entity.type},
          ${p.entity.id}, NULL, NULL, ${p.action}, ${columnOverrides.summary ?? p.summary},
          ${JSON.stringify(p.diff)}::jsonb, NULL, ${p.prev_hash}, ${hash}, ${canonical})`;
    }

    it('accepts a correct hand-built entry (control case)', async () => {
      const { payload, canonical, hash } = await nextPayload();
      await insert(payload, canonical, hash);
      await verifyChain(appSql);
    });

    it('rejects a skipped seq', async () => {
      const { payload } = await nextPayload();
      const p = { ...payload, seq: payload.seq + 1 };
      const c = canonicalize(p);
      await expect(insert(p, c, await sha256Hex(c))).rejects.toThrow(/does not follow head/);
    });

    it('rejects a wrong prev_hash', async () => {
      const { payload } = await nextPayload({ prev_hash: 'f'.repeat(64) });
      const c = canonicalize(payload);
      await expect(insert(payload, c, await sha256Hex(c))).rejects.toThrow(/prev_hash/);
    });

    it('rejects an entry_hash that is not sha256(canonical)', async () => {
      const { payload, canonical } = await nextPayload();
      await expect(insert(payload, canonical, 'a'.repeat(64))).rejects.toThrow(/not sha256/);
    });

    it('rejects columns that differ from what was hashed', async () => {
      const { payload, canonical, hash } = await nextPayload();
      await expect(insert(payload, canonical, hash, { summary: 'something else' })).rejects.toThrow(
        /do not match/,
      );
    });

    it('rejects a backdated entry', async () => {
      const { payload, canonical, hash } = await nextPayload({
        occurred_at: '2026-01-01T00:00:00.000Z',
      });
      await expect(insert(payload, canonical, hash)).rejects.toThrow(/5 minutes|earlier/);
    });

    it('leaves the chain valid after all the rejected attempts', async () => {
      await verifyChain(appSql);
    });
  });

  describe('health check', () => {
    it('reports the database and chain head', async () => {
      const app = await buildApp({
        config: loadConfig({ NODE_ENV: 'test', DB_PASSWORD: 'unused' }),
        db: createDb(appSql),
      });
      const res = await app.inject({ method: 'GET', url: '/healthz' });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).toMatchObject({ status: 'ok', db: 'ok', chain: 'ok' });
      expect(body.head.seq).toBeGreaterThan(50);

      const missing = await app.inject({ method: 'GET', url: '/api/v1/nope' });
      expect(missing.statusCode).toBe(404);
      const meta = await app.inject({ method: 'GET', url: '/api/v1/meta' });
      expect(meta.json()).toMatchObject({
        currency: 'AUD',
        dateFormat: 'DD/MM/YYYY',
        timezone: 'Australia/Brisbane',
      });
      await app.close();
    });
  });
});
