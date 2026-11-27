/** Putting something in people's inboxes, inside the transaction of whatever happened. */
import { and, eq, inArray, ne } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { notifications, users } from '../db/schema.js';

export const EVENTS = [
  'vote_needed',
  'vote_decided',
  'bill_due',
  'bill_overdue',
  'note_question',
  'note_change_request',
  'chain_verify_failed',
] as const;
export type NotificationEvent = (typeof EVENTS)[number];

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
      })),
    )
    .onConflictDoNothing()
    .returning({ id: notifications.id });
  return added.length;
}

export const chainFailed = (problemSeq: number): Notice => ({
  event: 'chain_verify_failed',
  title: 'The audit log does not check out',
  body: `From entry #${problemSeq}.`,
  link: '/audit',
  key: `chain:${problemSeq}`,
});
