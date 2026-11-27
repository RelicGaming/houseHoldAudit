/** Sign-in and account security events (Audit Log Spec §4). They never carry a diff. */
import type { JsonValue } from '@hha/shared';
import { appendAudit } from '../audit/append.js';
import type { Tx } from '../db/client.js';
import type { Client } from './sessions.js';

export async function appendAuthEvent(
  tx: Tx,
  event: {
    action: string;
    /** Null when nobody could be identified; what they typed is deliberately not kept. */
    user: { id: string; username: string } | null;
    summary: string;
    client: Client;
    meta?: { [key: string]: JsonValue };
  },
): Promise<void> {
  const { user, client } = event;
  await appendAudit(tx, {
    actor: user ? { id: user.id, username: user.username } : { id: null, username: 'anonymous' },
    entity: { type: 'user', id: user?.id ?? 'unknown' },
    action: event.action,
    summary: event.summary,
    diff: { before: null, after: null },
    meta: { ip: client.ip, user_agent: client.userAgent, ...event.meta },
  });
}
