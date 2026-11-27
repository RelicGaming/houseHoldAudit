/** Loan settings and rate history (admins), and the mortgage summary (everyone). */
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { daysInMonth, estimateInterest, formatDateAU, todayIn } from '@hha/shared';
import { changedFields, type Recorded } from '../audit/changes.js';
import type { AppConfig } from '../config.js';
import type { Db, Tx } from '../db/client.js';
import { recordedTransaction } from '../db/ledger-tx.js';
import { accounts, loanRates, loans } from '../db/schema.js';
import { Refused, refusals, refuse } from '../http/errors.js';
import { centsField, dateField, idParams, nameField } from '../http/fields.js';

type LoanRow = typeof loans.$inferSelect;

const editable = {
  lender: nameField,
  originalPrincipalCents: centsField.positive(),
  settlementDate: dateField,
  termMonths: z.number().int().min(1).max(1200),
  repaymentType: z.enum(['principal_and_interest', 'interest_only']),
  repaymentFrequency: z.enum(['weekly', 'fortnightly', 'monthly']),
  scheduledRepaymentCents: centsField.positive(),
};

const rate = z.object({
  id: z.string(),
  effectiveDate: z.string(),
  rateBps: z.number(),
  note: z.string(),
});
const loanSchema = z.object({
  id: z.string(),
  accountId: z.string(),
  ...editable,
  rates: z.array(rate),
});

const recorded = (row: LoanRow): Recorded => ({
  account_id: row.accountId,
  lender: row.lender,
  original_principal_cents: row.originalPrincipalCents,
  settlement_date: row.settlementDate,
  term_months: row.termMonths,
  repayment_type: row.repaymentType,
  repayment_frequency: row.repaymentFrequency,
  scheduled_repayment_cents: row.scheduledRepaymentCents,
});

/** Newest first; of two for the same day, the one entered later. */
const ratesOf = (db: Db | Tx) =>
  db.select().from(loanRates).orderBy(desc(loanRates.effectiveDate), desc(loanRates.id));

async function listLoans(db: Db) {
  const rows = await db.select().from(loans).orderBy(asc(loans.id));
  const rates = await ratesOf(db);
  return rows.map((row) => ({
    ...row,
    repaymentType: row.repaymentType as z.infer<typeof editable.repaymentType>,
    repaymentFrequency: row.repaymentFrequency as z.infer<typeof editable.repaymentFrequency>,
    rates: rates.filter((r) => r.loanId === row.id),
  }));
}

const nullable = z.number().nullable();
const summarySchema = z.object({
  month: z.string(),
  totals: z.object({ loanCents: z.number(), offsetCents: z.number(), netCents: z.number() }),
  loans: z.array(
    z.object({
      accountId: z.string(),
      loanId: z.string().nullable(),
      name: z.string(),
      balanceCents: z.number(),
      offsetCents: z.number(),
      netCents: z.number(),
      rateBps: nullable,
      estimatedInterestCents: nullable,
      savedByOffsetCents: nullable,
      scheduledRepaymentCents: nullable,
      repaymentFrequency: z.string().nullable(),
    }),
  ),
});

/** Loan, offset, and the interest-bearing difference (net = loan − offset). */
export async function mortgageSummary(db: Db, today: string) {
  const rows = await db
    .select({
      account: accounts,
      balance: sql<string>`account_balance(${accounts.id}, ${today}::date)`,
    })
    .from(accounts)
    .where(and(isNull(accounts.archivedAt), sql`${accounts.type} IN ('loan', 'offset')`))
    .orderBy(asc(accounts.id));
  const settings = await listLoans(db);
  const loanAccounts = rows.filter((r) => r.account.type === 'loan');
  const offsets = rows.filter((r) => r.account.type === 'offset');
  const sum = (list: typeof rows) => list.reduce((total, r) => total + Number(r.balance), 0);
  const days = daysInMonth(today);

  const perLoan = loanAccounts.map(({ account, balance }) => {
    const loan = settings.find((l) => l.accountId === account.id);
    // With one loan there is no doubt what an unlinked offset offsets.
    const offsetCents = sum(
      offsets.filter(
        (o) =>
          (loan && o.account.linkedLoanId === loan.id) ||
          (loanAccounts.length === 1 && !o.account.linkedLoanId),
      ),
    );
    const balanceCents = Number(balance);
    const netCents = balanceCents - offsetCents;
    const rateBps = loan?.rates.find((r) => r.effectiveDate <= today)?.rateBps ?? null;
    const estimate = rateBps === null ? null : estimateInterest(netCents, rateBps, days);
    return {
      accountId: account.id,
      loanId: loan?.id ?? null,
      name: account.name,
      balanceCents,
      offsetCents,
      netCents,
      rateBps,
      estimatedInterestCents: estimate,
      savedByOffsetCents:
        rateBps === null ? null : estimateInterest(balanceCents, rateBps, days) - estimate!,
      scheduledRepaymentCents: loan?.scheduledRepaymentCents ?? null,
      repaymentFrequency: loan?.repaymentFrequency ?? null,
    };
  });
  const loanCents = sum(loanAccounts);
  const offsetCents = sum(offsets);
  return {
    month: today.slice(0, 7),
    totals: { loanCents, offsetCents, netCents: loanCents - offsetCents },
    loans: perLoan,
  };
}

export const loanRoutes: FastifyPluginAsyncZod<{ db: Db; config: AppConfig }> = async (
  app,
  { db, config },
) => {
  const admin = { config: { access: 'admin' as const } };
  const one = z.object({ loan: loanSchema });
  const loanById = async (id: string) => (await listLoans(db)).find((l) => l.id === id)!;

  app.get(
    '/api/v1/loans',
    { schema: { response: { 200: z.object({ loans: z.array(loanSchema) }) } } },
    async () => ({ loans: await listLoans(db) }),
  );

  app.get('/api/v1/mortgage/summary', { schema: { response: { 200: summarySchema } } }, async () =>
    mortgageSummary(db, todayIn(config.TZ)),
  );

  app.post(
    '/api/v1/loans',
    {
      ...admin,
      schema: {
        body: z.object({ accountId: z.uuid(), ...editable }),
        response: { 201: one, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const { accountId } = req.body;
      try {
        const id = await recordedTransaction(db, actor, async (tx, record) => {
          const [account] = await tx
            .select()
            .from(accounts)
            .where(eq(accounts.id, accountId))
            .for('no key update');
          if (account?.type !== 'loan') {
            throw new Refused(400, 'wrong_account', 'Choose a home loan account.');
          }
          const [existing] = await tx
            .select({ id: loans.id })
            .from(loans)
            .where(eq(loans.accountId, accountId));
          if (existing) throw new Refused(409, 'already_set_up', 'That loan is already set up.');
          const [created] = await tx
            .insert(loans)
            .values({ ...req.body, createdBy: actor.id, updatedBy: actor.id })
            .returning();
          record({
            entity: { type: 'loan', id: created!.id },
            action: 'loan.created',
            summary: `${actor.displayName} set up the loan "${account.name}"`,
            diff: { before: null, after: recorded(created!) },
          });
          return created!.id;
        });
        return reply.code(201).send({ loan: await loanById(id) });
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.patch(
    '/api/v1/loans/:id',
    {
      ...admin,
      schema: {
        params: idParams,
        body: z.strictObject(editable).partial(),
        response: { 200: one, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const { id } = req.params;
      try {
        await recordedTransaction(db, actor, async (tx, record) => {
          const [current] = await tx
            .select()
            .from(loans)
            .where(eq(loans.id, id))
            .for('no key update');
          if (!current) throw new Refused(404, 'not_found', 'No such loan.');
          const next: LoanRow = { ...current, ...req.body };
          const changes = changedFields(recorded(current), recorded(next));
          if (!changes) return;
          await tx
            .update(loans)
            .set({ ...next, updatedAt: new Date(), updatedBy: actor.id })
            .where(eq(loans.id, id));
          record({
            entity: { type: 'loan', id },
            action: 'loan.updated',
            summary: `${actor.displayName} changed the loan settings`,
            diff: changes.diff,
          });
        });
        return { loan: await loanById(id) };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.post(
    '/api/v1/loans/:id/rates',
    {
      ...admin,
      schema: {
        params: idParams,
        body: z.object({
          effectiveDate: dateField,
          rateBps: z.number().int().min(0).max(10_000),
          note: z.string().trim().max(500).default(''),
        }),
        response: { 201: one, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const { id } = req.params;
      const { effectiveDate, rateBps, note } = req.body;
      try {
        await recordedTransaction(db, actor, async (tx, record) => {
          const [loan] = await tx.select({ id: loans.id }).from(loans).where(eq(loans.id, id));
          if (!loan) throw new Refused(404, 'not_found', 'No such loan.');
          await tx.insert(loanRates).values({ loanId: id, ...req.body, createdBy: actor.id });
          record({
            entity: { type: 'loan', id },
            action: 'loan.rate_added',
            summary: `${actor.displayName} recorded ${rateBps / 100} % from ${formatDateAU(effectiveDate)}`,
            diff: {
              before: null,
              after: { effective_date: effectiveDate, rate_bps: rateBps, note },
            },
          });
        });
        return reply.code(201).send({ loan: await loanById(id) });
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );
};
