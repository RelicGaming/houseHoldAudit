/** Your own inbox. Reading it changes nothing the household records, so it is not audited. */
import { and, count, desc, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { notifications } from '../db/schema.js';
import { errorBody } from '../http/errors.js';
import { idParams } from '../http/fields.js';
import { EVENTS, type NotificationEvent } from './notify.js';

const SHOWN = 50;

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
      const mine = eq(notifications.userId, req.auth!.user.id);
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
};
