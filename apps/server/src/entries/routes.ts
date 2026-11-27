/** Bills, expenses and income. Any member may record, reverse and correct them. */
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { resplit } from '@hha/shared';
import { carryFiles } from '../attachments/service.js';
import { changedFields, type Recorded } from '../audit/changes.js';
import type { Db } from '../db/client.js';
import { recordedTransaction } from '../db/ledger-tx.js';
import { financialEntries } from '../db/schema.js';
import { Refused, refusals, refuse } from '../http/errors.js';
import { centsField, dateField, idParams } from '../http/fields.js';
import { entryQuery, entrySchema, listEntries, readEntry } from './read.js';
import {
  checkMoneyCategory,
  checkProjectLink,
  createEntry,
  lockForReversal,
  recordedEntry,
  reverseEntry,
  splitsOf,
  type EntryRow,
} from './service.js';

const details = {
  payee: z.string().trim().max(200),
  description: z.string().trim().max(1000),
  categoryId: z.uuid().nullable(),
  projectId: z.uuid().nullable(),
};

export const entryBody = z.object({
  entryDate: dateField,
  accountId: z.uuid(),
  kind: z.enum(['expense', 'income', 'refund']),
  amountCents: centsField.positive(),
  payee: details.payee.default(''),
  description: details.description.default(''),
  categoryId: details.categoryId.default(null),
  /** Left out of a correction: the same project as before. */
  projectId: details.projectId.optional(),
  paidByUserId: z.uuid().nullable().optional(),
  splits: z
    .array(z.object({ userId: z.uuid(), shareCents: centsField.nonnegative() }))
    .max(50)
    .optional(),
});

const editedFields = (row: EntryRow): Recorded => ({
  payee: row.payee,
  description: row.description,
  category_id: row.categoryId,
  project_id: row.projectId,
});

export const entryRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const one = z.object({ entry: entrySchema });

  app.get(
    '/api/v1/entries',
    {
      schema: {
        querystring: entryQuery,
        response: {
          200: z.object({ entries: z.array(entrySchema), nextCursor: z.string().nullable() }),
        },
      },
    },
    async (req) => listEntries(db, req.query),
  );

  app.post(
    '/api/v1/entries',
    { schema: { body: entryBody, response: { 201: one, ...refusals } } },
    async (req, reply) => {
      const actor = req.auth!.user;
      try {
        const row = await recordedTransaction(db, actor, (tx, record) =>
          createEntry(tx, record, actor, req.body),
        );
        return reply.code(201).send({ entry: await readEntry(db, row.id) });
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.patch(
    '/api/v1/entries/:id',
    {
      schema: {
        params: idParams,
        body: z.strictObject(details).partial(),
        response: { 200: one, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      try {
        await recordedTransaction(db, actor, async (tx, record) => {
          const [current] = await tx
            .select()
            .from(financialEntries)
            .where(eq(financialEntries.id, req.params.id))
            .for('update');
          if (!current) throw new Refused(404, 'not_found', 'No such entry.');
          const next: EntryRow = { ...current, ...req.body };
          const changes = changedFields(editedFields(current), editedFields(next));
          if (!changes) return;
          if (changes.keys.includes('category_id')) await checkMoneyCategory(tx, next.categoryId);
          if (changes.keys.includes('project_id')) {
            if (current.kind === 'reversal') {
              throw new Refused(409, 'is_reversal', 'Link the entry that was reversed instead.');
            }
            await checkProjectLink(tx, next.projectId);
          }
          await tx
            .update(financialEntries)
            .set({
              payee: next.payee,
              description: next.description,
              categoryId: next.categoryId,
              projectId: next.projectId,
              updatedAt: new Date(),
              updatedBy: actor.id,
            })
            .where(eq(financialEntries.id, current.id));
          record({
            entity: { type: 'entry', id: current.id },
            action: 'entry.details_edited',
            summary: `${actor.displayName} edited the details of an entry`,
            diff: changes.diff,
          });
        });
        return { entry: await readEntry(db, req.params.id) };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.post(
    '/api/v1/entries/:id/reverse',
    {
      schema: {
        params: idParams,
        body: z.object({ reason: details.description.default('') }),
        response: { 201: one, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      try {
        const row = await recordedTransaction(db, actor, async (tx, record) => {
          const original = await lockForReversal(tx, req.params.id);
          return reverseEntry(tx, record, actor, original, req.body.reason);
        });
        return reply.code(201).send({ entry: await readEntry(db, row.id) });
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.post(
    '/api/v1/entries/:id/correct',
    {
      schema: {
        params: idParams,
        body: entryBody,
        response: { 201: z.object({ reversal: entrySchema, entry: entrySchema }), ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      try {
        const rows = await recordedTransaction(db, actor, async (tx, record) => {
          const original = await lockForReversal(tx, req.params.id);
          if (original.kind === 'adjustment') {
            throw new Refused(409, 'is_adjustment', 'Reverse the adjustment instead.');
          }
          const shares = await splitsOf(tx, original.id);
          const before = recordedEntry(original, shares);
          const undone = await reverseEntry(tx, record, actor, original, 'Corrected');
          const replacement = await createEntry(
            tx,
            record,
            actor,
            {
              ...req.body,
              kind: original.kind === 'bill_payment' ? 'bill_payment' : req.body.kind,
              billInstanceId: original.billInstanceId,
              projectId: req.body.projectId === undefined ? original.projectId : req.body.projectId,
              // Unless told otherwise, shared the way it was before.
              splits:
                req.body.splits ??
                (req.body.kind !== 'income' && shares.length > 0
                  ? resplit(shares, req.body.amountCents)
                  : undefined),
            },
            { original, before },
          );
          await carryFiles(tx, record, actor, original.id, replacement.id);
          return { undone, replacement };
        });
        return reply.code(201).send({
          reversal: await readEntry(db, rows.undone.id),
          entry: await readEntry(db, rows.replacement.id),
        });
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );
};
