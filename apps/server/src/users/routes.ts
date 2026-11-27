/**
 * Managing the people in the household (admins only). Users are never deleted, only
 * disabled. Every transaction locks user rows first and appends to the audit log last,
 * the same order sign-in uses, so they cannot deadlock.
 */
import { randomBytes } from 'node:crypto';
import { and, asc, eq, isNull, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { JsonValue } from '@hha/shared';
import { appendAudit } from '../audit/append.js';
import { hashPassword } from '../auth/password.js';
import { revokeAllSessions, type SignedInUser } from '../auth/sessions.js';
import type { Db, Tx } from '../db/client.js';
import { totpRecoveryCodes, users } from '../db/schema.js';
import { errorBody, Refused, refuse } from '../http/errors.js';

type UserRow = typeof users.$inferSelect;

const role = z.enum(['admin', 'member']);
const displayName = z.string().trim().min(1).max(100);
const person = z.object({
  id: z.string(),
  username: z.string(),
  displayName: z.string(),
  role,
  status: z.enum(['active', 'disabled']),
  isVotingMember: z.boolean(),
  totpEnabled: z.boolean(),
});

const toPerson = (u: UserRow): z.infer<typeof person> => ({
  id: u.id,
  username: u.username,
  displayName: u.displayName,
  role: u.role as z.infer<typeof role>,
  status: u.status as 'active' | 'disabled',
  isVotingMember: u.isVotingMember,
  totpEnabled: u.totpEnabledAt !== null,
});

/** What the audit log records about a user. */
const recorded = (u: UserRow): Record<string, JsonValue> => ({
  display_name: u.displayName,
  role: u.role,
  status: u.status,
  is_voting_member: u.isVotingMember,
});

/** Locks the target and every active admin, in one order, and says who they are. */
async function lockForChange(tx: Tx, targetId: string) {
  const rows = await tx
    .select()
    .from(users)
    .where(or(eq(users.id, targetId), and(eq(users.role, 'admin'), eq(users.status, 'active'))))
    .orderBy(asc(users.id))
    .for('update');
  const target = rows.find((u) => u.id === targetId);
  if (!target) throw new Refused(404, 'not_found', 'No such person.');
  const admins = rows.filter((u) => u.role === 'admin' && u.status === 'active');
  const isLastAdmin = admins.length === 1 && admins[0]!.id === targetId;
  return { target, isLastAdmin };
}

const lastAdmin = () =>
  new Refused(409, 'last_admin', 'The household needs at least one active admin.');

function record(
  tx: Tx,
  actor: SignedInUser,
  target: { id: string },
  action: string,
  summary: string,
  before: Record<string, JsonValue> | null,
  after: Record<string, JsonValue> | null,
) {
  return appendAudit(tx, {
    actor: { id: actor.id, username: actor.username },
    entity: { type: 'user', id: target.id },
    action,
    summary,
    diff: { before, after },
  });
}

async function update(tx: Tx, actor: SignedInUser, id: string, values: Partial<UserRow>) {
  const [next] = await tx
    .update(users)
    .set({ ...values, updatedAt: new Date(), updatedBy: actor.id })
    .where(eq(users.id, id))
    .returning();
  return next!;
}

const newPassword = () => randomBytes(12).toString('base64url');
const idParams = z.object({ id: z.uuid() });
const admin = { config: { access: 'admin' as const } };

export const userRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get(
    '/api/v1/users',
    { ...admin, schema: { response: { 200: z.object({ users: z.array(person) }) } } },
    async () => {
      const rows = await db.select().from(users).orderBy(asc(users.username));
      return { users: rows.map(toPerson) };
    },
  );

  // Everyone may see who is in the household: entries say who paid and who shares.
  app.get(
    '/api/v1/members',
    {
      schema: {
        response: {
          200: z.object({
            members: z.array(
              z.object({ id: z.string(), displayName: z.string(), active: z.boolean() }),
            ),
          }),
        },
      },
    },
    async () => {
      const rows = await db.select().from(users).orderBy(asc(users.id));
      return {
        members: rows.map((u) => ({
          id: u.id,
          displayName: u.displayName,
          active: u.status === 'active',
        })),
      };
    },
  );

  app.post(
    '/api/v1/users',
    {
      ...admin,
      schema: {
        body: z.object({
          username: z.string().regex(/^[A-Za-z0-9._-]{2,32}$/),
          displayName,
          role,
          isVotingMember: z.boolean().default(true),
        }),
        response: {
          201: z.object({ user: person, temporaryPassword: z.string() }),
          409: errorBody,
        },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const temporaryPassword = newPassword();
      const passwordHash = await hashPassword(temporaryPassword);
      try {
        const user = await db.transaction(async (tx) => {
          const [taken] = await tx
            .select({ id: users.id })
            .from(users)
            .where(sql`lower(${users.username}::text) = lower(${req.body.username})`);
          if (taken) throw new Refused(409, 'username_taken', 'That username is already used.');
          const [created] = await tx
            .insert(users)
            .values({ ...req.body, passwordHash, createdBy: actor.id })
            .returning();
          await record(
            tx,
            actor,
            created!,
            'user.created',
            `${created!.displayName} (${created!.username}) added as ${created!.role}`,
            null,
            { username: created!.username, ...recorded(created!) },
          );
          return created!;
        });
        return reply.code(201).send({ user: toPerson(user), temporaryPassword });
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.patch(
    '/api/v1/users/:id',
    {
      ...admin,
      schema: {
        params: idParams,
        body: z.object({
          displayName: displayName.optional(),
          role: role.optional(),
          isVotingMember: z.boolean().optional(),
        }),
        response: { 200: z.object({ user: person }), 404: errorBody, 409: errorBody },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      try {
        const user = await db.transaction(async (tx) => {
          const { target, isLastAdmin } = await lockForChange(tx, req.params.id);
          if (req.body.role === 'member' && isLastAdmin) throw lastAdmin();
          const next = { ...target, ...req.body } as UserRow;
          const before = recorded(target);
          const after = recorded(next);
          const changed = Object.keys(after).filter((k) => before[k] !== after[k]);
          if (changed.length === 0) return target;

          const saved = await update(tx, actor, target.id, req.body);
          const pick = (side: Record<string, JsonValue>, keys: string[]) =>
            Object.fromEntries(keys.map((k) => [k, side[k]!]));
          if (changed.includes('role')) {
            await record(
              tx,
              actor,
              target,
              'user.role_changed',
              `${saved.displayName} is now ${saved.role === 'admin' ? 'an admin' : 'a member'}`,
              pick(before, ['role']),
              pick(after, ['role']),
            );
          }
          const others = changed.filter((k) => k !== 'role');
          if (others.length > 0) {
            await record(
              tx,
              actor,
              target,
              'user.updated',
              `${saved.displayName}'s details changed`,
              pick(before, others),
              pick(after, others),
            );
          }
          return saved;
        });
        return { user: toPerson(user) };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  for (const status of ['disabled', 'active'] as const) {
    const verb = status === 'disabled' ? 'disable' : 'enable';
    app.post(
      `/api/v1/users/:id/${verb}`,
      {
        ...admin,
        schema: {
          params: idParams,
          response: { 200: z.object({ user: person }), 404: errorBody, 409: errorBody },
        },
      },
      async (req, reply) => {
        const actor = req.auth!.user;
        try {
          const user = await db.transaction(async (tx) => {
            if (status === 'disabled' && req.params.id === actor.id)
              throw new Refused(409, 'not_yourself', 'You cannot disable your own account.');
            const { target, isLastAdmin } = await lockForChange(tx, req.params.id);
            if (target.status === status) return target;
            if (status === 'disabled' && isLastAdmin) throw lastAdmin();

            const saved = await update(tx, actor, target.id, {
              status,
              failedLogins: 0,
              lockedUntil: null,
            });
            if (status === 'disabled') await revokeAllSessions(tx, target.id);
            await record(
              tx,
              actor,
              target,
              `user.${verb}d`,
              `${target.displayName} was ${verb}d`,
              { status: target.status },
              { status },
            );
            return saved;
          });
          return { user: toPerson(user) };
        } catch (err) {
          return refuse(err, reply);
        }
      },
    );
  }

  app.post(
    '/api/v1/users/:id/reset-password',
    {
      ...admin,
      schema: {
        params: idParams,
        response: {
          200: z.object({ temporaryPassword: z.string() }),
          404: errorBody,
          409: errorBody,
        },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      if (req.params.id === actor.id) {
        return reply.code(409).send({
          error: 'not_yourself',
          message: 'Change your own password in Settings.',
        });
      }
      const temporaryPassword = newPassword();
      const passwordHash = await hashPassword(temporaryPassword);
      try {
        await db.transaction(async (tx) => {
          const { target } = await lockForChange(tx, req.params.id);
          await update(tx, actor, target.id, {
            passwordHash,
            passwordChangedAt: new Date(),
            failedLogins: 0,
            lockedUntil: null,
          });
          await revokeAllSessions(tx, target.id);
          await record(
            tx,
            actor,
            target,
            'user.password_reset',
            `${actor.displayName} reset ${target.displayName}'s password`,
            null,
            null,
          );
        });
        return { temporaryPassword };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  /** For someone who has lost both their authenticator and their recovery codes. */
  app.post(
    '/api/v1/users/:id/reset-totp',
    {
      ...admin,
      schema: {
        params: idParams,
        response: { 200: z.object({ user: person }), 404: errorBody, 409: errorBody },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      // Your own needs your password and a code, in Settings.
      if (req.params.id === actor.id) {
        return reply
          .code(409)
          .send({ error: 'not_yourself', message: 'Turn off your own two-factor in Settings.' });
      }
      try {
        const user = await db.transaction(async (tx) => {
          const { target } = await lockForChange(tx, req.params.id);
          if (!target.totpEnabledAt) return target;

          const saved = await update(tx, actor, target.id, {
            totpSecretEnc: null,
            totpEnabledAt: null,
            totpLastStep: null,
            failedLogins: 0,
            lockedUntil: null,
          });
          await tx
            .update(totpRecoveryCodes)
            .set({ usedAt: new Date() })
            .where(and(eq(totpRecoveryCodes.userId, target.id), isNull(totpRecoveryCodes.usedAt)));
          await revokeAllSessions(tx, target.id);
          await record(
            tx,
            actor,
            target,
            'user.totp_reset',
            `${actor.displayName} turned off ${target.displayName}'s two-factor sign-in`,
            null,
            null,
          );
          return saved;
        });
        return { user: toPerson(user) };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );
};
