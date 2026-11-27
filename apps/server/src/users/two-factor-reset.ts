/**
 * Turning someone's two-factor sign-in off because they have lost it: by an admin in the app,
 * or from the server's command line when there is no admin left who can get in.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import { appendAudit, SYSTEM_ACTOR } from '../audit/append.js';
import { revokeAllSessions } from '../auth/sessions.js';
import type { Db, Tx } from '../db/client.js';
import { totpRecoveryCodes, users } from '../db/schema.js';

/** Removes the secret, spends the recovery codes, lifts any lock and signs them out. */
export async function clearTwoFactor(tx: Tx, userId: string, updatedBy: string | null) {
  const [row] = await tx
    .update(users)
    .set({
      totpSecretEnc: null,
      totpEnabledAt: null,
      totpLastStep: null,
      failedLogins: 0,
      lockedUntil: null,
      updatedAt: new Date(),
      updatedBy,
    })
    .where(eq(users.id, userId))
    .returning();
  await tx
    .update(totpRecoveryCodes)
    .set({ usedAt: new Date() })
    .where(and(eq(totpRecoveryCodes.userId, userId), isNull(totpRecoveryCodes.usedAt)));
  await revokeAllSessions(tx, userId);
  return row!;
}

export type RecoveryOutcome = 'reset' | 'no_such_person' | 'not_enabled';

export function recoverTwoFactor(db: Db, username: string): Promise<RecoveryOutcome> {
  return db.transaction(async (tx) => {
    const [target] = await tx
      .select()
      .from(users)
      .where(sql`lower(${users.username}::text) = lower(${username})`)
      .for('update');
    if (!target) return 'no_such_person';
    if (!target.totpEnabledAt) return 'not_enabled';
    await clearTwoFactor(tx, target.id, null);
    await appendAudit(tx, {
      actor: SYSTEM_ACTOR,
      entity: { type: 'user', id: target.id },
      action: 'user.totp_reset',
      summary: `Two-factor sign-in for ${target.displayName} was turned off from the server's command line`,
      diff: { before: null, after: null },
    });
    return 'reset';
  });
}

/** The command's arguments and answers; returns the exit code. */
export async function runResetCli(
  args: string[],
  io: {
    out: (line: string) => void;
    recover: (username: string) => Promise<RecoveryOutcome>;
  },
): Promise<number> {
  const [username, ...extra] = args;
  if (!username || extra.length > 0) {
    io.out('Usage: reset-two-factor <username>');
    return 2;
  }
  const outcome = await io.recover(username);
  if (outcome === 'no_such_person') {
    io.out(`There is no one called ${username}.`);
    return 1;
  }
  if (outcome === 'not_enabled') {
    io.out(`Two-factor sign-in is not on for ${username}, so nothing was changed.`);
    return 1;
  }
  io.out(`Two-factor sign-in is now off for ${username}, and they have been signed out.`);
  io.out('They can sign in with their password, then set two-factor up again in Settings.');
  return 0;
}
