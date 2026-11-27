/**
 * The household's accounts. Admins manage them; everyone can see them. They are archived,
 * never deleted, and the type is fixed because the ledger rules depend on it.
 */
import { asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { appendAudit } from '../audit/append.js';
import { changedFields, type Recorded } from '../audit/changes.js';
import type { Db, Tx } from '../db/client.js';
import { accounts, loans, users } from '../db/schema.js';
import { Refused, refusals, refuse } from '../http/errors.js';
import { centsField, dateField, idParams, nameField } from '../http/fields.js';

export const ACCOUNT_TYPES = [
  'transaction',
  'offset',
  'loan',
  'savings',
  'credit_card',
  'personal_external',
] as const;

type AccountRow = typeof accounts.$inferSelect;

const optionalText = z.string().trim().min(1).max(100).nullable();
const editable = {
  name: nameField,
  ownerUserId: z.uuid().nullable(),
  institution: optionalText,
  last4: z
    .string()
    .regex(/^\d{4}$/, 'Only the last four digits.')
    .nullable(),
  openingBalanceCents: centsField,
  openingDate: dateField,
};

const account = z.object({
  id: z.string(),
  name: z.string(),
  type: z.enum(ACCOUNT_TYPES),
  ownerUserId: z.string().nullable(),
  institution: z.string().nullable(),
  last4: z.string().nullable(),
  openingBalanceCents: z.number(),
  openingDate: z.string(),
  linkedLoanId: z.string().nullable(),
  tracksBalance: z.boolean(),
  archived: z.boolean(),
});

const toAccount = (row: AccountRow): z.infer<typeof account> => ({
  id: row.id,
  name: row.name,
  type: row.type as (typeof ACCOUNT_TYPES)[number],
  ownerUserId: row.ownerUserId,
  institution: row.institution,
  last4: row.last4,
  openingBalanceCents: row.openingBalanceCents,
  openingDate: row.openingDate,
  linkedLoanId: row.linkedLoanId,
  tracksBalance: row.tracksBalance,
  archived: row.archivedAt !== null,
});

const recorded = (row: AccountRow): Recorded => ({
  name: row.name,
  type: row.type,
  owner_user_id: row.ownerUserId,
  institution: row.institution,
  last4: row.last4,
  opening_balance_cents: row.openingBalanceCents,
  opening_date: row.openingDate,
  linked_loan_id: row.linkedLoanId,
  archived: row.archivedAt !== null,
});

async function checkOwner(tx: Tx, ownerUserId: string | null | undefined) {
  if (!ownerUserId) return;
  const [owner] = await tx.select({ id: users.id }).from(users).where(eq(users.id, ownerUserId));
  if (!owner) throw new Refused(400, 'unknown_owner', 'That person is not in the household.');
}

/** Only an offset account offsets a loan. */
async function checkLoanLink(tx: Tx, account: AccountRow, loanId: string | null | undefined) {
  if (!loanId) return;
  const [loan] = await tx.select({ id: loans.id }).from(loans).where(eq(loans.id, loanId));
  if (account.type !== 'offset' || !loan) {
    throw new Refused(400, 'wrong_account', 'Link an offset account to a loan that is set up.');
  }
}

export const accountRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const admin = { config: { access: 'admin' as const } };
  const one = z.object({ account });

  app.get(
    '/api/v1/accounts',
    { schema: { response: { 200: z.object({ accounts: z.array(account) }) } } },
    async () => {
      const rows = await db.select().from(accounts).orderBy(asc(accounts.name), asc(accounts.id));
      return { accounts: rows.map(toAccount) };
    },
  );

  app.post(
    '/api/v1/accounts',
    {
      ...admin,
      schema: {
        body: z.object({
          name: editable.name,
          type: z.enum(ACCOUNT_TYPES),
          ownerUserId: editable.ownerUserId.default(null),
          institution: editable.institution.default(null),
          last4: editable.last4.default(null),
          openingBalanceCents: editable.openingBalanceCents.default(0),
          openingDate: editable.openingDate,
        }),
        response: { 201: one, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const tracksBalance = req.body.type !== 'personal_external';
      try {
        const row = await db.transaction(async (tx) => {
          await checkOwner(tx, req.body.ownerUserId);
          const [created] = await tx
            .insert(accounts)
            .values({
              ...req.body,
              openingBalanceCents: tracksBalance ? req.body.openingBalanceCents : 0,
              tracksBalance,
              createdBy: actor.id,
              updatedBy: actor.id,
            })
            .returning();
          await appendAudit(tx, {
            actor: { id: actor.id, username: actor.username },
            entity: { type: 'account', id: created!.id },
            action: 'account.created',
            summary: `${actor.displayName} added the account "${created!.name}"`,
            diff: { before: null, after: recorded(created!) },
          });
          return created!;
        });
        return reply.code(201).send({ account: toAccount(row) });
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.patch(
    '/api/v1/accounts/:id',
    {
      ...admin,
      schema: {
        params: idParams,
        body: z
          .strictObject({ ...editable, linkedLoanId: z.uuid().nullable(), archived: z.boolean() })
          .partial(),
        response: { 200: one, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      try {
        const row = await db.transaction(async (tx) => {
          const [current] = await tx
            .select()
            .from(accounts)
            .where(eq(accounts.id, req.params.id))
            .for('update');
          if (!current) throw new Refused(404, 'not_found', 'No such account.');
          const { archived, ...patch } = req.body;
          await checkOwner(tx, patch.ownerUserId);
          await checkLoanLink(tx, current, patch.linkedLoanId);
          const next: AccountRow = { ...current, ...patch };
          if (!next.tracksBalance) next.openingBalanceCents = 0;
          if (archived !== undefined)
            next.archivedAt = archived ? (current.archivedAt ?? new Date()) : null;
          const changes = changedFields(recorded(current), recorded(next));
          if (!changes) return current;

          await tx
            .update(accounts)
            .set({ ...next, updatedAt: new Date(), updatedBy: actor.id })
            .where(eq(accounts.id, current.id));
          const archiving = changes.keys.includes('archived') && next.archivedAt !== null;
          await appendAudit(tx, {
            actor: { id: actor.id, username: actor.username },
            entity: { type: 'account', id: current.id },
            action: archiving ? 'account.archived' : 'account.updated',
            summary: `${actor.displayName} ${archiving ? 'archived' : 'changed'} the account "${next.name}"`,
            diff: changes.diff,
          });
          return next;
        });
        return { account: toAccount(row) };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );
};
