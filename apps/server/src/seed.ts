/**
 * Development seed: a household and three demo members with random passwords.
 * Every insert goes through the audit log, exactly as the real app will.
 *
 * Refuses to run when NODE_ENV=production (real households use the first-run setup link
 * that arrives in Slice 1). Credentials are printed once and written to dev-credentials.txt
 * (git-ignored).
 */
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { appendAudit, SYSTEM_ACTOR } from './audit/append.js';
import { hashPassword } from './auth/password.js';
import { loadDbConfig } from './config.js';
import { createDb, createSql, type Db } from './db/client.js';
import { household, users } from './db/schema.js';
import { APP_VERSION } from './app.js';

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

  const householdId = await db.transaction(async (tx) => {
    const [h] = await tx.insert(household).values({ name: 'Demo household' }).returning();
    if (!h) throw new Error('household insert returned nothing');

    const [head] = (await tx.execute(sql`SELECT seq::text AS seq FROM audit_head`)) as unknown as {
      seq: string;
    }[];
    if (head?.seq === '0') {
      await appendAudit(tx, {
        actor: SYSTEM_ACTOR,
        entity: { type: 'household', id: h.id },
        action: 'system.chain_initialized',
        summary: 'Audit chain started',
        diff: { before: null, after: { household_id: h.id, app_version: APP_VERSION } },
      });
    }
    await appendAudit(tx, {
      actor: SYSTEM_ACTOR,
      entity: { type: 'household', id: h.id },
      action: 'household.created',
      summary: `Household "${h.name}" created (development seed)`,
      diff: {
        before: null,
        after: {
          name: h.name,
          currency: h.currency,
          timezone: h.timezone,
          vote_rule: h.voteRule,
          revote_enabled: h.revoteEnabled,
          revote_change_bps: h.revoteChangeBps,
          default_split_mode: h.defaultSplitMode,
        },
      },
    });

    for (const [i, m] of DEMO_MEMBERS.entries()) {
      const [u] = await tx
        .insert(users)
        .values({
          username: m.username,
          displayName: m.displayName,
          role: m.role,
          passwordHash: hashes[i]!,
        })
        .returning({ id: users.id });
      if (!u) throw new Error('user insert returned nothing');
      // Allow-listed fields only: the password hash never goes into the log.
      await appendAudit(tx, {
        actor: SYSTEM_ACTOR,
        entity: { type: 'user', id: u.id },
        action: 'user.created',
        summary: `${m.displayName} (${m.username}) added as ${m.role} (development seed)`,
        diff: {
          before: null,
          after: {
            username: m.username,
            display_name: m.displayName,
            role: m.role,
            status: 'active',
            is_voting_member: true,
          },
        },
      });
    }
    return h.id;
  });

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
