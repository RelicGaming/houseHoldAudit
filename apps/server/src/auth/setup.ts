/**
 * First-run setup (Architecture: security baseline). While no admin exists, the container
 * log shows a link holding a random token, so nobody on the network can claim the admin
 * account just by reaching the page first. The token lives only in memory.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { users } from '../db/schema.js';

export async function adminExists(db: Db | Tx): Promise<boolean> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.role, 'admin'))
    .limit(1);
  return rows.length > 0;
}

/** Returns the setup token and logs its link, or null when setup is already done. */
export async function announceSetup(
  db: Db,
  baseUrl: string,
  log: (line: string) => void,
): Promise<string | null> {
  if (await adminExists(db)) return null;
  const token = randomBytes(32).toString('base64url');
  const link = `${baseUrl.replace(/\/+$/, '')}/setup#token=${token}`;
  log(`No admin account yet. Finish setting up at: ${link}`);
  return token;
}

/** Compares digests, so neither the length nor the content leaks through timing. */
export function isSetupToken(expected: string | null | undefined, given: string): boolean {
  if (!expected) return false;
  const digest = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(digest(expected), digest(given));
}
