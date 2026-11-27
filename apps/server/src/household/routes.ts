/** Household settings (admins only). Only the fields that change are recorded. */
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { canonicalize, type JsonValue } from '@hha/shared';
import { appendAudit } from '../audit/append.js';
import type { AppConfig } from '../config.js';
import type { Db, Tx } from '../db/client.js';
import { household, users } from '../db/schema.js';
import { errorBody } from '../http/errors.js';

const settings = z.object({
  name: z.string().trim().min(1).max(100),
  voteRule: z.enum(['unanimous', 'majority']),
  revoteEnabled: z.boolean(),
  revoteChangeBps: z.number().int().min(1).max(100_000),
  defaultSplitMode: z.enum(['equal', 'custom']),
  /** Basis points by user id, adding up to 10 000. Null when splitting equally. */
  defaultSplitBps: z.record(z.uuid(), z.number().int().min(0).max(10_000)).nullable(),
  requireTotp: z.boolean(),
});
type Settings = z.infer<typeof settings>;

/** The column name each setting is recorded under. */
const RECORDED: Record<keyof Settings, string> = {
  name: 'name',
  voteRule: 'vote_rule',
  revoteEnabled: 'revote_enabled',
  revoteChangeBps: 'revote_change_bps',
  defaultSplitMode: 'default_split_mode',
  defaultSplitBps: 'default_split_bps',
  requireTotp: 'require_totp',
};

const toSettings = (row: typeof household.$inferSelect): Settings => ({
  name: row.name,
  voteRule: row.voteRule as Settings['voteRule'],
  revoteEnabled: row.revoteEnabled,
  revoteChangeBps: row.revoteChangeBps,
  defaultSplitMode: row.defaultSplitMode as Settings['defaultSplitMode'],
  defaultSplitBps: row.defaultSplitBps as Settings['defaultSplitBps'],
  requireTotp: row.requireTotp,
});

async function sharesAreValid(tx: Tx, shares: Settings['defaultSplitBps']): Promise<boolean> {
  if (!shares) return false;
  const active = await tx.select({ id: users.id }).from(users).where(eq(users.status, 'active'));
  const known = new Set(active.map((u) => u.id));
  const total = Object.values(shares).reduce((sum, bps) => sum + bps, 0);
  return total === 10_000 && Object.keys(shares).every((id) => known.has(id));
}

export const householdRoutes: FastifyPluginAsyncZod<{ db: Db; config: AppConfig }> = async (
  app,
  { db, config },
) => {
  const admin = { config: { access: 'admin' as const } };
  const body = z.object({ household: settings });

  app.get('/api/v1/household', { ...admin, schema: { response: { 200: body } } }, async () => {
    const [row] = await db.select().from(household);
    return { household: toSettings(row!) };
  });

  app.patch(
    '/api/v1/household',
    {
      ...admin,
      schema: {
        body: settings.partial(),
        response: { 200: body, 400: errorBody, 409: errorBody },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const patch = req.body;
      if (patch.requireTotp && !config.APP_ENCRYPTION_KEY) {
        // Nobody could enrol, so everybody would be locked out.
        return reply.code(409).send({
          error: 'totp_unavailable',
          message: 'Set APP_ENCRYPTION_KEY on the server before requiring two-factor.',
        });
      }

      const result = await db.transaction(async (tx) => {
        const [row] = await tx.select().from(household).for('update');
        const before = toSettings(row!);
        const after: Settings = { ...before, ...patch };
        if (after.defaultSplitMode === 'equal') after.defaultSplitBps = null;
        const splitTouched = 'defaultSplitMode' in patch || 'defaultSplitBps' in patch;
        if (
          splitTouched &&
          after.defaultSplitMode === 'custom' &&
          !(await sharesAreValid(tx, after.defaultSplitBps))
        ) {
          return null;
        }

        const changed = (Object.keys(RECORDED) as (keyof Settings)[]).filter(
          (key) => canonicalize(before[key]) !== canonicalize(after[key]),
        );
        if (changed.length === 0) return before;

        await tx
          .update(household)
          .set({ ...after, updatedAt: new Date() })
          .where(eq(household.id, row!.id));
        const pick = (side: Settings): Record<string, JsonValue> =>
          Object.fromEntries(changed.map((key) => [RECORDED[key], side[key]]));
        await appendAudit(tx, {
          actor: { id: actor.id, username: actor.username },
          entity: { type: 'household', id: row!.id },
          action: 'household.settings_changed',
          summary: `${actor.displayName} changed household settings`,
          diff: { before: pick(before), after: pick(after) },
        });
        return after;
      });

      if (!result) {
        return reply.code(400).send({
          error: 'bad_split',
          message: 'Shares must be for people in the household and add up to 100 %.',
        });
      }
      return { household: result };
    },
  );
};
