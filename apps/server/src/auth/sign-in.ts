import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { totpRecoveryCodes, users } from '../db/schema.js';
import { appendAuthEvent } from './events.js';
import { lockoutMs } from './lockout.js';
import { hashPassword, verifyPassword } from './password.js';
import { hashRecoveryCode } from './recovery-codes.js';
import {
  createSession,
  revokeSession,
  type AuthContext,
  type Client,
  type SignedInUser,
} from './sessions.js';
import { verifyTotp } from './totp.js';

/** How long someone has to enter their code after the password. */
const CODE_WINDOW_MS = 5 * 60_000;
const DAY_MS = 86_400_000;

let dummy: Promise<string> | undefined;
/** Verifying against this costs the same as a real check, so timing does not reveal usernames. */
const spendTime = async (password: string) => {
  dummy ??= hashPassword('no account uses this password');
  await verifyPassword(await dummy, password);
};

type UserRow = typeof users.$inferSelect;

const isLocked = (user: UserRow) => user.lockedUntil !== null && user.lockedUntil > new Date();

const signedInUser = (user: UserRow): SignedInUser => ({
  id: user.id,
  username: user.username,
  displayName: user.displayName,
  role: user.role as SignedInUser['role'],
  totpEnabled: user.totpEnabledAt !== null,
});

/** Locking the row puts guesses for one account in single file, so lockout is exact. */
async function lockUser(tx: Tx, id: string): Promise<UserRow> {
  const [user] = await tx.select().from(users).where(eq(users.id, id)).for('update');
  return user!;
}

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

/** A wrong password or code: count it, pause the account if there have been too many. */
async function countFailure(tx: Tx, user: UserRow, client: Client, reason: string): Promise<null> {
  const failures = user.failedLogins + 1;
  const pause = lockoutMs(failures);
  await tx
    .update(users)
    .set({ failedLogins: failures, lockedUntil: pause ? new Date(Date.now() + pause) : null })
    .where(eq(users.id, user.id));
  return fail(tx, user, client, reason);
}

async function finish(tx: Tx, user: UserRow, client: Client, maxDays: number) {
  await tx
    .update(users)
    .set({ failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() })
    .where(eq(users.id, user.id));
  const token = await createSession(tx, user.id, client, {
    lifetimeMs: maxDays * DAY_MS,
    mfaPassed: user.totpEnabledAt !== null,
  });
  await appendAuthEvent(tx, {
    action: 'auth.login',
    user,
    summary: `${user.displayName} signed in`,
    client,
  });
  return { token, user: signedInUser(user) };
}

/** `mfaRequired` means the token only allows entering a code. */
export type SignInResult =
  | { mfaRequired: true; token: string }
  | { mfaRequired: false; token: string; user: SignedInUser }
  | null;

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
    const user = await lockUser(tx, found.id);
    if (user.status !== 'active' || isLocked(user)) {
      await spendTime(password);
      return fail(tx, user, client, isLocked(user) ? 'locked' : 'disabled');
    }
    if (!(await verifyPassword(user.passwordHash, password)))
      return countFailure(tx, user, client, 'wrong_password');

    // With two-factor on, the failure count stays until the code is right too; otherwise
    // knowing the password would reset the count between guesses at the code.
    if (user.totpEnabledAt) {
      const token = await createSession(tx, user.id, client, {
        lifetimeMs: CODE_WINDOW_MS,
        mfaPassed: false,
      });
      return { mfaRequired: true as const, token };
    }
    return { mfaRequired: false as const, ...(await finish(tx, user, client, maxDays)) };
  });
}

export async function completeSignIn(
  db: Db,
  input: {
    session: AuthContext;
    answer: { code: string } | { recoveryCode: string };
    client: Client;
    maxDays: number;
    openSecret: (sealed: Buffer) => Buffer;
  },
) {
  const { session, answer, client } = input;
  return db.transaction(async (tx) => {
    const user = await lockUser(tx, session.user.id);
    if (isLocked(user)) return fail(tx, user, client, 'locked');

    let step: number | null = null;
    let usedRecoveryCode = false;
    if ('code' in answer) {
      step = verifyTotp(
        input.openSecret(user.totpSecretEnc!),
        answer.code,
        new Date(),
        user.totpLastStep,
      );
    } else {
      const used = await tx
        .update(totpRecoveryCodes)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(totpRecoveryCodes.userId, user.id),
            eq(totpRecoveryCodes.codeHash, hashRecoveryCode(answer.recoveryCode)),
            isNull(totpRecoveryCodes.usedAt),
          ),
        )
        .returning({ id: totpRecoveryCodes.id });
      usedRecoveryCode = used.length > 0;
    }
    if (step === null && !usedRecoveryCode) return countFailure(tx, user, client, 'wrong_code');

    if (step !== null) {
      await tx.update(users).set({ totpLastStep: step }).where(eq(users.id, user.id));
    } else {
      await appendAuthEvent(tx, {
        action: 'auth.recovery_code_used',
        user,
        summary: `${user.displayName} used a recovery code`,
        client,
      });
    }
    // A new token for the full session, so the half-signed-in one is worth nothing.
    await revokeSession(tx, user.id, session.sessionId);
    return finish(tx, user, client, input.maxDays);
  });
}
