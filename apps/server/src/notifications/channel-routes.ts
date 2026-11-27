/**
 * Where notifications can be pushed (admins). The topic, token and webhook id are stored
 * encrypted and never sent back or logged: to change one, remove the channel and add another.
 */
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { changedFields, type Recorded } from '../audit/changes.js';
import type { AppConfig } from '../config.js';
import { createSecretBox } from '../crypto/secret-box.js';
import type { Db, Tx } from '../db/client.js';
import { recordedTransaction } from '../db/ledger-tx.js';
import { notificationChannels, users } from '../db/schema.js';
import { errorBody, Refused, refusals, refuse } from '../http/errors.js';
import { idParams, nameField } from '../http/fields.js';
import { openConfig, push, sealConfig, type ChannelType } from './send.js';

type Row = typeof notificationChannels.$inferSelect;

const serverUrl = z
  .url({ protocol: /^https?$/ })
  .max(300)
  .transform((url) => url.replace(/\/+$/, ''));
const word = (max: number) => z.string().regex(new RegExp(`^[A-Za-z0-9_-]{1,${max}}$`));
const shared = { name: nameField, userId: z.uuid().nullable().default(null), serverUrl };
const newChannel = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('ntfy'),
    ...shared,
    topic: word(64),
    token: z.string().trim().max(200).optional(),
  }),
  z.object({ type: z.literal('home_assistant'), ...shared, webhookId: word(128) }),
]);

const channel = z.object({
  id: z.string(),
  type: z.enum(['ntfy', 'home_assistant']),
  name: z.string(),
  userId: z.string().nullable(),
  enabled: z.boolean(),
  /** The server's address; nothing secret. */
  target: z.string(),
});

const admin = { config: { access: 'admin' as const } };

export const channelRoutes: FastifyPluginAsyncZod<{ db: Db; config: AppConfig }> = async (
  app,
  { db, config },
) => {
  // Without the key nothing can be stored or read, so there are no channel routes.
  if (!config.APP_ENCRYPTION_KEY) return;
  const box = createSecretBox(config.APP_ENCRYPTION_KEY);
  const one = z.object({ channel });
  const url = '/api/v1/notification-channels';

  const view = (row: Row): z.infer<typeof channel> => ({
    id: row.id,
    type: row.type as ChannelType,
    name: row.name,
    userId: row.userId,
    enabled: row.enabled,
    target: openConfig(box, row.configEnc).serverUrl,
  });
  const recorded = (row: Row): Recorded => ({
    type: row.type,
    name: row.name,
    user_id: row.userId,
    enabled: row.enabled,
    target: view(row).target,
  });
  const find = async (tx: Db | Tx, id: string) => {
    const [row] = await tx
      .select()
      .from(notificationChannels)
      .where(and(eq(notificationChannels.id, id), isNull(notificationChannels.removedAt)));
    if (!row) throw new Refused(404, 'not_found', 'No such channel.');
    return row;
  };

  app.get(
    url,
    { ...admin, schema: { response: { 200: z.object({ channels: z.array(channel) }) } } },
    async () => {
      const rows = await db
        .select()
        .from(notificationChannels)
        .where(isNull(notificationChannels.removedAt))
        .orderBy(asc(notificationChannels.id));
      return { channels: rows.map(view) };
    },
  );

  app.post(
    url,
    { ...admin, schema: { body: newChannel, response: { 201: one, ...refusals } } },
    async (req, reply) => {
      const actor = req.auth!.user;
      const { type, name, userId, ...connection } = req.body;
      try {
        const row = await recordedTransaction(db, actor, async (tx, record) => {
          if (userId) {
            const [person] = await tx
              .select({ id: users.id })
              .from(users)
              .where(eq(users.id, userId));
            if (!person) throw new Refused(400, 'unknown_person', 'No such person.');
          }
          const [created] = await tx
            .insert(notificationChannels)
            .values({
              type,
              name,
              userId,
              configEnc: sealConfig(box, connection),
              createdBy: actor.id,
              updatedBy: actor.id,
            })
            .returning();
          record({
            entity: { type: 'notification_channel', id: created!.id },
            action: 'notification.channel_created',
            summary: `${actor.displayName} added the notification channel "${name}"`,
            diff: { before: null, after: recorded(created!) },
          });
          return created!;
        });
        return reply.code(201).send({ channel: view(row) });
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.patch(
    `${url}/:id`,
    {
      ...admin,
      schema: {
        params: idParams,
        body: z.strictObject({ name: nameField.optional(), enabled: z.boolean().optional() }),
        response: { 200: one, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      try {
        const row = await recordedTransaction(db, actor, async (tx, record) => {
          const current = await find(tx, req.params.id);
          const next = { ...current, ...req.body } as Row;
          const changed = changedFields(recorded(current), recorded(next));
          if (!changed) return current;
          const [saved] = await tx
            .update(notificationChannels)
            .set({ ...req.body, updatedAt: new Date(), updatedBy: actor.id })
            .where(eq(notificationChannels.id, current.id))
            .returning();
          record({
            entity: { type: 'notification_channel', id: current.id },
            action: 'notification.channel_updated',
            summary: `${actor.displayName} changed the notification channel "${saved!.name}"`,
            diff: changed.diff,
          });
          return saved!;
        });
        return { channel: view(row) };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.delete(
    `${url}/:id`,
    { ...admin, schema: { params: idParams, response: { 204: z.null(), 404: errorBody } } },
    async (req, reply) => {
      const actor = req.auth!.user;
      try {
        await recordedTransaction(db, actor, async (tx, record) => {
          const current = await find(tx, req.params.id);
          await tx
            .update(notificationChannels)
            .set({ removedAt: new Date(), updatedAt: new Date(), updatedBy: actor.id })
            .where(eq(notificationChannels.id, current.id));
          record({
            entity: { type: 'notification_channel', id: current.id },
            action: 'notification.channel_removed',
            summary: `${actor.displayName} removed the notification channel "${current.name}"`,
            diff: { before: recorded(current), after: null },
          });
        });
        return reply.code(204).send(null);
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.post(
    `${url}/:id/test`,
    {
      ...admin,
      schema: {
        params: idParams,
        response: {
          200: z.object({ ok: z.boolean(), error: z.string().nullable() }),
          404: errorBody,
        },
      },
    },
    async (req, reply) => {
      try {
        const row = await find(db, req.params.id);
        try {
          await push(row.type as ChannelType, openConfig(box, row.configEnc), {
            event: 'test',
            title: `Test from ${config.APP_NAME}`,
            body: 'If you can read this, notifications work.',
            url: config.APP_BASE_URL,
          });
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
        return { ok: true, error: null };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );
};
