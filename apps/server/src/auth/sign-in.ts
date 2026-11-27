import { eq, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { users } from '../db/schema.js';
import { appendAuthEvent } from './events.js';
import { lockoutMs } from './lockout.js';
import { hashPassword, verifyPassword } from './password.js';
import { createSession, type Client, type SignedInUser } from './sessions.js';

let dummy: Promise<string> | undefined;
/** Verifying against this costs the same as a real check, so timing does not reveal usernames. */
const spendTime = async (password: string) => {
  dummy ??= hashPassword('no account uses this password');
  await verifyPassword(await dummy, password);
};

export type SignInResult = { token: string; user: SignedInUser } | null;

type UserRow = typeof users.$inferSelect;

async function fail(tx: Tx, user: UserRow | null, client: Client, reason: string): Promise<null> {
  await appendAuthEvent(tx, {
    action: 'auth.login_failed',
    user,
    summary: user
      ? `Failed sign-in for ${user.username}`
      : 'Failed sign-in for an unknown username',
    client,
    meta: { reason },
  });
  return null;
}

export async function signIn(
  db: Db,
  credentials: { username: string; password: string },
  client: Client,
  maxDays: number,
): Promise<SignInResult> {
  const { username, password } = credentials;
  const [found] = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.username}::text) = lower(${username})`);
  if (!found) {
    await spendTime(password);
    return db.transaction((tx) => fail(tx, null, client, 'unknown_user'));
  }

  return db.transaction(async (tx) => {
    // Locking the row puts guesses for one account in single file, so lockout is exact.
    const [user] = await tx.select().from(users).where(eq(users.id, found.id)).for('update');
    if (!user) return null;

    const locked = user.lockedUntil !== null && user.lockedUntil > new Date();
    if (user.status !== 'active' || locked) {
      await spendTime(password);
      return fail(tx, user, client, locked ? 'locked' : 'disabled');
    }

    if (!(await verifyPassword(user.passwordHash, password))) {
      const failures = user.failedLogins + 1;
      const pause = lockoutMs(failures);
      await tx
        .update(users)
        .set({ failedLogins: failures, lockedUntil: pause ? new Date(Date.now() + pause) : null })
        .where(eq(users.id, user.id));
      return fail(tx, user, client, 'wrong_password');
    }

    await tx
      .update(users)
      .set({ failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() })
      .where(eq(users.id, user.id));
    const token = await createSession(tx, user.id, client, maxDays);
    await appendAuthEvent(tx, {
      action: 'auth.login',
      user,
      summary: `${user.displayName} signed in`,
      client,
    });
    const { id, displayName, role } = user;
    return {
      token,
      user: { id, username: user.username, displayName, role: role as SignedInUser['role'] },
    };
  });
}
