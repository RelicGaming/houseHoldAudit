import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { verifyPassword } from '../src/auth/password.js';
import { announceSetup } from '../src/auth/setup.js';
import { loadConfig } from '../src/config.js';
import { createDb, createSql, type Db, type Sql } from '../src/db/client.js';
import { seed } from '../src/seed.js';
import { ORIGIN } from './helpers/test-app.js';
import { createTestDb, hasTestDb, type TestDb } from './helpers/test-db.js';

const baseUrl = 'https://house.example';

describe.skipIf(!hasTestDb)('first-run setup link', () => {
  let testDb: TestDb;
  let sqlClient: Sql;
  let db: Db;

  beforeAll(async () => {
    testDb = await createTestDb();
    sqlClient = createSql(testDb.app);
    db = createDb(sqlClient);
  });

  afterAll(async () => {
    await sqlClient?.end();
    await testDb?.drop();
  });

  it('logs one link carrying a fresh token while there is no admin', async () => {
    const lines: string[] = [];
    const token = await announceSetup(db, baseUrl, (line) => lines.push(line));
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(lines).toHaveLength(1);
    // In the fragment, so the token is never sent to a server or written to a proxy log.
    expect(lines[0]).toContain(`${baseUrl}/setup#token=${token}`);
    expect(await announceSetup(db, baseUrl, () => {})).not.toBe(token);
  });

  it('logs nothing once an admin exists', async () => {
    await seed(db);
    const lines: string[] = [];
    expect(await announceSetup(db, baseUrl, (line) => lines.push(line))).toBeNull();
    expect(lines).toEqual([]);
  });
});

const form = {
  householdName: 'Banksia Street',
  username: 'robin',
  displayName: 'Robin',
  password: 'correct horse battery staple',
};

describe.skipIf(!hasTestDb)('first-run setup', () => {
  let testDb: TestDb;
  let sqlClient: Sql;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let token: string;

  beforeAll(async () => {
    testDb = await createTestDb();
    sqlClient = createSql(testDb.app);
    const db = createDb(sqlClient);
    token = (await announceSetup(db, baseUrl, () => {}))!;
    app = await buildApp({
      config: loadConfig({ NODE_ENV: 'test', DB_PASSWORD: 'unused' }),
      db,
      setupToken: token,
    });
  });

  afterAll(async () => {
    await app?.close();
    await sqlClient?.end();
    await testDb?.drop();
  });

  const status = async () =>
    (await app.inject({ method: 'GET', url: '/api/v1/setup/status' })).json();
  const submit = (payload: object) =>
    app.inject({ method: 'POST', url: '/api/v1/setup', payload, headers: { origin: ORIGIN } });

  it('reports that setup is required while there is no admin', async () => {
    expect(await status()).toEqual({ required: true });
  });

  it('creates the household and its admin from the token', async () => {
    const res = await submit({ ...form, token });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ username: 'robin' });
    expect(await status()).toEqual({ required: false });

    const [household] = await sqlClient<{ name: string }[]>`SELECT name FROM household`;
    expect(household!.name).toBe('Banksia Street');
    const [admin] = await sqlClient<{ role: string; password_hash: string }[]>`
      SELECT role, password_hash FROM users WHERE username = 'robin'`;
    expect(admin!.role).toBe('admin');
    expect(await verifyPassword(admin!.password_hash, form.password)).toBe(true);
  });

  it('starts the audit chain, then records the household and the admin', async () => {
    const rows = await sqlClient<{ action: string; actor_username: string; canonical: string }[]>`
      SELECT action, actor_username, canonical FROM audit_log ORDER BY seq`;
    expect(rows.map((r) => [r.action, r.actor_username])).toEqual([
      ['system.chain_initialized', 'system'],
      ['household.created', 'robin'],
      ['user.created', 'robin'],
    ]);
    const everything = rows.map((r) => r.canonical).join();
    expect(everything).not.toContain('argon2');
    expect(everything).not.toContain(form.password);
    expect(everything).not.toContain(token);
  });
});

describe.skipIf(!hasTestDb)('first-run setup refusals', () => {
  let testDb: TestDb;
  let sqlClient: Sql;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let token: string;

  beforeAll(async () => {
    testDb = await createTestDb();
    sqlClient = createSql(testDb.app);
    const db = createDb(sqlClient);
    token = (await announceSetup(db, baseUrl, () => {}))!;
    app = await buildApp({
      config: loadConfig({ NODE_ENV: 'test', DB_PASSWORD: 'unused' }),
      db,
      setupToken: token,
    });
  });

  afterAll(async () => {
    await app?.close();
    await sqlClient?.end();
    await testDb?.drop();
  });

  const submit = (payload: object) =>
    app.inject({ method: 'POST', url: '/api/v1/setup', payload, headers: { origin: ORIGIN } });
  const written = async () => {
    const [row] = await sqlClient<{ n: number }[]>`
      SELECT ((SELECT count(*) FROM household) + (SELECT count(*) FROM users)
              + (SELECT count(*) FROM audit_log))::int AS n`;
    return row!.n;
  };

  it('rejects a wrong token and writes nothing', async () => {
    const res = await submit({ ...form, token: 'x'.repeat(43) });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: 'invalid_setup_token' });
    expect(await written()).toBe(0);
  });

  it.each([
    ['a password under 12 characters', { password: 'elevenchars' }],
    ['a common password', { password: 'password1234' }],
    ['a username with spaces', { username: 'rob in' }],
    ['a blank household name', { householdName: '   ' }],
    ['a blank display name', { displayName: '' }],
  ])('rejects %s', async (_what, change) => {
    const res = await submit({ ...form, ...change, token });
    expect(res.statusCode).toBe(400);
    expect(await written()).toBe(0);
  });

  it('creates only one household when two setups arrive at once', async () => {
    const results = await Promise.all([
      submit({ ...form, token }),
      submit({ ...form, username: 'second', token }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(await written()).toBe(5); // 1 household, 1 user, 3 audit events
  });

  it('refuses the same link once an admin exists', async () => {
    const res = await submit({ ...form, username: 'intruder', token });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'setup_complete' });
    expect(await written()).toBe(5);
  });
});
