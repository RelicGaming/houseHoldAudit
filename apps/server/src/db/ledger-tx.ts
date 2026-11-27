/**
 * A money transaction: rows are locked and written first, and the audit events are appended
 * last, all together. Appending takes a household-wide lock, so doing it at the end keeps two
 * transactions from waiting on each other.
 */
import type { AuditActor } from '@hha/shared';
import { appendAudit, type AuditEventInput } from '../audit/append.js';
import type { Db, Tx } from './client.js';

export type Recorder = (event: Omit<AuditEventInput, 'actor'>) => void;

export function recordedTransaction<T>(
  db: Db,
  actor: AuditActor,
  work: (tx: Tx, record: Recorder) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    const events: Omit<AuditEventInput, 'actor'>[] = [];
    const result = await work(tx, (event) => void events.push(event));
    for (const event of events) {
      await appendAudit(tx, { ...event, actor: { id: actor.id, username: actor.username } });
    }
    return result;
  });
}
