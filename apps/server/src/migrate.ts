/**
 * Applies migrations/*.sql in order, each in its own transaction, as the schema owner.
 * Applied files are recorded with their SHA-256; if an applied file is later edited, this
 * refuses to run, because history (including the schema's) must not change silently.
 *
 * Run by the one-shot `migrate` container with DB_USER=hha_owner.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDbConfig, type DbConfig } from './config.js';
import { createSql } from './db/client.js';

const MIGRATION_LOCK_KEY = 7_461_000;

export function findMigrationsDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    process.env.MIGRATIONS_DIR,
    resolve(here, '../migrations'), // src/ or dist/ next to migrations/
    resolve(process.cwd(), 'migrations'),
  ].filter((p): p is string => !!p);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error(`migrations folder not found (looked in ${candidates.join(', ')})`);
  return found;
}

export interface MigrationResult {
  applied: string[];
  alreadyApplied: string[];
}

export async function migrate(
  config: DbConfig,
  dir = findMigrationsDir(),
  log: (msg: string) => void = console.log,
): Promise<MigrationResult> {
  const sql = createSql(config, { max: 1 });
  try {
    const files = readdirSync(dir)
      .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))
      .sort();

    await sql`SELECT pg_advisory_lock(${MIGRATION_LOCK_KEY})`;
    await sql`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name       text PRIMARY KEY,
        sha256     char(64) NOT NULL,
        applied_at timestamptz(3) NOT NULL DEFAULT now()
      )`;
    const rows = await sql<
      { name: string; sha256: string }[]
    >`SELECT name, sha256 FROM schema_migrations`;
    const done = new Map(rows.map((r) => [r.name, r.sha256]));

    const result: MigrationResult = { applied: [], alreadyApplied: [] };
    for (const file of files) {
      const body = readFileSync(join(dir, file), 'utf8');
      const sha = createHash('sha256').update(body).digest('hex');
      const previous = done.get(file);
      if (previous) {
        if (previous !== sha) {
          throw new Error(
            `Migration ${file} was changed after it was applied. Add a new migration instead.`,
          );
        }
        result.alreadyApplied.push(file);
        continue;
      }
      log(`applying ${file}`);
      await sql.begin(async (tx) => {
        await tx.unsafe(body);
        await tx`INSERT INTO schema_migrations (name, sha256) VALUES (${file}, ${sha})`;
      });
      result.applied.push(file);
    }
    const unknown = [...done.keys()].filter((name) => !files.includes(name));
    if (unknown.length) log(`warning: applied migrations missing from disk: ${unknown.join(', ')}`);
    log(
      `migrations: ${result.applied.length} applied, ${result.alreadyApplied.length} already up to date`,
    );
    return result;
  } finally {
    await sql`SELECT pg_advisory_unlock(${MIGRATION_LOCK_KEY})`.catch(() => {});
    await sql.end({ timeout: 5 });
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  migrate(loadDbConfig()).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
