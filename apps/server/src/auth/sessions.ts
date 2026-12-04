/**
 * Server-side sessions (ADR-005). The cookie holds a random token; the database holds only
 * its SHA-256, so a copy of the database cannot be used to sign in.
 */
import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { household, sessions, users } from '../db/schema.js';

const DAY_MS = 86_400_000;
/** How stale last_seen_at may get before a request refreshes it. */
const TOUCH_AFTER_MS = 60_000;

export interface Client {
  ip: string;
  userAgent: string;
}

export interface SignedInUser {
  id: string;
  username: string;
  displayName: string;
  role: 'admin' | 'member';
  totpEnabled: boolean;
}

/**
 * `needs-code`: the password was right but the one-time code has not been given.
 * `needs-enrolment`: the household requires two-factor and this person has not set it up.
 */
export type Stage = 'full' | 'needs-code' | 'needs-enrolment';

export interface AuthContext {
  sessionId: string;
  user: SignedInUser;
  stage: Stage;
}

const hashToken = (token: string) => createHash('sha256').update(token).digest();

/** Not revoked, not past its absolute expiry, and used recently enough. */
const live = (idleDays: number) =>
  and(
    isNull(sessions.revokedAt),
    gt(sessions.expiresAt, new Date()),
    gt(sessions.lastSeenAt, new Date(Date.now() - idleDays * DAY_MS)),
  );

export async function createSession(
  tx: Tx,
  userId: string,
  client: Client,
  {
    lifetimeMs,
    mfaPassed,
    viaSso = false,
  }: { lifetimeMs: number; mfaPassed: boolean; viaSso?: boolean },
): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const now = new Date();
  await tx.insert(sessions).values({
    tokenHash: hashToken(token),
    userId,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + lifetimeMs),
    mfaPassed,
    viaSso,
    ip: client.ip,
    userAgent: client.userAgent,
  });
  return token;
}

export async function findSession(
  db: Db,
  token: string,
  idleDays: number,
): Promise<AuthContext | null> {
  const [row] = await db
    .select({
      sessionId: sessions.id,
      lastSeenAt: sessions.lastSeenAt,
      id: users.id,
      username: users.username,
      displayName: users.displayName,
      role: users.role,
      totpEnabledAt: users.totpEnabledAt,
      mfaPassed: sessions.mfaPassed,
      viaSso: sessions.viaSso,
      requireTotp: household.requireTotp,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .innerJoin(household, sql`true`)
    .where(
      and(eq(sessions.tokenHash, hashToken(token)), live(idleDays), eq(users.status, 'active')),
    );
  if (!row) return null;

  if (Date.now() - row.lastSeenAt.getTime() > TOUCH_AFTER_MS) {
    await db.update(sessions).set({ lastSeenAt: new Date() }).where(eq(sessions.id, row.sessionId));
  }
  const { sessionId, id, username, displayName, role } = row;
  const totpEnabled = row.totpEnabledAt !== null;
  let stage: Stage = 'full';
  if (totpEnabled && !row.mfaPassed) stage = 'needs-code';
  // A sign-in at the provider has had whatever checks the provider asks of people.
  if (!totpEnabled && row.requireTotp && !row.viaSso) stage = 'needs-enrolment';
  return {
    sessionId,
    stage,
    user: { id, username, displayName, role: role as SignedInUser['role'], totpEnabled },
  };
}

/** A user's signed-in devices. With two-factor on, half-finished sign-ins are not devices. */
export function listSessions(db: Db, user: SignedInUser, idleDays: number) {
  return db
    .select({
      id: sessions.id,
      createdAt: sessions.createdAt,
      lastSeenAt: sessions.lastSeenAt,
      ip: sessions.ip,
      userAgent: sessions.userAgent,
    })
    .from(sessions)
    .where(
      and(
        eq(sessions.userId, user.id),
        live(idleDays),
        user.totpEnabled ? eq(sessions.mfaPassed, true) : undefined,
      ),
    )
    .orderBy(desc(sessions.createdAt));
}

/** Revokes one of the user's own sessions. False when there was no such live session. */
export async function revokeSession(tx: Tx, userId: string, sessionId: string): Promise<boolean> {
  const revoked = await tx
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId), isNull(sessions.revokedAt)))
    .returning({ id: sessions.id });
  return revoked.length > 0;
}

/** Revokes every session of a user, optionally keeping one. Returns how many ended. */
export async function revokeAllSessions(tx: Tx, userId: string, keep?: string): Promise<number> {
  const revoked = await tx
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(sessions.userId, userId),
        isNull(sessions.revokedAt),
        keep ? ne(sessions.id, keep) : undefined,
      ),
    )
    .returning({ id: sessions.id });
  return revoked.length;
}
