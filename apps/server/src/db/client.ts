import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import type { DbConfig } from '../config.js';
import * as schema from './schema.js';

export function createSql(config: DbConfig, options: { max?: number } = {}) {
  return postgres({
    host: config.DB_HOST,
    port: config.DB_PORT,
    database: config.DB_NAME,
    username: config.DB_USER,
    password: config.DB_PASSWORD,
    max: options.max ?? config.DB_POOL_MAX,
    // Keep calendar dates (oid 1082) as 'YYYY-MM-DD' strings; timestamps still become Date.
    types: {
      calendarDate: {
        to: 1082,
        from: [1082],
        serialize: (v: string) => v,
        parse: (v: string) => v,
      },
    },
    onnotice: () => {},
    connection: { application_name: 'householdaudit' },
  });
}

export type Sql = ReturnType<typeof createSql>;

export function createDb(sql: Sql) {
  return drizzle(sql, { schema });
}

export type Db = ReturnType<typeof createDb>;
/** A Drizzle transaction handle, as passed to `db.transaction(async (tx) => ...)`. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
