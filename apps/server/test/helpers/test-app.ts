/** The app on a throwaway database, plus a browser-like client that keeps its cookie. */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp, type AppDeps } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { createDb, createSql, type Db, type Sql } from '../../src/db/client.js';
import { seed } from '../../src/seed.js';
import { createTestDb, type TestDb } from './test-db.js';

export const ORIGIN = 'http://localhost:8080';

export type App = Awaited<ReturnType<typeof buildApp>>;

export interface TestApp {
  app: App;
  db: Db;
  sql: Sql;
  /** Connected as the database superuser, for setting up situations the app cannot. */
  superuser: Sql;
  testDb: TestDb;
  /** Where uploaded files go; removed on close. */
  uploadDir: string;
  /** Demo passwords by username; alex is the admin, sam and jordan are members. */
  passwords: Record<'alex' | 'sam' | 'jordan', string>;
  close: () => Promise<void>;
}

export async function startTestApp(
  env: Record<string, string> = {},
  deps: Partial<AppDeps> = {},
): Promise<TestApp> {
  const testDb = await createTestDb();
  const sql = createSql(testDb.app);
  const superuser = createSql(testDb.superuser, { max: 1 });
  const db = createDb(sql);
  const seeded = await seed(db);
  const passwords = Object.fromEntries(
    seeded!.credentials.map((c) => [c.username, c.password]),
  ) as TestApp['passwords'];
  const uploadDir = mkdtempSync(join(tmpdir(), 'hha-uploads-'));
  const config = loadConfig({
    NODE_ENV: 'test',
    UPLOAD_DIR: uploadDir,
    DB_PASSWORD: 'unused',
    APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    ...env,
  });
  const app = await buildApp({ config, db, ...deps });
  return {
    app,
    db,
    sql,
    superuser,
    testDb,
    uploadDir,
    passwords,
    close: async () => {
      await app.close();
      await sql.end();
      await superuser.end();
      await testDb.drop();
      rmSync(uploadDir, { recursive: true, force: true });
    },
  };
}

let nextAddress = 1;

/**
 * Like one browser on one device: it keeps the session cookie and sends the Origin header.
 * Each client gets its own address, so tests do not share a rate limit.
 */
export function browser(app: App, options: { userAgent?: string } = {}) {
  const n = nextAddress++;
  const remoteAddress = `10.1.${Math.floor(n / 250)}.${(n % 250) + 1}`;
  let cookie: string | undefined;

  const send = async (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
    headers: Record<string, string> = {},
  ) => {
    const res = await app.inject({
      method,
      url,
      payload,
      remoteAddress,
      headers: {
        origin: ORIGIN,
        'user-agent': options.userAgent ?? 'test-browser',
        ...(cookie ? { cookie } : {}),
        ...headers,
      },
    });
    const set = res.cookies.find((c) => c.name === 'hha_session');
    if (set) cookie = set.value ? `hha_session=${set.value}` : undefined;
    return res;
  };

  return {
    get: (url: string) => send('GET', url),
    post: (url: string, payload?: object) => send('POST', url, payload),
    patch: (url: string, payload?: object) => send('PATCH', url, payload),
    del: (url: string) => send('DELETE', url),
    send,
    login: (username: string, password: string) =>
      send('POST', '/api/v1/auth/login', { username, password }),
    get cookie() {
      return cookie;
    },
    set cookie(value: string | undefined) {
      cookie = value;
    },
  };
}
