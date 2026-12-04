/** The Slice 1 acceptance list: Audit Log Spec §10. */
import type { RouteOptions } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canonicalize, sha256Hex, verifyExportText, type AuditExport } from '@hha/shared';
import { allowedDiff, DIFF_FIELDS } from '../src/audit/diff-fields.js';
import { checkStoredChain, databaseReport } from '../src/audit/read.js';
import { buildApp } from '../src/app.js';
import { announceSetup } from '../src/auth/setup.js';
import { base32Decode, totpCode } from '../src/auth/totp.js';
import { loadConfig } from '../src/config.js';
import { createDb, createSql } from '../src/db/client.js';
import { CLIENT_ID, CLIENT_SECRET, startFakeIdp } from './helpers/fake-idp.js';
import { browser, startTestApp, type TestApp } from './helpers/test-app.js';
import { createTestDb, hasTestDb } from './helpers/test-db.js';

const SECRET_FIELDS = [
  'password',
  'password_hash',
  'passwordHash',
  'totp_secret',
  'totp_secret_enc',
  'recovery_codes',
  'code_hash',
  'token',
  'token_hash',
  'app_encryption_key',
];

describe('secrets', () => {
  it.each(Object.keys(DIFF_FIELDS))('can never be listed for a %s diff', (type) => {
    const everything = Object.fromEntries(
      [...SECRET_FIELDS, ...DIFF_FIELDS[type]!].map((f) => [f, 'value']),
    );
    const { after } = allowedDiff(type, { before: null, after: everything });
    expect(Object.keys(after!).filter((f) => SECRET_FIELDS.includes(f))).toEqual([]);
  });
});

describe.skipIf(!hasTestDb)('tampering with the database', () => {
  let t: TestApp;
  let sam: ReturnType<typeof browser>;

  beforeEach(async () => {
    t = await startTestApp();
    // A history of a dozen or so entries.
    for (let i = 0; i < 6; i++) await browser(t.app).login('alex', t.passwords.alex);
    sam = browser(t.app);
    await sam.login('sam', t.passwords.sam);
  });
  afterEach(async () => {
    await t?.close();
  });

  /** Does what only someone with database superuser rights can: edits around the triggers. */
  const asIntruder = (statement: string) =>
    t.superuser.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`;
      await tx.unsafe(statement);
    });
  const problems = async () => (await checkStoredChain(t.db)).problems;
  const download = async (format: 'json' | 'csv') =>
    (await sam.get(`/api/v1/audit/export.${format}`)).body;

  it('produces downloads the standalone checks accept', async () => {
    const admin = browser(t.app);
    await admin.login('alex', t.passwords.alex);
    await admin.patch('/api/v1/household', {
      name: '=Sneaky, "quoted"\nname',
      revoteChangeBps: 250,
    });
    const json = await download('json');
    const csv = await download('csv');
    expect((await verifyExportText(json)).problems).toEqual([]);
    expect((await verifyExportText(csv)).problems).toEqual([]);
    expect(await verifyExportText(csv, { previous: json })).toMatchObject({ ok: true });
    expect(await databaseReport(t.db)).toMatchObject({ ok: true, format: 'database' });
  });

  it('is caught when a summary is edited', async () => {
    await asIntruder("UPDATE audit_log SET summary = 'x' WHERE seq = 5");
    expect(await problems()).toContainEqual(
      expect.objectContaining({ seq: 5, code: 'canonical_mismatch' }),
    );
  });

  it('is caught as a hash mismatch when the hashed text is edited too', async () => {
    // Entry 5 is the seed adding Jordan.
    await asIntruder(
      "UPDATE audit_log SET canonical = replace(canonical, 'jordan', 'jordon') WHERE seq = 5",
    );
    expect(await problems()).toContainEqual(
      expect.objectContaining({ seq: 5, code: 'hash_mismatch' }),
    );
  });

  it('is caught when an entry is deleted', async () => {
    await asIntruder('DELETE FROM audit_log WHERE seq = 7');
    const found = await problems();
    expect(found).toContainEqual(
      expect.objectContaining({ code: 'gap', message: expect.stringContaining('seq 7') }),
    );
    expect(await databaseReport(t.db)).toMatchObject({ ok: false });
  });

  it('is only caught by an older download when the chain is rewritten consistently', async () => {
    const before = await download('json');
    await t.superuser.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`;
      const rows = await tx<{ seq: string; canonical: string }[]>`
        SELECT seq, canonical FROM audit_log WHERE seq >= 10 ORDER BY seq`;
      const [ninth] = await tx<{ entry_hash: string }[]>`
        SELECT entry_hash FROM audit_log WHERE seq = 9`;
      let previous = ninth!.entry_hash;
      for (const row of rows) {
        const payload = { ...JSON.parse(row.canonical), summary: 'history, improved' };
        payload.prev_hash = previous;
        const canonical = canonicalize(payload);
        previous = await sha256Hex(canonical);
        await tx`UPDATE audit_log SET summary = ${payload.summary}, canonical = ${canonical},
                   prev_hash = ${payload.prev_hash}, entry_hash = ${previous}
                  WHERE seq = ${row.seq}`;
      }
      await tx`UPDATE audit_head SET entry_hash = ${previous}`;
    });

    expect(await problems()).toEqual([]);
    const after = await download('json');
    expect((await verifyExportText(after)).ok).toBe(true);
    expect(await verifyExportText(after, { previous: before })).toMatchObject({
      ok: false,
      previous: { code: 'previous_head_changed' },
    });
    expect((JSON.parse(after) as AuditExport).server_check.ok).toBe(true);
  });
});

/**
 * Marking your own inbox as read, and sending a test message, change nothing the household
 * records, so they are not audited (Data Model: Notifications).
 */
const PRIVATE = [
  'POST /api/v1/notifications/:id/read',
  'POST /api/v1/notifications/read-all',
  'POST /api/v1/notification-channels/:id/test',
];

describe.skipIf(!hasTestDb)('every route that changes something', () => {
  const routes: string[] = [];
  const record = (route: RouteOptions) => {
    const methods = [route.method].flat();
    const writingGet = route.exposeHeadRoute === false;
    for (const method of methods) {
      const changes = !['GET', 'HEAD', 'OPTIONS'].includes(method) || writingGet;
      if (changes && method !== 'HEAD' && route.url.startsWith('/api/v1/')) {
        routes.push(`${method} ${route.url}`);
      }
    }
  };

  it('writes to the audit log, and never a secret', async () => {
    const idp = await startFakeIdp();
    const t = await startTestApp(
      {
        OIDC_ISSUER_URL: idp.issuer,
        OIDC_CLIENT_ID: CLIENT_ID,
        OIDC_CLIENT_SECRET: CLIENT_SECRET,
      },
      { onRoute: record },
    );
    const secrets: string[] = [...Object.values(t.passwords), 'argon2', CLIENT_SECRET];
    const covered: string[] = [];
    const count = async () => {
      const [row] = await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log`;
      return row!.n;
    };
    /** Runs one request that should succeed, and checks it left an entry behind. */
    const does = async <R extends { statusCode: number; body: string }>(
      route: string,
      request: () => Promise<R>,
    ) => {
      const before = await count();
      const res = await request();
      expect(`${route}: ${res.statusCode} ${res.statusCode < 300 ? '' : res.body}`).toMatch(
        /: 2\d\d $/,
      );
      expect(`${route}: ${(await count()) > before}`).toBe(`${route}: true`);
      covered.push(route);
      return res;
    };
    const client = () => {
      const b = browser(t.app);
      return Object.assign(b, {
        remember: () => b.cookie && secrets.push(b.cookie.split('=')[1]!),
      });
    };

    try {
      const alex = client();
      await does('POST /api/v1/auth/login', () => alex.login('alex', t.passwords.alex));
      alex.remember();

      const sam = client();
      await sam.login('sam', t.passwords.sam);
      const spare = client();
      await spare.login('sam', t.passwords.sam);
      const list = (await sam.get('/api/v1/auth/sessions')).json().sessions;
      const other = list.find((s: { current: boolean }) => !s.current).id;
      await does('DELETE /api/v1/auth/sessions/:id', () =>
        sam.del(`/api/v1/auth/sessions/${other}`),
      );
      await client().login('sam', t.passwords.sam);
      await does('DELETE /api/v1/auth/sessions', () => sam.del('/api/v1/auth/sessions'));

      // Linking and signing in with a provider, then unlinking.
      const jordan = client();
      await jordan.login('jordan', t.passwords.jordan);
      const throughProvider = async (start: string, cookie: string | undefined) => {
        const remoteAddress = '10.99.0.1';
        const started = await t.app.inject({
          method: 'GET',
          url: start,
          remoteAddress,
          headers: cookie ? { cookie } : {},
        });
        const mine = `hha_sso=${started.cookies.find((c) => c.name === 'hha_sso')!.value}`;
        const back = new URL(idp.approve(String(started.headers.location), { sub: 'jordan-sso' }));
        return t.app.inject({
          method: 'GET',
          url: back.pathname + back.search,
          remoteAddress,
          headers: { cookie: [cookie, mine].filter(Boolean).join('; ') },
        });
      };
      const done = (res: { headers: Record<string, unknown> }, to: string) => ({
        statusCode: res.headers.location === to ? 200 : 500,
        body: String(res.headers.location),
      });
      await does('GET /api/v1/auth/sso/callback', async () =>
        done(await throughProvider('/api/v1/auth/sso/link', jordan.cookie), '/settings?sso=linked'),
      );
      await does('GET /api/v1/auth/sso/callback', async () =>
        done(await throughProvider('/api/v1/auth/sso/start', undefined), '/'),
      );
      const [identity] = (await jordan.get('/api/v1/auth/identities')).json().identities;
      await does('DELETE /api/v1/auth/identities/:id', () =>
        jordan.del(`/api/v1/auth/identities/${identity.id}`),
      );

      const NEW = 'a fresh and lengthy passphrase';
      secrets.push(NEW);
      await does('POST /api/v1/auth/password', () =>
        sam.post('/api/v1/auth/password', { currentPassword: t.passwords.sam, newPassword: NEW }),
      );

      const setup = await does('POST /api/v1/auth/totp/setup', () =>
        sam.post('/api/v1/auth/totp/setup', { password: NEW }),
      );
      const secret: string = JSON.parse(setup.body).secret;
      const code = async () => {
        await t.sql`UPDATE users SET totp_last_step = NULL`;
        return totpCode(base32Decode(secret));
      };
      const enabled = await does('POST /api/v1/auth/totp/enable', async () =>
        sam.post('/api/v1/auth/totp/enable', { code: await code() }),
      );
      secrets.push(secret, ...JSON.parse(enabled.body).recoveryCodes);
      const half = client();
      await half.login('sam', NEW);
      half.remember();
      await does('POST /api/v1/auth/login/totp', async () =>
        half.post('/api/v1/auth/login/totp', { code: await code() }),
      );
      await does('POST /api/v1/auth/totp/disable', async () =>
        sam.post('/api/v1/auth/totp/disable', { password: NEW, code: await code() }),
      );
      await does('POST /api/v1/auth/logout', () => sam.post('/api/v1/auth/logout'));

      const created = await does('POST /api/v1/users', () =>
        alex.post('/api/v1/users', { username: 'casey', displayName: 'Casey', role: 'member' }),
      );
      const { user, temporaryPassword } = JSON.parse(created.body);
      secrets.push(temporaryPassword);
      const person = `/api/v1/users/${user.id}`;
      await does('PATCH /api/v1/users/:id', () => alex.patch(person, { role: 'admin' }));
      await does('POST /api/v1/users/:id/disable', () => alex.post(`${person}/disable`));
      await does('POST /api/v1/users/:id/enable', () => alex.post(`${person}/enable`));
      const reset = await does('POST /api/v1/users/:id/reset-password', () =>
        alex.post(`${person}/reset-password`),
      );
      secrets.push(JSON.parse(reset.body).temporaryPassword);
      await t.sql`UPDATE users SET totp_enabled_at = now(), totp_secret_enc = '\\x00'
                   WHERE id = ${user.id}`;
      await does('POST /api/v1/users/:id/reset-totp', () => alex.post(`${person}/reset-totp`));
      await does('PATCH /api/v1/household', () => alex.patch('/api/v1/household', { name: 'New' }));
      await does('GET /api/v1/audit/verify', () => alex.get('/api/v1/audit/verify'));
      await does('GET /api/v1/audit/export.json', () => alex.get('/api/v1/audit/export.json'));
      await does('GET /api/v1/audit/export.csv', () => alex.get('/api/v1/audit/export.csv'));

      const account = await does('POST /api/v1/accounts', () =>
        alex.post('/api/v1/accounts', {
          name: 'Joint everyday',
          type: 'transaction',
          openingDate: '2026-11-01',
        }),
      );
      const accountId: string = JSON.parse(account.body).account.id;
      await does('PATCH /api/v1/accounts/:id', () =>
        alex.patch(`/api/v1/accounts/${accountId}`, { name: 'Everyday' }),
      );
      const category = await does('POST /api/v1/categories', () =>
        alex.post('/api/v1/categories', { name: 'Pets', appliesTo: 'money' }),
      );
      await does('PATCH /api/v1/categories/:id', () =>
        alex.patch(`/api/v1/categories/${JSON.parse(category.body).category.id}`, {
          archived: true,
        }),
      );

      const entryBody = {
        entryDate: '2026-11-10',
        accountId,
        kind: 'expense',
        amountCents: 9000,
        payee: 'Shop',
      };
      const entry = await does('POST /api/v1/entries', () =>
        alex.post('/api/v1/entries', entryBody),
      );
      const entryId: string = JSON.parse(entry.body).entry.id;
      await does('PATCH /api/v1/entries/:id', () =>
        alex.patch(`/api/v1/entries/${entryId}`, { description: 'Paint' }),
      );
      const corrected = await does('POST /api/v1/entries/:id/correct', () =>
        alex.post(`/api/v1/entries/${entryId}/correct`, { ...entryBody, amountCents: 9500 }),
      );
      await does('POST /api/v1/entries/:id/reverse', () =>
        alex.post(`/api/v1/entries/${JSON.parse(corrected.body).entry.id}/reverse`, {}),
      );

      const addAccount = async (name: string, type: string) =>
        (await alex.post('/api/v1/accounts', { name, type, openingDate: '2026-01-01' })).json()
          .account.id as string;
      const offsetId = await addAccount('Offset', 'offset');
      const loanId = await addAccount('Loan', 'loan');
      const deposit = await does('POST /api/v1/mortgage-offset-entries', () =>
        alex.post('/api/v1/mortgage-offset-entries', {
          entryDate: '2026-11-10',
          accountId: offsetId,
          kind: 'offset_deposit',
          amountCents: 500_000,
        }),
      );
      const movementUrl = (res: { body: string }) =>
        `/api/v1/mortgage-offset-entries/${JSON.parse(res.body).entries[0].id}`;
      await does('PATCH /api/v1/mortgage-offset-entries/:id', () =>
        alex.patch(movementUrl(deposit), { description: 'Savings' }),
      );
      const fixed = await does('POST /api/v1/mortgage-offset-entries/:id/correct', () =>
        alex.post(`${movementUrl(deposit)}/correct`, {
          entryDate: '2026-11-11',
          amountCents: 400_000,
        }),
      );
      await does('POST /api/v1/mortgage-offset-entries/:id/reverse', () =>
        alex.post(`${movementUrl(fixed)}/reverse`, {}),
      );
      await does('POST /api/v1/mortgage/repayments', () =>
        alex.post('/api/v1/mortgage/repayments', {
          entryDate: '2026-11-12',
          loanAccountId: loanId,
          fromAccountId: offsetId,
          amountCents: 100_000,
        }),
      );

      const file = await does('POST /api/v1/attachments', () =>
        alex.send('POST', '/api/v1/attachments?name=r.pdf', Buffer.from('%PDF-1.7 r'), {
          'content-type': 'application/octet-stream',
        }),
      );
      const fileId: string = JSON.parse(file.body).attachment.id;
      const link = await does('POST /api/v1/attachments/:id/links', () =>
        alex.post(`/api/v1/attachments/${fileId}/links`, { entryId }),
      );
      await does('DELETE /api/v1/attachments/:id/links/:linkId', () =>
        alex.del(`/api/v1/attachments/${fileId}/links/${JSON.parse(link.body).linkId}`),
      );

      const bill = await does('POST /api/v1/bills', () =>
        alex.post('/api/v1/bills', {
          name: 'Rates',
          frequency: 'monthly',
          anchorDate: '2026-11-01',
          expectedAmountCents: 5000,
        }),
      );
      await does('PATCH /api/v1/bills/:id', () =>
        alex.patch(`/api/v1/bills/${JSON.parse(bill.body).bill.id}`, { name: 'Council rates' }),
      );
      const [due, nextDue] = (await alex.get('/api/v1/bill-instances')).json().instances;
      await does('PATCH /api/v1/bill-instances/:id', () =>
        alex.patch(`/api/v1/bill-instances/${due.id}`, { amountDueCents: 6000 }),
      );
      await does('POST /api/v1/bill-instances/:id/pay', () =>
        alex.post(`/api/v1/bill-instances/${due.id}/pay`, {
          entryDate: '2026-11-01',
          accountId,
          amountCents: 6000,
        }),
      );
      await does('POST /api/v1/bill-instances/:id/skip', () =>
        alex.post(`/api/v1/bill-instances/${nextDue.id}/skip`, { reason: 'Waived' }),
      );

      const loan = await does('POST /api/v1/loans', () =>
        alex.post('/api/v1/loans', {
          accountId: loanId,
          lender: 'Bank',
          originalPrincipalCents: 1_000_000,
          settlementDate: '2024-01-01',
          termMonths: 360,
          repaymentType: 'principal_and_interest',
          repaymentFrequency: 'monthly',
          scheduledRepaymentCents: 1000,
        }),
      );
      const loanRowId: string = JSON.parse(loan.body).loan.id;
      await does('PATCH /api/v1/loans/:id', () =>
        alex.patch(`/api/v1/loans/${loanRowId}`, { lender: 'Other' }),
      );
      await does('POST /api/v1/loans/:id/rates', () =>
        alex.post(`/api/v1/loans/${loanRowId}/rates`, {
          effectiveDate: '2026-01-01',
          rateBps: 600,
        }),
      );
      const statement = await does('POST /api/v1/accounts/:id/statements', () =>
        alex.post(`/api/v1/accounts/${accountId}/statements`, {
          statementDate: '2026-11-30',
          balanceCents: 1,
        }),
      );
      await does('POST /api/v1/statements/:id/adjust', () =>
        alex.post(`/api/v1/statements/${JSON.parse(statement.body).statement.id}/adjust`),
      );

      const question = await does('POST /api/v1/notes', () =>
        alex.post('/api/v1/notes', { on: `entry:${entryId}`, kind: 'question', body: 'Why?' }),
      );
      const noteUrl = `/api/v1/notes/${JSON.parse(question.body).note.id}`;
      await does('PATCH /api/v1/notes/:id', () => alex.patch(noteUrl, { body: 'Why so much?' }));
      await does('POST /api/v1/notes/:id/resolve', () => alex.post(`${noteUrl}/resolve`, {}));
      await does('POST /api/v1/notes/:id/reopen', () => alex.post(`${noteUrl}/reopen`, {}));
      await does('POST /api/v1/notes/:id/retract', () => alex.post(`${noteUrl}/retract`, {}));

      const project = await does('POST /api/v1/projects', () =>
        alex.post('/api/v1/projects', { title: 'Lounge TV' }),
      );
      const projectUrl = `/api/v1/projects/${JSON.parse(project.body).project.id}`;
      await does('PATCH /api/v1/projects/:id', () => alex.patch(projectUrl, { priority: 'high' }));
      const task = await does('POST /api/v1/projects/:id/tasks', () =>
        alex.post(`${projectUrl}/tasks`, { title: 'Measure' }),
      );
      const taskId: string = JSON.parse(task.body).task.id;
      await does('PATCH /api/v1/tasks/:id', () =>
        alex.patch(`/api/v1/tasks/${taskId}`, { done: true }),
      );
      const second = (await alex.post(`${projectUrl}/tasks`, { title: 'Buy' })).json().task.id;
      await does('POST /api/v1/projects/:id/tasks/reorder', () =>
        alex.post(`${projectUrl}/tasks/reorder`, { taskIds: [second, taskId] }),
      );
      await does('POST /api/v1/projects/:id/open-vote', () =>
        alex.post(`${projectUrl}/open-vote`, {}),
      );
      await does('PUT /api/v1/projects/:id/votes/me', () =>
        alex.send('PUT', `${projectUrl}/votes/me`, { choice: 'hold', rationale: 'Cost' }),
      );
      await does('POST /api/v1/projects/:id/withdraw', () => alex.post(`${projectUrl}/withdraw`));
      await does('POST /api/v1/projects/:id/status', () =>
        alex.post(`${projectUrl}/status`, { to: 'archived' }),
      );

      const channel = await does('POST /api/v1/notification-channels', () =>
        alex.post('/api/v1/notification-channels', {
          type: 'home_assistant',
          name: 'Home',
          serverUrl: 'http://ha.example',
          webhookId: 'hook-secret-123',
        }),
      );
      secrets.push('hook-secret-123');
      const channelUrl = `/api/v1/notification-channels/${JSON.parse(channel.body).channel.id}`;
      await does('PATCH /api/v1/notification-channels/:id', () =>
        alex.patch(channelUrl, { enabled: false }),
      );
      await does('DELETE /api/v1/notification-channels/:id', () => alex.del(channelUrl));
      await does('PUT /api/v1/notifications/prefs', () =>
        alex.send('PUT', '/api/v1/notifications/prefs', {
          prefs: [{ event: 'bill_due', inApp: true, ntfy: false, homeAssistant: false }],
        }),
      );

      const listing = await does('POST /api/v1/listings', () =>
        alex.post('/api/v1/listings', { address: '1 Test St' }),
      );
      await does('PATCH /api/v1/listings/:id', () =>
        alex.patch(`/api/v1/listings/${JSON.parse(listing.body).listing.id}`, {
          status: 'shortlisted',
        }),
      );

      // First-run setup needs a database that has no admin yet.
      const fresh = await createTestDb();
      const sqlClient = createSql(fresh.app);
      try {
        const db = createDb(sqlClient);
        const token = (await announceSetup(db, 'https://house.example', () => {}))!;
        const app = await buildApp({
          config: loadConfig({ NODE_ENV: 'test', DB_PASSWORD: 'unused' }),
          db,
          setupToken: token,
        });
        const res = await browser(app).post('/api/v1/setup', {
          token,
          householdName: 'Home',
          username: 'robin',
          displayName: 'Robin',
          password: NEW,
        });
        expect(res.statusCode).toBe(201);
        const written = await sqlClient<{ canonical: string }[]>`SELECT canonical FROM audit_log`;
        expect(written.length).toBeGreaterThan(0);
        expect(written.map((r) => r.canonical).join()).not.toContain(token);
        covered.push('POST /api/v1/setup');
        await app.close();
      } finally {
        await sqlClient.end();
        await fresh.drop();
      }

      // A new route that writes must be added here, so it cannot skip the log unnoticed.
      expect([...new Set(covered)].sort()).toEqual(
        [...new Set(routes)].filter((route) => !PRIVATE.includes(route)).sort(),
      );

      const log = await t.sql<{ canonical: string }[]>`SELECT canonical FROM audit_log`;
      const everything = log.map((r) => r.canonical).join('\n');
      expect(secrets.filter((s) => everything.includes(s))).toEqual([]);
    } finally {
      await t.close();
      await idp.close();
    }
  });
});
