import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CSV_COLUMNS, parseCsv, todayIn, verifyAuditChain, type AuditExport } from '@hha/shared';
import { browser, startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

describe.skipIf(!hasTestDb)('audit log in the app', () => {
  let t: TestApp;
  let sam: ReturnType<typeof browser>;

  beforeAll(async () => {
    t = await startTestApp();
    // Some history to look at: alex signs in and renames the household; sam signs in.
    const alex = browser(t.app);
    await alex.login('alex', t.passwords.alex);
    await alex.patch('/api/v1/household', { name: 'Banksia Street' });
    sam = browser(t.app);
    await sam.login('sam', t.passwords.sam);
  });
  afterAll(async () => {
    await t?.close();
  });

  interface Listed {
    seq: number;
    action: string;
    actor: { username: string };
    entity: { type: string; id: string };
    summary: string;
    diff: { before: unknown; after: unknown };
    entryHash: string;
  }
  const list = async (query = '') => {
    const res = await sam.get(`/api/v1/audit${query}`);
    expect(res.statusCode).toBe(200);
    return res.json() as { events: Listed[]; nextCursor: number | null };
  };
  const total = async () => {
    const [row] = await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log`;
    return row!.n;
  };
  const download = async (query = '') => {
    const res = await sam.get(`/api/v1/audit/export.json${query}`);
    expect(res.statusCode).toBe(200);
    return { res, file: res.json() as AuditExport };
  };

  it.each([
    '/api/v1/audit',
    '/api/v1/audit/verify',
    '/api/v1/audit/export.json',
    '/api/v1/audit/export.csv',
    '/api/v1/history/user/x',
  ])('needs someone signed in for %s', async (url) => {
    expect((await browser(t.app).get(url)).statusCode).toBe(401);
  });

  describe('the list', () => {
    it('shows any member every entry, newest first', async () => {
      const { events, nextCursor } = await list();
      expect(events.map((e) => e.seq)).toEqual(
        Array.from({ length: await total() }, (_, i) => events[0]!.seq - i),
      );
      expect(events[0]).toMatchObject({ action: 'auth.login', actor: { username: 'sam' } });
      expect(nextCursor).toBeNull();
    });

    it('comes in pages', async () => {
      const first = await list('?limit=3');
      expect(first.events).toHaveLength(3);
      const second = await list(`?limit=3&before=${first.nextCursor}`);
      expect(second.events[0]!.seq).toBe(first.events[2]!.seq - 1);
    });

    it.each([
      ['?actor=alex', (e: Listed) => e.actor.username === 'alex'],
      ['?action=household.settings_changed', (e: Listed) => e.action.startsWith('household.')],
      ['?entity=household', (e: Listed) => e.entity.type === 'household'],
    ])('filters with %s', async (query, matches) => {
      const { events } = await list(query);
      expect(events.length).toBeGreaterThan(0);
      expect(events.every(matches)).toBe(true);
    });

    it('filters by calendar date in the household’s timezone', async () => {
      const today = todayIn('Australia/Brisbane');
      expect((await list(`?from=${today}&to=${today}`)).events).toHaveLength(await total());
      expect((await list('?to=2000-01-01')).events).toEqual([]);
    });

    it('rejects a date that does not exist', async () => {
      expect((await sam.get('/api/v1/audit?from=2026-02-30')).statusCode).toBe(400);
    });

    it('gives the history of one record', async () => {
      const [home] = (await list('?entity=household')).events;
      const res = await sam.get(`/api/v1/history/household/${home!.entity.id}`);
      const events = res.json().events as Listed[];
      expect(events.map((e) => e.action)).toContain('household.settings_changed');
      expect(events.every((e) => e.entity.id === home!.entity.id)).toBe(true);
    });
  });

  describe('verify now', () => {
    it('checks the whole chain and records that it did', async () => {
      const before = await total();
      const res = await sam.get('/api/v1/audit/verify');
      expect(res.json()).toMatchObject({ ok: true, checked: before, problems: [] });
      expect(res.json().head.seq).toBe(before);
      const [last] = (await list('?limit=1')).events;
      expect(last).toMatchObject({ action: 'audit.verified', actor: { username: 'sam' } });
      expect(last!.diff.after).toMatchObject({ ok: true, checked: before });
    });
  });

  describe('JSON download', () => {
    it('holds the whole chain, including the record of its own download', async () => {
      const before = await total();
      const { res, file } = await download();
      expect(res.headers['content-disposition']).toMatch(
        /^attachment; filename="audit-\d{4}-\d{2}-\d{2}\.json"$/,
      );
      expect(file).toMatchObject({
        format: 'householdaudit.audit-export',
        format_version: 1,
        hash_algorithm: 'SHA-256',
        canonicalization: 'RFC8785-JCS',
        household: { name: 'Banksia Street' },
        exported_by: 'sam',
        range: { from_seq: 1, to_seq: before + 1 },
        complete_chain: true,
        filter: null,
        server_check: { ok: true },
      });
      const last = file.events.at(-1)!;
      expect(last.action).toBe('audit.exported');
      expect(file.head).toEqual({ seq: last.seq, entry_hash: last.entry_hash });
      // It records the head as it was before this entry was added.
      expect(last.diff.after).toMatchObject({ format: 'json', head_seq: before });
      const check = await verifyAuditChain(file.events, {
        complete: true,
        expectedHead: file.head,
      });
      expect(check.problems).toEqual([]);
    });

    it('can be filtered, and then says it is not the whole chain', async () => {
      const { file } = await download('?actor=alex');
      expect(file.complete_chain).toBe(false);
      expect(file.filter).toEqual({ actor: 'alex' });
      const own = file.events.at(-1)!;
      expect(own.action).toBe('audit.exported');
      expect(file.events.slice(0, -1).every((e) => e.actor.username === 'alex')).toBe(true);
    });

    it('does not record or send anything for a HEAD request', async () => {
      const before = await total();
      const res = await sam.send('HEAD' as 'GET', '/api/v1/audit/export.json');
      expect(res.statusCode).toBe(404);
      expect(await total()).toBe(before);
    });
  });

  describe('CSV download', () => {
    it('has a row for every entry, with the canonical text to verify against', async () => {
      const before = await total();
      const res = await sam.get('/api/v1/audit/export.csv');
      expect(res.headers['content-type']).toMatch(/^text\/csv/);
      expect(res.headers['content-disposition']).toMatch(/\.csv"$/);
      const [header, ...rows] = parseCsv(res.body);
      expect(header).toEqual([...CSV_COLUMNS]);
      expect(rows).toHaveLength(before + 1);
      expect(rows.at(-1)![4]).toBe('audit.exported');
      expect(JSON.parse(rows[0]!.at(-1)!).action).toBe('system.chain_initialized');
    });
  });

  // Last, because it damages the log on purpose.
  describe('when someone has altered the database', () => {
    it('says which entry no longer matches', async () => {
      await t.superuser.begin(async (tx) => {
        await tx`SET LOCAL session_replication_role = replica`;
        await tx`UPDATE audit_log SET summary = 'nothing to see' WHERE seq = 5`;
      });
      const res = await sam.get('/api/v1/audit/verify');
      expect(res.json().ok).toBe(false);
      expect(res.json().problems).toContainEqual(
        expect.objectContaining({ seq: 5, code: 'canonical_mismatch' }),
      );
      const { file } = await download();
      expect(file.server_check.ok).toBe(false);
    });
  });
});
