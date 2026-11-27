/**
 * Balances typed in from real bank and lender statements, the gap between each and the
 * ledger, and the adjustment that closes it.
 */
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { formatCents, formatDateAU, todayIn } from '@hha/shared';
import type { AppConfig } from '../config.js';
import type { Db, Tx } from '../db/client.js';
import { recordedTransaction } from '../db/ledger-tx.js';
import { accounts, accountStatements } from '../db/schema.js';
import { addAdjustment } from '../entries/service.js';
import { Refused, refusals, refuse } from '../http/errors.js';
import { centsField, dateField, idParams } from '../http/fields.js';
import { addMovement } from '../mortgage/service.js';

const statementSchema = z.object({
  id: z.string(),
  accountId: z.string(),
  statementDate: z.string(),
  balanceCents: z.number(),
  /** What the ledger makes the balance on that day, and how far the statement is from it. */
  ledgerCents: z.number(),
  driftCents: z.number(),
});

async function ledgerBalance(db: Db | Tx, accountId: string, date: string): Promise<number> {
  const [row] = (await db.execute(
    sql`SELECT account_balance(${accountId}::uuid, ${date}::date)::text AS balance`,
  )) as unknown as { balance: string }[];
  return Number(row!.balance);
}

async function withDrift(db: Db | Tx, row: typeof accountStatements.$inferSelect) {
  const ledgerCents = await ledgerBalance(db, row.accountId, row.statementDate);
  return { ...row, ledgerCents, driftCents: row.balanceCents - ledgerCents };
}

/** The account's statements, newest first. */
const statementsOf = (db: Db, accountId: string) =>
  db
    .select()
    .from(accountStatements)
    .where(eq(accountStatements.accountId, accountId))
    .orderBy(desc(accountStatements.statementDate), desc(accountStatements.id));

export const statementRoutes: FastifyPluginAsyncZod<{ db: Db; config: AppConfig }> = async (
  app,
  { db, config },
) => {
  const one = z.object({ statement: statementSchema });

  app.get(
    '/api/v1/accounts/balances',
    {
      schema: {
        response: {
          200: z.object({
            balances: z.array(
              z.object({
                accountId: z.string(),
                balanceCents: z.number(),
                statement: statementSchema.nullable(),
              }),
            ),
          }),
        },
      },
    },
    async () => {
      const today = todayIn(config.TZ);
      const tracked = await db
        .select({ id: accounts.id })
        .from(accounts)
        .where(and(eq(accounts.tracksBalance, true), isNull(accounts.archivedAt)))
        .orderBy(asc(accounts.name), asc(accounts.id));
      const balances = [];
      // A household has a handful of accounts, so one question each is fine.
      for (const { id } of tracked) {
        const [latest] = await statementsOf(db, id).limit(1);
        balances.push({
          accountId: id,
          balanceCents: await ledgerBalance(db, id, today),
          statement: latest ? await withDrift(db, latest) : null,
        });
      }
      return { balances };
    },
  );

  app.get(
    '/api/v1/accounts/:id/statements',
    {
      schema: {
        params: idParams,
        response: { 200: z.object({ statements: z.array(statementSchema) }) },
      },
    },
    async (req) => {
      const rows = await statementsOf(db, req.params.id);
      return { statements: await Promise.all(rows.map((row) => withDrift(db, row))) };
    },
  );

  app.post(
    '/api/v1/accounts/:id/statements',
    {
      schema: {
        params: idParams,
        body: z.object({ statementDate: dateField, balanceCents: centsField }),
        response: { 201: one, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const { statementDate, balanceCents } = req.body;
      try {
        const row = await recordedTransaction(db, actor, async (tx, record) => {
          const [account] = await tx.select().from(accounts).where(eq(accounts.id, req.params.id));
          if (!account) throw new Refused(404, 'not_found', 'No such account.');
          if (!account.tracksBalance) {
            throw new Refused(400, 'wrong_account', 'No balance is kept for that account.');
          }
          if (statementDate < account.openingDate) {
            throw new Refused(400, 'before_opening', 'That is before the opening balance.');
          }
          const [created] = await tx
            .insert(accountStatements)
            .values({ accountId: account.id, statementDate, balanceCents, createdBy: actor.id })
            .returning();
          record({
            entity: { type: 'account_statement', id: created!.id },
            scope: { type: 'account', id: account.id },
            action: 'statement.recorded',
            summary: `${actor.displayName} recorded ${formatCents(balanceCents)} on "${account.name}" at ${formatDateAU(statementDate)}`,
            diff: {
              before: null,
              after: {
                account_id: account.id,
                statement_date: statementDate,
                balance_cents: balanceCents,
              },
            },
          });
          return created!;
        });
        return reply.code(201).send({ statement: await withDrift(db, row) });
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.post(
    '/api/v1/statements/:id/adjust',
    {
      schema: {
        params: idParams,
        response: { 201: one, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      try {
        const row = await recordedTransaction(db, actor, async (tx, record) => {
          const [statement] = await tx
            .select()
            .from(accountStatements)
            .where(eq(accountStatements.id, req.params.id));
          if (!statement) throw new Refused(404, 'not_found', 'No such statement.');
          // Holding the account stops entries arriving while the gap is measured.
          const [account] = await tx
            .select()
            .from(accounts)
            .where(eq(accounts.id, statement.accountId))
            .for('no key update');
          const { driftCents } = await withDrift(tx, statement);
          if (driftCents === 0) {
            throw new Refused(409, 'no_drift', 'The ledger already matches that statement.');
          }
          const entryDate = statement.statementDate;
          const description = `To match the statement of ${formatDateAU(entryDate)}`;
          if (account!.type === 'loan' || account!.type === 'offset') {
            await addMovement(tx, record, actor, { entryDate, description }, [
              { accountId: account!.id, kind: 'adjustment', amountCents: driftCents },
            ]);
          } else {
            await addAdjustment(tx, record, actor, {
              entryDate,
              accountId: account!.id,
              amountCents: driftCents,
              description,
            });
          }
          return statement;
        });
        return reply.code(201).send({ statement: await withDrift(db, row) });
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );
};
