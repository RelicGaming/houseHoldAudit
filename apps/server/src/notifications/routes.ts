/**
 * Your own inbox and choices. Reading the inbox changes nothing the household records, so it
 * is not audited; changing where you get things is.
 */
import { and, count, desc, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { changedFields, type Recorded } from '../audit/changes.js';
import type { Db, Tx } from '../db/client.js';
import { recordedTransaction } from '../db/ledger-tx.js';
import { notificationPrefs, notifications } from '../db/schema.js';
import { errorBody } from '../http/errors.js';
import { idParams } from '../http/fields.js';
import { EVENTS, type NotificationEvent } from './events.js';
import { prefsOf } from './prefs.js';

const SHOWN = 50;

const pref = z.object({
  event: z.enum(EVENTS),
  inApp: z.boolean(),
  ntfy: z.boolean(),
  homeAssistant: z.boolean(),
});
const prefList = z.object({ prefs: z.array(pref) });

async function listPrefs(db: Db | Tx, userId: string) {
  const of = await prefsOf(db, [userId]);
  return EVENTS.map((event) => ({ event, ...of(userId, event) }));
}

const recorded = (list: z.infer<typeof pref>[]): Recorded =>
  Object.fromEntries(
    list.map((p) => [p.event, { in_app: p.inApp, ntfy: p.ntfy, home_assistant: p.homeAssistant }]),
  );

const notification = z.object({
  id: z.string(),
  event: z.enum(EVENTS),
  title: z.string(),
  body: z.string(),
  link: z.string(),
  createdAt: z.string(),
  read: z.boolean(),
});

export const notificationRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get(
    '/api/v1/notifications',
    {
      schema: {
        response: { 200: z.object({ unread: z.number(), notifications: z.array(notification) }) },
      },
    },
    async (req) => {
      const mine = and(eq(notifications.userId, req.auth!.user.id), eq(notifications.inApp, true));
      const rows = await db
        .select()
        .from(notifications)
        .where(mine)
        .orderBy(desc(notifications.id))
        .limit(SHOWN);
      const [unread] = await db
        .select({ n: count() })
        .from(notifications)
        .where(and(mine, isNull(notifications.readAt)));
      return {
        unread: unread!.n,
        notifications: rows.map((n) => ({
          id: n.id,
          event: n.event as NotificationEvent,
          title: n.title,
          body: n.body,
          link: n.link,
          createdAt: n.createdAt.toISOString(),
          read: n.readAt !== null,
        })),
      };
    },
  );

  app.post(
    '/api/v1/notifications/:id/read',
    { schema: { params: idParams, response: { 204: z.null(), 404: errorBody } } },
    async (req, reply) => {
      const [row] = await db
        .update(notifications)
        .set({ readAt: new Date() })
        .where(
          and(eq(notifications.id, req.params.id), eq(notifications.userId, req.auth!.user.id)),
        )
        .returning({ id: notifications.id });
      if (!row) {
        return reply.code(404).send({ error: 'not_found', message: 'No such notification.' });
      }
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/api/v1/notifications/read-all',
    { schema: { response: { 204: z.null() } } },
    async (req, reply) => {
      await db
        .update(notifications)
        .set({ readAt: new Date() })
        .where(and(eq(notifications.userId, req.auth!.user.id), isNull(notifications.readAt)));
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/api/v1/notifications/prefs',
    { schema: { response: { 200: prefList } } },
    async (req) => ({ prefs: await listPrefs(db, req.auth!.user.id) }),
  );

  app.put(
    '/api/v1/notifications/prefs',
    { schema: { body: prefList, response: { 200: prefList } } },
    async (req) => {
      const actor = req.auth!.user;
      return recordedTransaction(db, actor, async (tx, record) => {
        const before = await listPrefs(tx, actor.id);
        for (const { event, ...choice } of req.body.prefs) {
          await tx
            .insert(notificationPrefs)
            .values({ userId: actor.id, event, ...choice })
            .onConflictDoUpdate({
              target: [notificationPrefs.userId, notificationPrefs.event],
              set: choice,
            });
        }
        const after = await listPrefs(tx, actor.id);
        const changed = changedFields(recorded(before), recorded(after));
        if (changed) {
          record({
            entity: { type: 'notification_prefs', id: actor.id },
            action: 'notification.prefs_changed',
            summary: `${actor.displayName} changed their notification choices`,
            diff: changed.diff,
          });
        }
        return { prefs: after };
      });
    },
  );
};
