/** Where each person gets each kind of notification. Until they choose, the defaults apply. */
import { inArray } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { notificationPrefs } from '../db/schema.js';
import type { NotificationEvent } from './events.js';

export interface Pref {
  inApp: boolean;
  ntfy: boolean;
  homeAssistant: boolean;
}

const PUSHED_BY_DEFAULT: NotificationEvent[] = [
  'vote_needed',
  'vote_decided',
  'bill_due',
  'bill_overdue',
  'chain_verify_failed',
];

export function defaultPref(event: NotificationEvent): Pref {
  const pushed = PUSHED_BY_DEFAULT.includes(event);
  return { inApp: true, ntfy: pushed, homeAssistant: pushed };
}

export async function prefsOf(db: Db | Tx, userIds: string[]) {
  const rows = await db
    .select()
    .from(notificationPrefs)
    .where(inArray(notificationPrefs.userId, userIds));
  return (userId: string, event: NotificationEvent): Pref => {
    const row = rows.find((r) => r.userId === userId && r.event === event);
    return row
      ? { inApp: row.inApp, ntfy: row.ntfy, homeAssistant: row.homeAssistant }
      : defaultPref(event);
  };
}
