/** Loan and offset movements. Any member may record, reverse and correct them. */
import { and, desc, eq, getTableColumns, gte, inArray, lte, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { recordedTransaction } from '../db/ledger-tx.js';
import { mortgageOffsetEntries } from '../db/schema.js';
import { Refused, refusals, refuse } from '../http/errors.js';
import { centsField, dateField, idParams } from '../http/fields.js';
import {
  addMovement,
  checkDepositor,
  lockMovement,
  movementAccount,
  replaceMovement,
  reverseMovement,
  type Leg,
} from './service.js';

const table = mortgageOffsetEntries;
const reversal = alias(table, 'reversal');
const replacement = alias(table, 'replacement');

const movement = z.object({
  id: z.string(),
  entryDate: z.string(),
  accountId: z.string(),
  amountCents: z.number(),
  kind: z.string(),
  transferGroupId: z.string().nullable(),
  principalCents: z.number().nullable(),
  interestCents: z.number().nullable(),
  paidByUserId: z.string().nullable(),
  financialEntryId: z.string().nullable(),
  reversesEntryId: z.string().nullable(),
  replacesEntryId: z.string().nullable(),
  reversedByEntryId: z.string().nullable(),
  replacedByEntryId: z.string().nullable(),
  description: z.string(),
});

const listQuery = z.object({
  accountId: z.uuid().optional(),
  from: dateField.optional(),
  to: dateField.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}_[0-9a-f-]{36}$/)
    .optional(),
});

const select = (db: Db) =>
  db
    .select({
      ...getTableColumns(table),
      reversedByEntryId: reversal.id,
      replacedByEntryId: replacement.id,
    })
    .from(table)
    .leftJoin(reversal, eq(reversal.reversesEntryId, table.id))
    .leftJoin(replacement, eq(replacement.replacesEntryId, table.id));

/** In the order they were written: the legs of a movement stay as they were made. */
const read = (db: Db, ids: string[]) => select(db).where(inArray(table.id, ids)).orderBy(table.id);

const description = z.string().trim().max(1000);
const amount = centsField.positive();

/** What each kind typed in by hand may touch, and which way it moves that account. */
const SINGLE = {
  offset_deposit: { offset: 1 },
  offset_withdrawal: { offset: -1 },
  interest: { loan: 1 },
  fee: { loan: 1, offset: -1 },
  redraw: { loan: 1 },
} as const satisfies Record<string, Partial<Record<'loan' | 'offset', 1 | -1>>>;

/** When a repayment says how much was principal and how much interest, they make it up. */
function checkParts(
  amountCents: number,
  principalCents: number | null,
  interestCents: number | null,
) {
  if (principalCents === null && interestCents === null) return;
  if ((principalCents ?? 0) + (interestCents ?? 0) !== amountCents) {
    throw new Refused(400, 'bad_split', 'Principal and interest must add up to it.');
  }
}

const noPayer = () =>
  new Refused(400, 'no_payer_here', 'Only money someone puts in has a person against it.');

export const mortgageRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const many = z.object({ entries: z.array(movement) });

  app.get(
    '/api/v1/mortgage-offset-entries',
    {
      schema: {
        querystring: listQuery,
        response: { 200: many.extend({ nextCursor: z.string().nullable() }) },
      },
    },
    async (req) => {
      const { accountId, from, to, limit, cursor } = req.query;
      const [afterDate, afterId] = cursor?.split('_') ?? [];
      const found = await select(db)
        .where(
          and(
            accountId ? eq(table.accountId, accountId) : undefined,
            from ? gte(table.entryDate, from) : undefined,
            to ? lte(table.entryDate, to) : undefined,
            afterDate
              ? sql`(${table.entryDate}, ${table.id}) < (${afterDate}::date, ${afterId}::uuid)`
              : undefined,
          ),
        )
        .orderBy(desc(table.entryDate), desc(table.id))
        .limit(limit + 1);
      const entries = found.slice(0, limit);
      const last = entries.at(-1);
      return {
        entries,
        nextCursor: found.length > limit && last ? `${last.entryDate}_${last.id}` : null,
      };
    },
  );

  app.post(
    '/api/v1/mortgage-offset-entries',
    {
      schema: {
        body: z.object({
          entryDate: dateField,
          accountId: z.uuid(),
          kind: z.enum(['offset_deposit', 'offset_withdrawal', 'interest', 'fee', 'redraw']),
          amountCents: amount,
          description: description.default(''),
          paidByUserId: z.uuid().nullable().default(null),
          /** For a redraw: the offset account the money lands in. */
          intoAccountId: z.uuid().nullable().default(null),
        }),
        response: { 201: many, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const body = req.body;
      try {
        const rows = await recordedTransaction(db, actor, async (tx, record) => {
          const signs: Partial<Record<string, 1 | -1>> = SINGLE[body.kind];
          const account = await movementAccount(tx, body.accountId, Object.keys(signs));
          if (body.paidByUserId && body.kind !== 'offset_deposit') throw noPayer();
          await checkDepositor(tx, body.paidByUserId);
          const legs: Leg[] = [
            {
              accountId: account.id,
              kind: body.kind,
              amountCents: signs[account.type]! * body.amountCents,
              paidByUserId: body.paidByUserId,
            },
          ];
          if (body.intoAccountId) {
            if (body.kind !== 'redraw') {
              throw new Refused(400, 'wrong_account', 'Only a redraw goes into a second account.');
            }
            const into = await movementAccount(tx, body.intoAccountId, ['offset']);
            legs.push({ accountId: into.id, kind: 'redraw', amountCents: body.amountCents });
          }
          return addMovement(tx, record, actor, body, legs);
        });
        return reply.code(201).send({
          entries: await read(
            db,
            rows.map((r) => r.id),
          ),
        });
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.post(
    '/api/v1/mortgage/repayments',
    {
      schema: {
        body: z.object({
          entryDate: dateField,
          loanAccountId: z.uuid(),
          /** The offset it came out of, or null when someone paid it from their own money. */
          fromAccountId: z.uuid().nullable().default(null),
          amountCents: amount,
          extra: z.boolean().default(false),
          principalCents: centsField.nonnegative().nullable().default(null),
          interestCents: centsField.nonnegative().nullable().default(null),
          paidByUserId: z.uuid().nullable().default(null),
          description: description.default(''),
        }),
        response: { 201: many, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const body = req.body;
      try {
        const rows = await recordedTransaction(db, actor, async (tx, record) => {
          const { principalCents, interestCents } = body;
          checkParts(body.amountCents, principalCents, interestCents);
          if (body.fromAccountId && body.paidByUserId) throw noPayer();
          await checkDepositor(tx, body.paidByUserId);
          const kind = body.extra ? 'extra_repayment' : 'repayment';
          const legs: Leg[] = [];
          if (body.fromAccountId) {
            const from = await movementAccount(tx, body.fromAccountId, ['offset']);
            legs.push({ accountId: from.id, kind, amountCents: -body.amountCents });
          }
          const loan = await movementAccount(tx, body.loanAccountId, ['loan']);
          legs.push({
            accountId: loan.id,
            kind,
            amountCents: -body.amountCents,
            principalCents,
            interestCents,
            paidByUserId: body.paidByUserId,
          });
          return addMovement(tx, record, actor, body, legs);
        });
        return reply.code(201).send({
          entries: await read(
            db,
            rows.map((r) => r.id),
          ),
        });
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.patch(
    '/api/v1/mortgage-offset-entries/:id',
    {
      schema: {
        params: idParams,
        body: z.strictObject({ description }),
        response: { 200: z.object({ entry: movement }), ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const { id } = req.params;
      try {
        await recordedTransaction(db, actor, async (tx, record) => {
          const [current] = await tx.select().from(table).where(eq(table.id, id)).for('update');
          if (!current) throw new Refused(404, 'not_found', 'No such movement.');
          if (current.description === req.body.description) return;
          await tx
            .update(table)
            .set({ description: req.body.description, updatedAt: new Date(), updatedBy: actor.id })
            .where(eq(table.id, id));
          record({
            entity: { type: 'mortgage_entry', id },
            action: 'mortgage_entry.details_edited',
            summary: `${actor.displayName} edited the details of a movement`,
            diff: {
              before: { description: current.description },
              after: { description: req.body.description },
            },
          });
        });
        const [entry] = await read(db, [id]);
        return { entry: entry! };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.post(
    '/api/v1/mortgage-offset-entries/:id/reverse',
    {
      schema: {
        params: idParams,
        body: z.object({ reason: description.default('') }),
        response: { 201: many, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      try {
        const rows = await recordedTransaction(db, actor, async (tx, record) => {
          const legs = await lockMovement(tx, req.params.id);
          return reverseMovement(tx, record, actor, legs, req.body.reason);
        });
        return reply.code(201).send({
          entries: await read(
            db,
            rows.map((r) => r.id),
          ),
        });
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.post(
    '/api/v1/mortgage-offset-entries/:id/correct',
    {
      schema: {
        params: idParams,
        body: z.object({
          entryDate: dateField,
          amountCents: amount,
          description: description.default(''),
          principalCents: centsField.nonnegative().nullable().default(null),
          interestCents: centsField.nonnegative().nullable().default(null),
          paidByUserId: z.uuid().nullable().default(null),
        }),
        response: {
          201: z.object({ reversals: z.array(movement), entries: z.array(movement) }),
          ...refusals,
        },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const body = req.body;
      try {
        const rows = await recordedTransaction(db, actor, async (tx, record) => {
          const legs = await lockMovement(tx, req.params.id);
          checkParts(body.amountCents, body.principalCents, body.interestCents);
          const [first] = legs;
          const takesPayer =
            first!.kind === 'offset_deposit' ||
            (legs.length === 1 && /repayment$/.test(first!.kind));
          if (body.paidByUserId && !takesPayer) throw noPayer();
          await checkDepositor(tx, body.paidByUserId);
          const reversals = await reverseMovement(tx, record, actor, legs, 'Corrected');
          const entries = await replaceMovement(tx, record, actor, legs, body);
          return { reversals, entries };
        });
        return reply.code(201).send({
          reversals: await read(
            db,
            rows.reversals.map((r) => r.id),
          ),
          entries: await read(
            db,
            rows.entries.map((r) => r.id),
          ),
        });
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );
};
