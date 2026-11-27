/**
 * Recurring bills and their due dates. Paying one adds an entry to the ledger. When a bill
 * falls due is fixed once it is added: to change that, switch it off and add another.
 */
import { and, asc, eq, gte, inArray, lte, not, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { addDays, FREQUENCIES, splitByBps, splitEqually, todayIn } from '@hha/shared';
import { changedFields, type Recorded } from '../audit/changes.js';
import type { AppConfig } from '../config.js';
import type { Db, Tx } from '../db/client.js';
import { recordedTransaction } from '../db/ledger-tx.js';
import { accounts, billInstances, bills, users } from '../db/schema.js';
import { entrySchema, readEntry } from '../entries/read.js';
import { checkMoneyCategory, createEntry } from '../entries/service.js';
import { Refused, refusals, refuse } from '../http/errors.js';
import { centsField, dateField, idParams, nameField } from '../http/fields.js';
import { billNoteCounts, noteCounts, NONE } from '../notes/counts.js';
import { addDueDates } from './schedule.js';
import { lockInstance, paidCents, statusFor } from './service.js';

type BillRow = typeof bills.$inferSelect;

const editable = {
  name: nameField,
  payee: z.string().trim().max(200),
  categoryId: z.uuid().nullable(),
  defaultAccountId: z.uuid().nullable(),
  expectedAmountCents: centsField.positive(),
  splitMode: z.enum(['household_default', 'equal', 'custom']),
  customSplitBps: z.record(z.uuid(), z.number().int().min(0).max(10_000)).nullable(),
  remindDaysBefore: z.number().int().min(0).max(365),
};

const billSchema = z.object({
  id: z.string(),
  ...editable,
  frequency: z.enum(FREQUENCIES),
  anchorDate: z.string(),
  active: z.boolean(),
});

const listedBill = billSchema.extend({ notes: noteCounts });

const toBill = (row: BillRow): z.infer<typeof billSchema> => ({
  ...row,
  frequency: row.frequency as (typeof FREQUENCIES)[number],
  splitMode: row.splitMode as z.infer<typeof billSchema>['splitMode'],
});

const recorded = (row: BillRow): Recorded => ({
  name: row.name,
  payee: row.payee,
  category_id: row.categoryId,
  default_account_id: row.defaultAccountId,
  frequency: row.frequency,
  anchor_date: row.anchorDate,
  expected_amount_cents: row.expectedAmountCents,
  split_mode: row.splitMode,
  custom_split_bps: row.customSplitBps,
  remind_days_before: row.remindDaysBefore,
  active: row.active,
});

const instanceSchema = z.object({
  id: z.string(),
  billId: z.string(),
  name: z.string(),
  dueDate: z.string(),
  amountDueCents: z.number(),
  paidCents: z.number(),
  status: z.enum(['upcoming', 'part_paid', 'paid', 'skipped']),
  skipReason: z.string().nullable(),
  overdue: z.boolean(),
  dueSoon: z.boolean(),
});

const OPEN = ['upcoming', 'part_paid'];

type Checked = Pick<BillRow, 'categoryId' | 'defaultAccountId' | 'customSplitBps'> & {
  splitMode: string;
};

async function checkBill(tx: Tx, bill: Checked, previous?: BillRow) {
  if (bill.categoryId !== previous?.categoryId) await checkMoneyCategory(tx, bill.categoryId);
  if (bill.defaultAccountId && bill.defaultAccountId !== previous?.defaultAccountId) {
    const [account] = await tx
      .select()
      .from(accounts)
      .where(eq(accounts.id, bill.defaultAccountId));
    if (!account || account.archivedAt || account.type === 'loan') {
      throw new Refused(400, 'wrong_account', 'Bills are paid from an account in use, not a loan.');
    }
  }
  if (bill.splitMode !== 'custom') return;
  const shares = Object.entries(bill.customSplitBps ?? {});
  const known = shares.length
    ? await tx
        .select({ id: users.id })
        .from(users)
        .where(
          inArray(
            users.id,
            shares.map(([id]) => id),
          ),
        )
    : [];
  const total = shares.reduce((sum, [, bps]) => sum + bps, 0);
  if (total !== 10_000 || known.length !== shares.length) {
    throw new Refused(400, 'bad_split', 'Shares must be for people here and add up to 100 %.');
  }
}

/** The split a payment gets when none is chosen. Undefined: the household's usual one. */
async function billSplit(tx: Tx, bill: BillRow, amountCents: number) {
  if (bill.splitMode === 'custom') {
    const weights = Object.entries(bill.customSplitBps!)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([userId, bps]) => ({ userId, bps }));
    return splitByBps(amountCents, weights);
  }
  if (bill.splitMode !== 'equal') return undefined;
  const members = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.status, 'active'))
    .orderBy(asc(users.id));
  return splitEqually(
    amountCents,
    members.map((m) => m.id),
  );
}

export const billRoutes: FastifyPluginAsyncZod<{ db: Db; config: AppConfig }> = async (
  app,
  { db, config },
) => {
  const one = z.object({ bill: billSchema });
  const today = () => todayIn(config.TZ);

  async function listInstances(options: {
    id?: string;
    status?: 'open' | 'paid' | 'skipped' | 'all';
    from?: string;
    to?: string;
  }) {
    const now = today();
    const { id, status = 'all', from, to } = options;
    const rows = await db
      .select({
        instance: billInstances,
        bill: bills,
        paid: sql<string>`(SELECT coalesce(-sum(amount_cents), 0) FROM financial_entries
                            WHERE bill_instance_id = ${billInstances.id})`,
      })
      .from(billInstances)
      .innerJoin(bills, eq(bills.id, billInstances.billId))
      .where(
        and(
          id ? eq(billInstances.id, id) : undefined,
          status === 'open' ? inArray(billInstances.status, OPEN) : undefined,
          status === 'paid' || status === 'skipped' ? eq(billInstances.status, status) : undefined,
          from ? gte(billInstances.dueDate, from) : undefined,
          to ? lte(billInstances.dueDate, to) : undefined,
          // A switched-off bill still owes what already fell due, but nothing to come.
          not(
            and(
              eq(bills.active, false),
              eq(billInstances.status, 'upcoming'),
              gte(billInstances.dueDate, now),
            )!,
          ),
        ),
      )
      .orderBy(asc(billInstances.dueDate), asc(billInstances.id));
    return rows.map(({ instance, bill, paid }) => {
      const open = OPEN.includes(instance.status);
      const overdue = open && instance.dueDate < now;
      return {
        id: instance.id,
        billId: instance.billId,
        name: bill.name,
        dueDate: instance.dueDate,
        amountDueCents: instance.amountDueCents,
        paidCents: Number(paid),
        status: instance.status as z.infer<typeof instanceSchema>['status'],
        skipReason: instance.skipReason,
        overdue,
        dueSoon: open && !overdue && instance.dueDate <= addDays(now, bill.remindDaysBefore),
      };
    });
  }

  app.get(
    '/api/v1/bills',
    { schema: { response: { 200: z.object({ bills: z.array(listedBill) }) } } },
    async () => {
      const rows = await db.select().from(bills).orderBy(asc(bills.name), asc(bills.id));
      const noted = await billNoteCounts(
        db,
        rows.map((r) => r.id),
      );
      return { bills: rows.map((row) => ({ ...toBill(row), notes: noted.get(row.id) ?? NONE })) };
    },
  );

  app.get(
    '/api/v1/bill-instances',
    {
      schema: {
        querystring: z.object({
          status: z.enum(['open', 'paid', 'skipped', 'all']).optional(),
          from: dateField.optional(),
          to: dateField.optional(),
        }),
        response: { 200: z.object({ instances: z.array(instanceSchema) }) },
      },
    },
    async (req) => ({ instances: await listInstances(req.query) }),
  );

  app.post(
    '/api/v1/bills',
    {
      schema: {
        body: z.object({
          name: editable.name,
          payee: editable.payee.default(''),
          categoryId: editable.categoryId.default(null),
          defaultAccountId: editable.defaultAccountId.default(null),
          frequency: z.enum(FREQUENCIES),
          anchorDate: dateField,
          expectedAmountCents: editable.expectedAmountCents,
          splitMode: editable.splitMode.default('household_default'),
          customSplitBps: editable.customSplitBps.default(null),
          remindDaysBefore: editable.remindDaysBefore.default(7),
        }),
        response: { 201: one, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const body = req.body;
      try {
        const row = await recordedTransaction(db, actor, async (tx, record) => {
          const values = {
            ...body,
            customSplitBps: body.splitMode === 'custom' ? (body.customSplitBps ?? {}) : null,
          };
          await checkBill(tx, values);
          const [created] = await tx
            .insert(bills)
            .values({ ...values, createdBy: actor.id, updatedBy: actor.id })
            .returning();
          record({
            entity: { type: 'bill', id: created!.id },
            action: 'bill.created',
            summary: `${actor.displayName} added the bill "${created!.name}"`,
            diff: { before: null, after: recorded(created!) },
          });
          await addDueDates(tx, record, today(), { billId: created!.id, userId: actor.id });
          return created!;
        });
        return reply.code(201).send({ bill: toBill(row) });
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.patch(
    '/api/v1/bills/:id',
    {
      schema: {
        params: idParams,
        body: z.strictObject({ ...editable, active: z.boolean() }).partial(),
        response: { 200: one, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      try {
        const row = await recordedTransaction(db, actor, async (tx, record) => {
          const [current] = await tx
            .select()
            .from(bills)
            .where(eq(bills.id, req.params.id))
            .for('update');
          if (!current) throw new Refused(404, 'not_found', 'No such bill.');
          const next: BillRow = { ...current, ...req.body };
          if (next.splitMode !== 'custom') next.customSplitBps = null;
          const changes = changedFields(recorded(current), recorded(next));
          if (!changes) return current;
          await checkBill(tx, next, current);
          await tx
            .update(bills)
            .set({ ...next, updatedAt: new Date(), updatedBy: actor.id })
            .where(eq(bills.id, current.id));
          const stopping = changes.keys.includes('active') && !next.active;
          record({
            entity: { type: 'bill', id: current.id },
            action: stopping ? 'bill.deactivated' : 'bill.updated',
            summary: `${actor.displayName} ${stopping ? 'switched off' : 'changed'} the bill "${next.name}"`,
            diff: changes.diff,
          });
          if (next.expectedAmountCents !== current.expectedAmountCents) {
            // Dates still to come follow, unless someone set their amount by hand.
            const moved = await tx
              .update(billInstances)
              .set({
                amountDueCents: next.expectedAmountCents,
                updatedAt: new Date(),
                updatedBy: actor.id,
              })
              .where(
                and(
                  eq(billInstances.billId, current.id),
                  eq(billInstances.status, 'upcoming'),
                  eq(billInstances.amountDueCents, current.expectedAmountCents),
                  gte(billInstances.dueDate, today()),
                ),
              )
              .returning();
            for (const instance of moved) {
              record({
                entity: { type: 'bill_instance', id: instance.id },
                scope: { type: 'bill', id: current.id },
                action: 'bill_instance.amount_changed',
                summary: `The amount due on ${instance.dueDate} followed the bill`,
                diff: {
                  before: { amount_due_cents: current.expectedAmountCents },
                  after: { amount_due_cents: next.expectedAmountCents },
                },
              });
            }
          }
          if (next.active && !current.active) {
            await addDueDates(tx, record, today(), { billId: current.id, userId: actor.id });
          }
          return next;
        });
        return { bill: toBill(row) };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  const oneInstance = z.object({ instance: instanceSchema });

  app.patch(
    '/api/v1/bill-instances/:id',
    {
      schema: {
        params: idParams,
        body: z.strictObject({ amountDueCents: centsField.positive() }),
        response: { 200: oneInstance, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const { id } = req.params;
      const { amountDueCents } = req.body;
      try {
        await recordedTransaction(db, actor, async (tx, record) => {
          const instance = await lockInstance(tx, id);
          if (!instance) throw new Refused(404, 'not_found', 'No such due date.');
          if (instance.amountDueCents === amountDueCents) return;
          const status = statusFor(await paidCents(tx, id), amountDueCents, instance.status);
          await tx
            .update(billInstances)
            .set({ amountDueCents, status, updatedAt: new Date(), updatedBy: actor.id })
            .where(eq(billInstances.id, id));
          const was: Recorded = { amount_due_cents: instance.amountDueCents };
          const is: Recorded = { amount_due_cents: amountDueCents };
          if (status !== instance.status) {
            was.status = instance.status;
            is.status = status;
          }
          record({
            entity: { type: 'bill_instance', id },
            scope: { type: 'bill', id: instance.billId },
            action: 'bill_instance.amount_changed',
            summary: `${actor.displayName} changed the amount due on ${instance.dueDate}`,
            diff: { before: was, after: is },
          });
        });
        const [instance] = await listInstances({ id });
        return { instance: instance! };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.post(
    '/api/v1/bill-instances/:id/skip',
    {
      schema: {
        params: idParams,
        body: z.object({ reason: z.string().trim().min(1).max(500) }),
        response: { 200: oneInstance, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const { id } = req.params;
      const { reason } = req.body;
      try {
        await recordedTransaction(db, actor, async (tx, record) => {
          const instance = await lockInstance(tx, id);
          if (!instance) throw new Refused(404, 'not_found', 'No such due date.');
          if (instance.status !== 'upcoming') {
            throw new Refused(
              409,
              'not_skippable',
              'Only a bill with nothing paid can be skipped.',
            );
          }
          await tx
            .update(billInstances)
            .set({
              status: 'skipped',
              skipReason: reason,
              updatedAt: new Date(),
              updatedBy: actor.id,
            })
            .where(eq(billInstances.id, id));
          record({
            entity: { type: 'bill_instance', id },
            scope: { type: 'bill', id: instance.billId },
            action: 'bill_instance.skipped',
            summary: `${actor.displayName} skipped the bill due ${instance.dueDate}: ${reason}`,
            diff: {
              before: { status: instance.status, skip_reason: null },
              after: { status: 'skipped', skip_reason: reason },
            },
          });
        });
        const [instance] = await listInstances({ id });
        return { instance: instance! };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.post(
    '/api/v1/bill-instances/:id/pay',
    {
      schema: {
        params: idParams,
        body: z.object({
          entryDate: dateField,
          accountId: z.uuid(),
          amountCents: centsField.positive(),
          description: z.string().trim().max(1000).default(''),
          /** The project this payment was for, so it counts towards its cost. */
          projectId: z.uuid().nullable().optional(),
          paidByUserId: z.uuid().nullable().optional(),
          splits: z
            .array(z.object({ userId: z.uuid(), shareCents: centsField.nonnegative() }))
            .max(50)
            .optional(),
        }),
        response: { 201: z.object({ entry: entrySchema }), ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      try {
        const row = await recordedTransaction(db, actor, async (tx, record) => {
          const instance = await lockInstance(tx, req.params.id);
          if (!instance) throw new Refused(404, 'not_found', 'No such due date.');
          if (instance.status === 'paid') {
            throw new Refused(409, 'already_paid', 'That bill is already paid.');
          }
          const [bill] = await tx.select().from(bills).where(eq(bills.id, instance.billId));
          return createEntry(tx, record, actor, {
            ...req.body,
            kind: 'bill_payment',
            payee: bill!.payee || bill!.name,
            categoryId: await usableCategory(tx, bill!.categoryId),
            splits: req.body.splits ?? (await billSplit(tx, bill!, req.body.amountCents)),
            billInstanceId: instance.id,
          });
        });
        return reply.code(201).send({ entry: await readEntry(db, row.id) });
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );
};

/** A bill whose category has since been archived is still paid, just uncategorised. */
async function usableCategory(tx: Tx, categoryId: string | null) {
  try {
    await checkMoneyCategory(tx, categoryId);
    return categoryId;
  } catch (err) {
    if (err instanceof Refused) return null;
    throw err;
  }
}
