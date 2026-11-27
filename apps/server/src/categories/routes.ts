/** Categories for money and projects. Admins manage them; they are archived, not deleted. */
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { appendAudit } from '../audit/append.js';
import { changedFields, type Recorded } from '../audit/changes.js';
import type { Db, Tx } from '../db/client.js';
import { categories } from '../db/schema.js';
import { Refused, refusals, refuse } from '../http/errors.js';
import { idParams, nameField } from '../http/fields.js';

type CategoryRow = typeof categories.$inferSelect;

const appliesTo = z.enum(['money', 'project']);
const category = z.object({
  id: z.string(),
  name: z.string(),
  appliesTo,
  archived: z.boolean(),
});

const toCategory = (row: CategoryRow): z.infer<typeof category> => ({
  id: row.id,
  name: row.name,
  appliesTo: row.appliesTo as z.infer<typeof appliesTo>,
  archived: row.archivedAt !== null,
});

const recorded = (row: CategoryRow): Recorded => ({
  name: row.name,
  applies_to: row.appliesTo,
  archived: row.archivedAt !== null,
});

async function checkNameFree(tx: Tx, name: string, use: string, exceptId?: string) {
  const [taken] = await tx
    .select({ id: categories.id })
    .from(categories)
    .where(
      and(
        eq(categories.appliesTo, use),
        sql`lower(${categories.name}) = lower(${name})`,
        exceptId ? ne(categories.id, exceptId) : undefined,
      ),
    );
  if (taken) throw new Refused(409, 'name_taken', 'There is already a category with that name.');
}

export const categoryRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const admin = { config: { access: 'admin' as const } };
  const one = z.object({ category });

  app.get(
    '/api/v1/categories',
    { schema: { response: { 200: z.object({ categories: z.array(category) }) } } },
    async () => {
      const rows = await db
        .select()
        .from(categories)
        .orderBy(asc(categories.appliesTo), asc(categories.name));
      return { categories: rows.map(toCategory) };
    },
  );

  app.post(
    '/api/v1/categories',
    {
      ...admin,
      schema: {
        body: z.object({ name: nameField, appliesTo }),
        response: { 201: one, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      try {
        const row = await db.transaction(async (tx) => {
          await checkNameFree(tx, req.body.name, req.body.appliesTo);
          const [created] = await tx
            .insert(categories)
            .values({ ...req.body, createdBy: actor.id, updatedBy: actor.id })
            .returning();
          await appendAudit(tx, {
            actor: { id: actor.id, username: actor.username },
            entity: { type: 'category', id: created!.id },
            action: 'category.created',
            summary: `${actor.displayName} added the category "${created!.name}"`,
            diff: { before: null, after: recorded(created!) },
          });
          return created!;
        });
        return reply.code(201).send({ category: toCategory(row) });
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.patch(
    '/api/v1/categories/:id',
    {
      ...admin,
      schema: {
        params: idParams,
        body: z.strictObject({ name: nameField, archived: z.boolean() }).partial(),
        response: { 200: one, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      try {
        const row = await db.transaction(async (tx) => {
          const [current] = await tx
            .select()
            .from(categories)
            .where(eq(categories.id, req.params.id))
            .for('update');
          if (!current) throw new Refused(404, 'not_found', 'No such category.');
          const { archived, name } = req.body;
          const next: CategoryRow = { ...current, name: name ?? current.name };
          if (archived !== undefined)
            next.archivedAt = archived ? (current.archivedAt ?? new Date()) : null;
          const changes = changedFields(recorded(current), recorded(next));
          if (!changes) return current;
          if (changes.keys.includes('name')) {
            await checkNameFree(tx, next.name, current.appliesTo, current.id);
          }

          await tx
            .update(categories)
            .set({ ...next, updatedAt: new Date(), updatedBy: actor.id })
            .where(eq(categories.id, current.id));
          const archiving = changes.keys.includes('archived') && next.archivedAt !== null;
          await appendAudit(tx, {
            actor: { id: actor.id, username: actor.username },
            entity: { type: 'category', id: current.id },
            action: archiving ? 'category.archived' : 'category.updated',
            summary: `${actor.displayName} ${archiving ? 'archived' : 'changed'} the category "${next.name}"`,
            diff: changes.diff,
          });
          return next;
        });
        return { category: toCategory(row) };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );
};
