import { eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { Db } from '../db/client.js';
import { users } from '../db/schema.js';
import { errorBody } from '../http/errors.js';
import { clientOf } from '../http/guards.js';
import { appendAuthEvent } from './events.js';
import { hashPassword, passwordProblem, verifyPassword } from './password.js';
import { passwordField, userSchema, type AuthHelpers } from './route-helpers.js';
import { listSessions, revokeAllSessions, revokeSession } from './sessions.js';
import { signIn } from './sign-in.js';

export const authRoutes: FastifyPluginAsyncZod<{
  db: Db;
  config: AppConfig;
  helpers: AuthHelpers;
}> = async (app, { db, config, helpers }) => {
  const { tooMany, setCookie } = helpers;

  app.post(
    '/api/v1/auth/login',
    {
      config: { access: 'public' },
      schema: {
        body: z.object({ username: z.string().min(1).max(64), password: passwordField }),
        response: {
          200: z.union([
            z.object({ mfaRequired: z.literal(true) }),
            z.object({ user: userSchema }),
          ]),
          401: errorBody,
          429: errorBody,
        },
      },
    },
    async (req, reply) => {
      if (tooMany(req, reply)) return reply;
      const result = await signIn(db, req.body, clientOf(req), config.SESSION_MAX_DAYS);
      if (!result) {
        return reply.code(401).send({
          error: 'invalid_credentials',
          message:
            'Wrong username or password. After several failures, sign-in pauses for a while.',
        });
      }
      setCookie(req, reply, result.token);
      return result.mfaRequired ? { mfaRequired: true as const } : { user: result.user };
    },
  );

  app.get(
    '/api/v1/auth/me',
    {
      config: { allow: ['needs-enrolment'] },
      schema: {
        response: { 200: z.object({ user: userSchema, totpEnrolmentRequired: z.boolean() }) },
      },
    },
    async (req) => ({
      user: req.auth!.user,
      totpEnrolmentRequired: req.auth!.stage === 'needs-enrolment',
    }),
  );

  const anyStage = { config: { allow: ['needs-code' as const, 'needs-enrolment' as const] } };

  app.post('/api/v1/auth/logout', anyStage, async (req, reply) => {
    const { user, sessionId } = req.auth!;
    await db.transaction(async (tx) => {
      await revokeSession(tx, user.id, sessionId);
      await appendAuthEvent(tx, {
        action: 'auth.logout',
        user,
        summary: `${user.displayName} signed out`,
        client: clientOf(req),
      });
    });
    setCookie(req, reply, '');
    return reply.code(204).send();
  });

  app.get('/api/v1/auth/sessions', async (req) => {
    const { user, sessionId } = req.auth!;
    const rows = await listSessions(db, user, config.SESSION_IDLE_DAYS);
    return { sessions: rows.map((s) => ({ ...s, current: s.id === sessionId })) };
  });

  app.delete(
    '/api/v1/auth/sessions/:id',
    { schema: { params: z.object({ id: z.uuid() }) } },
    async (req, reply) => {
      const { user } = req.auth!;
      const revoked = await db.transaction(async (tx) => {
        if (!(await revokeSession(tx, user.id, req.params.id))) return false;
        await appendAuthEvent(tx, {
          action: 'auth.session_revoked',
          user,
          summary: `${user.displayName} signed out one of their devices`,
          client: clientOf(req),
          meta: { session_id: req.params.id },
        });
        return true;
      });
      if (!revoked) return reply.code(404).send({ error: 'not_found', message: 'No such device.' });
      return reply.code(204).send();
    },
  );

  app.delete('/api/v1/auth/sessions', async (req) => {
    const { user, sessionId } = req.auth!;
    const revoked = await db.transaction(async (tx) => {
      const count = await revokeAllSessions(tx, user.id, sessionId);
      if (count > 0) {
        await appendAuthEvent(tx, {
          action: 'auth.session_revoked',
          user,
          summary: `${user.displayName} signed out their other devices`,
          client: clientOf(req),
          meta: { revoked: count },
        });
      }
      return count;
    });
    return { revoked };
  });

  app.post(
    '/api/v1/auth/password',
    {
      schema: {
        body: z.object({ currentPassword: passwordField, newPassword: z.string().max(1024) }),
        response: { 204: z.null(), 400: errorBody, 403: errorBody, 429: errorBody },
      },
    },
    async (req, reply) => {
      if (tooMany(req, reply)) return reply;
      const { user, sessionId } = req.auth!;
      const { currentPassword, newPassword } = req.body;
      const [row] = await db
        .select({ passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.id, user.id));
      if (!row || !(await verifyPassword(row.passwordHash, currentPassword))) {
        return reply
          .code(403)
          .send({ error: 'wrong_password', message: 'Your current password is not right.' });
      }
      const problem = passwordProblem(newPassword);
      if (problem) return reply.code(400).send({ error: 'weak_password', message: problem });

      const passwordHash = await hashPassword(newPassword);
      await db.transaction(async (tx) => {
        const now = new Date();
        await tx
          .update(users)
          .set({ passwordHash, passwordChangedAt: now, updatedAt: now, updatedBy: user.id })
          .where(eq(users.id, user.id));
        await revokeAllSessions(tx, user.id, sessionId);
        await appendAuthEvent(tx, {
          action: 'auth.password_changed',
          user,
          summary: `${user.displayName} changed their password`,
          client: clientOf(req),
        });
      });
      return reply.code(204).send(null);
    },
  );
};
