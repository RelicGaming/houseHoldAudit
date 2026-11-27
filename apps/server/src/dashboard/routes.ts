/** Everything the home screen shows, in one read. */
import { and, desc, eq, inArray, isNull, not, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { addDays, todayIn } from '@hha/shared';
import type { ChainMonitor } from '../audit/chain-monitor.js';
import { listInstances } from '../bills/list.js';
import type { AppConfig } from '../config.js';
import { contributions } from '../contributions/routes.js';
import type { Db } from '../db/client.js';
import { accounts, auditLog, projects, users, votes } from '../db/schema.js';
import { mortgageSummary } from '../loans/routes.js';
import { eligibleVoters, hasClosed } from '../projects/voting.js';

const BILL_DAYS = 14;
const ACTIVITY_ROWS = 8;

const dashboard = z.object({
  today: z.string(),
  votes: z.array(
    z.object({
      projectId: z.string(),
      title: z.string(),
      estimatedCostCents: z.number().nullable(),
      closesAt: z.string().nullable(),
    }),
  ),
  bills: z.array(
    z.object({
      instanceId: z.string(),
      name: z.string(),
      dueDate: z.string(),
      remainingCents: z.number(),
      overdue: z.boolean(),
    }),
  ),
  money: z.object({
    /** Null when there is no joint cash account. */
    cashCents: z.number().nullable(),
    /** Null when there is no loan account. */
    mortgage: z
      .object({ loanCents: z.number(), offsetCents: z.number(), netCents: z.number() })
      .nullable(),
  }),
  transfers: z.array(
    z.object({ fromName: z.string(), toName: z.string(), amountCents: z.number() }),
  ),
  activity: z.array(
    z.object({
      seq: z.number(),
      occurredAt: z.string(),
      actorUsername: z.string(),
      summary: z.string(),
    }),
  ),
  chain: z.object({
    ok: z.boolean().nullable(),
    checkedAt: z.string().nullable(),
    problemSeq: z.number().nullable(),
  }),
});

/** Open votes this person may cast and has not. */
async function votesWaiting(db: Db, userId: string) {
  if (!(await eligibleVoters(db)).includes(userId)) return [];
  const open = await db
    .select()
    .from(projects)
    .where(
      and(
        eq(projects.status, 'open'),
        sql`NOT EXISTS (SELECT 1 FROM ${votes}
              WHERE ${votes.projectId} = ${projects.id}
                AND ${votes.votingRound} = ${projects.votingRound}
                AND ${votes.userId} = ${userId})`,
      ),
    )
    .orderBy(projects.id);
  return open
    .filter((p) => !hasClosed(p))
    .map((p) => ({
      projectId: p.id,
      title: p.title,
      estimatedCostCents: p.estimatedCostCents,
      closesAt: p.voteClosesAt?.toISOString() ?? null,
    }));
}

async function billsDue(db: Db, today: string) {
  const due = await listInstances(db, today, {
    status: 'open',
    to: addDays(today, BILL_DAYS),
  });
  return due.map((i) => ({
    instanceId: i.id,
    name: i.name,
    dueDate: i.dueDate,
    remainingCents: i.amountDueCents - i.paidCents,
    overdue: i.overdue,
  }));
}

async function money(db: Db, today: string) {
  const cash = await db
    .select({ balance: sql<string>`account_balance(${accounts.id}, ${today}::date)` })
    .from(accounts)
    .where(and(isNull(accounts.archivedAt), inArray(accounts.type, ['transaction', 'savings'])));
  const mortgage = await mortgageSummary(db, today);
  return {
    cashCents: cash.length ? cash.reduce((sum, a) => sum + Number(a.balance), 0) : null,
    mortgage: mortgage.loans.length ? mortgage.totals : null,
  };
}

async function settlements(db: Db) {
  const { transfers } = await contributions(db, null, null);
  const people = await db.select().from(users);
  const name = (id: string) => people.find((p) => p.id === id)!.displayName;
  return transfers.map((t) => ({
    fromName: name(t.fromUserId),
    toName: name(t.toUserId),
    amountCents: t.amountCents,
  }));
}

/** The latest changes. Signing in and out is left to the Audit page. */
async function latestActivity(db: Db) {
  const rows = await db
    .select({
      seq: auditLog.seq,
      occurredAt: auditLog.occurredAt,
      actorUsername: auditLog.actorUsername,
      summary: auditLog.summary,
    })
    .from(auditLog)
    .where(not(sql`starts_with(${auditLog.action}, 'auth.')`))
    .orderBy(desc(auditLog.seq))
    .limit(ACTIVITY_ROWS);
  return rows.map((r) => ({ ...r, occurredAt: new Date(r.occurredAt).toISOString() }));
}

export const dashboardRoutes: FastifyPluginAsyncZod<{
  db: Db;
  config: AppConfig;
  monitor: ChainMonitor;
}> = async (app, { db, config, monitor }) => {
  app.get('/api/v1/dashboard', { schema: { response: { 200: dashboard } } }, async (req) => {
    const today = todayIn(config.TZ);
    return {
      today,
      votes: await votesWaiting(db, req.auth!.user.id),
      bills: await billsDue(db, today),
      money: await money(db, today),
      transfers: await settlements(db),
      activity: await latestActivity(db),
      chain: monitor.status(),
    };
  });
};
