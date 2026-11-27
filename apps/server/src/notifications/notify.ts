/**
 * Putting something in people's inboxes, and queueing it for their channels, inside the
 * transaction of whatever happened. Sending comes afterwards (send.ts), so a push that fails
 * never holds up a change.
 */
import { and, eq, inArray, isNull, ne } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import {
  notificationChannels,
  notificationDeliveries,
  notifications,
  users,
} from '../db/schema.js';
import type { NotificationEvent } from './events.js';
import { prefsOf } from './prefs.js';

export interface Notice {
  event: NotificationEvent;
  title: string;
  body?: string;
  /** The screen that shows what it is about. */
  link: string;
  /** What it is about: each person is told once per key. */
  key: string;
}

/** Tells everyone who can sign in, or just `only`, leaving out `except`. Returns how many. */
export async function notify(
  db: Db | Tx,
  notice: Notice,
  to: { only?: string[]; except?: string | null } = {},
): Promise<number> {
  if (to.only?.length === 0) return 0;
  const people = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.status, 'active'),
        to.only ? inArray(users.id, to.only) : undefined,
        to.except ? ne(users.id, to.except) : undefined,
      ),
    );
  if (people.length === 0) return 0;
  const pref = await prefsOf(
    db,
    people.map((p) => p.id),
  );
  const added = await db
    .insert(notifications)
    .values(
      people.map((p) => ({
        userId: p.id,
        event: notice.event,
        title: notice.title,
        body: notice.body ?? '',
        link: notice.link,
        dedupeKey: notice.key,
        inApp: pref(p.id, notice.event).inApp,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: notifications.id, userId: notifications.userId });
  if (added.length === 0) return 0;

  const channels = await db
    .select()
    .from(notificationChannels)
    .where(and(eq(notificationChannels.enabled, true), isNull(notificationChannels.removedAt)));
  for (const channel of channels) {
    const wants = channel.type === 'ntfy' ? 'ntfy' : 'homeAssistant';
    // A person's channel carries only their own; the household's, what anyone wants pushed.
    const first = added.find(
      (n) =>
        (channel.userId === null || channel.userId === n.userId) &&
        pref(n.userId, notice.event)[wants],
    );
    if (!first) continue;
    await db
      .insert(notificationDeliveries)
      .values({ notificationId: first.id, channelId: channel.id, dedupeKey: notice.key })
      .onConflictDoNothing();
  }
  return added.length;
}

export const chainFailed = (problemSeq: number): Notice => ({
  event: 'chain_verify_failed',
  title: 'The audit log does not check out',
  body: `From entry #${problemSeq}.`,
  link: '/audit',
  key: `chain:${problemSeq}`,
});
