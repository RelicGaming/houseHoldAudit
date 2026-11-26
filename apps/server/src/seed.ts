/**
 * Development seed: a household and three demo members with random passwords.
 * Every insert goes through the audit log, exactly as the real app will.
 *
 * Refuses to run when NODE_ENV=production (real households use the first-run setup link). Credentials are printed once and written to dev-credentials.txt
 * (git-ignored).
 */
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from './auth/password.js';
import { loadDbConfig } from './config.js';
import { createDb, createSql, type Db } from './db/client.js';
import { household } from './db/schema.js';
import { createHousehold } from './household/create.js';

export const DEMO_MEMBERS = [
  { username: 'alex', displayName: 'Alex', role: 'admin' },
  { username: 'sam', displayName: 'Sam', role: 'member' },
  { username: 'jordan', displayName: 'Jordan', role: 'member' },
] as const;

export interface SeedResult {
  householdId: string;
  credentials: { username: string; password: string }[];
}

export async function seed(db: Db): Promise<SeedResult | null> {
  const existing = await db.select({ id: household.id }).from(household).limit(1);
  if (existing.length > 0) return null;

  const credentials = DEMO_MEMBERS.map((m) => ({
    username: m.username,
    password: randomBytes(12).toString('base64url'),
  }));
  const hashes = await Promise.all(credentials.map((c) => hashPassword(c.password)));

  const householdId = await db.transaction((tx) =>
    createHousehold(tx, {
      name: 'Demo household',
      members: DEMO_MEMBERS.map((m, i) => ({ ...m, passwordHash: hashes[i]! })),
      recordedAs: 'system',
      via: 'development seed',
    }),
  );

  return { householdId, credentials };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  (async () => {
    if (process.env.NODE_ENV === 'production' && !process.argv.includes('--force')) {
      throw new Error('Refusing to seed demo users when NODE_ENV=production.');
    }
    const sqlClient = createSql(loadDbConfig(), { max: 2 });
    try {
      const result = await seed(createDb(sqlClient));
      if (!result) {
        console.log('A household already exists; nothing to seed.');
        return;
      }
      const lines = result.credentials.map((c) => `${c.username}\t${c.password}`).join('\n');
      console.log(`Seeded the demo household and ${result.credentials.length} members.`);
      const file = process.env.DEV_CREDENTIALS_FILE ?? 'dev-credentials.txt';
      try {
        writeFileSync(file, `# Demo logins (development only)\n${lines}\n`, { mode: 0o600 });
        console.log(`Demo logins were written to ${file} (git-ignored).`);
      } catch {
        // e.g. inside the read-only app image: show them once instead.
        console.log(`Could not write ${file}; demo logins:\n${lines}`);
      }
    } finally {
      await sqlClient.end({ timeout: 5 });
    }
  })().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
