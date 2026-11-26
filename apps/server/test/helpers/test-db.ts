/**
 * Creates a throwaway database for integration tests on a Postgres 18 server you point it at
 * with TEST_PG_* env vars (see scripts/test-with-db.sh and the CI workflow). Without those
 * vars the database tests are skipped.
 *
 * It sets up the same two roles as docker/postgres-init/01-roles.sh, runs the real migrations
 * as hha_owner, and hands back configs for the owner, the app role and the superuser.
 */
import { randomBytes } from 'node:crypto';
import postgres from 'postgres';
import type { DbConfig } from '../../src/config.js';
import { migrate } from '../../src/migrate.js';

export const hasTestDb = !!process.env.TEST_PG_HOST;

const host = process.env.TEST_PG_HOST ?? 'localhost';
const port = Number(process.env.TEST_PG_PORT ?? 5432);
const superUser = process.env.TEST_PG_USER ?? 'postgres';
const superPassword = process.env.TEST_PG_PASSWORD ?? 'postgres';
const rolePassword = process.env.TEST_ROLE_PASSWORD ?? 'test-only-password';

export interface TestDb {
  name: string;
  owner: DbConfig;
  app: DbConfig;
  superuser: DbConfig;
  drop: () => Promise<void>;
}

const cfg = (database: string, user: string, password: string): DbConfig => ({
  DB_HOST: host,
  DB_PORT: port,
  DB_NAME: database,
  DB_USER: user,
  DB_PASSWORD: password,
  DB_POOL_MAX: 10,
});

export async function createTestDb(): Promise<TestDb> {
  const name = `hha_test_${randomBytes(4).toString('hex')}`;
  const admin = postgres({
    host,
    port,
    username: superUser,
    password: superPassword,
    database: 'postgres',
    max: 1,
    onnotice: () => {},
  });
  try {
    for (const role of ['hha_owner', 'hha_app']) {
      const exists = await admin`SELECT 1 FROM pg_roles WHERE rolname = ${role}`;
      if (exists.length === 0)
        await admin.unsafe(`CREATE ROLE ${role} LOGIN PASSWORD '${rolePassword}'`);
    }
    await admin.unsafe(`CREATE DATABASE ${name} OWNER hha_owner`);
  } finally {
    await admin.end();
  }

  const inDb = postgres({
    host,
    port,
    username: superUser,
    password: superPassword,
    database: name,
    max: 1,
    onnotice: () => {},
  });
  try {
    await inDb.unsafe(`
      ALTER SCHEMA public OWNER TO hha_owner;
      REVOKE ALL ON SCHEMA public FROM PUBLIC;
      GRANT USAGE ON SCHEMA public TO hha_app;
      REVOKE ALL ON DATABASE ${name} FROM PUBLIC;
      GRANT CONNECT ON DATABASE ${name} TO hha_app;
      CREATE EXTENSION IF NOT EXISTS citext;`);
  } finally {
    await inDb.end();
  }

  const owner = cfg(name, 'hha_owner', rolePassword);
  await migrate(owner, undefined, () => {});

  return {
    name,
    owner,
    app: cfg(name, 'hha_app', rolePassword),
    superuser: cfg(name, superUser, superPassword),
    drop: async () => {
      const a = postgres({
        host,
        port,
        username: superUser,
        password: superPassword,
        database: 'postgres',
        max: 1,
        onnotice: () => {},
      });
      try {
        await a.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      } finally {
        await a.end();
      }
    },
  };
}
