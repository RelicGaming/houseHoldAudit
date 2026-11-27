/** Who paid what against their share, and the payments that would settle it. Read only. */
import { asc, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { settleUp } from '@hha/shared';
import type { Db } from '../db/client.js';
import { household, users } from '../db/schema.js';
import { dateField } from '../http/fields.js';

const member = z.object({
  userId: z.string(),
  paidCents: z.number(),
  putInCents: z.number(),
  shareCents: z.number(),
  netCents: z.number(),
  balanceCents: z.number(),
});

interface Total {
  user_id: string;
  paid: string;
  put_in: string;
  share: string;
}

export async function contributions(db: Db, from: string | null, to: string | null) {
  const totals = (await db.execute(sql`
    SELECT user_id,
           sum(paid_cents)::text AS paid,
           sum(put_in_cents)::text AS put_in,
           sum(share_cents)::text AS share
      FROM v_member_contributions
     WHERE (${from}::date IS NULL OR entry_date >= ${from}::date)
       AND (${to}::date IS NULL OR entry_date <= ${to}::date)
     GROUP BY user_id`)) as unknown as Total[];

  const people = await db.select().from(users).orderBy(asc(users.id));
  const [home] = await db.select().from(household);
  const custom =
    home!.defaultSplitMode === 'custom'
      ? (home!.defaultSplitBps as Record<string, number> | null)
      : null;
  // Active members, and anyone who has money in the period.
  const listed = people.filter(
    (p) => p.status === 'active' || totals.some((row) => row.user_id === p.id),
  );
  const members = listed.map((p) => {
    const row = totals.find((r) => r.user_id === p.id);
    const paidCents = Number(row?.paid ?? 0);
    const putInCents = Number(row?.put_in ?? 0);
    const shareCents = Number(row?.share ?? 0);
    return {
      userId: p.id,
      paidCents,
      putInCents,
      shareCents,
      netCents: paidCents + putInCents - shareCents,
    };
  });
  // What the joint money has over or under is shared the way the household splits things.
  const weights = listed.map((p) => ({
    userId: p.id,
    weight: custom ? (custom[p.id] ?? 0) : p.status === 'active' ? 1 : 0,
  }));
  const { balances, transfers } = settleUp(members, weights);
  return {
    members: members.map((m, i) => ({ ...m, balanceCents: balances[i]!.balanceCents })),
    transfers,
  };
}

export const contributionRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get(
    '/api/v1/contributions',
    {
      schema: {
        querystring: z.object({ from: dateField.optional(), to: dateField.optional() }),
        response: {
          200: z.object({
            members: z.array(member),
            transfers: z.array(
              z.object({ fromUserId: z.string(), toUserId: z.string(), amountCents: z.number() }),
            ),
          }),
        },
      },
    },
    async (req) => contributions(db, req.query.from ?? null, req.query.to ?? null),
  );
};
