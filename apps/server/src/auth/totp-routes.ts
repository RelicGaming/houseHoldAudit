/** Turning two-factor on and off, and the second step of signing in. */
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import { createSecretBox } from '../crypto/secret-box.js';
import type { Db, Tx } from '../db/client.js';
import { household, sessions, totpRecoveryCodes, users } from '../db/schema.js';
import { errorBody } from '../http/errors.js';
import { clientOf } from '../http/guards.js';
import { appendAuthEvent } from './events.js';
import { verifyPassword } from './password.js';
import { hashRecoveryCode, newRecoveryCodes } from './recovery-codes.js';
import { passwordField, userSchema, type AuthHelpers } from './route-helpers.js';
import { revokeAllSessions } from './sessions.js';
import { completeSignIn } from './sign-in.js';
import { base32Encode, newTotpSecret, otpauthUri, verifyTotp } from './totp.js';

const code = z.string().max(20);
const wrongCode = { error: 'wrong_code', message: 'That code is not right. Try the next one.' };
const wrongPassword = { error: 'wrong_password', message: 'Your password is not right.' };

const lockUser = async (tx: Tx, id: string) => {
  const [user] = await tx.select().from(users).where(eq(users.id, id)).for('update');
  return user!;
};

const retireRecoveryCodes = (tx: Tx, userId: string) =>
  tx
    .update(totpRecoveryCodes)
    .set({ usedAt: new Date() })
    .where(and(eq(totpRecoveryCodes.userId, userId), isNull(totpRecoveryCodes.usedAt)));

export const totpRoutes: FastifyPluginAsyncZod<{
  db: Db;
  config: AppConfig;
  helpers: AuthHelpers;
}> = async (app, { db, config, helpers }) => {
  const box = config.APP_ENCRYPTION_KEY ? createSecretBox(config.APP_ENCRYPTION_KEY) : null;
  const unavailable = {
    error: 'totp_unavailable',
    message: 'Set APP_ENCRYPTION_KEY on the server to use two-factor sign-in.',
  };
  const loadUser = async (id: string) => {
    const [user] = await db.select().from(users).where(eq(users.id, id));
    return user!;
  };

  app.post(
    '/api/v1/auth/totp/setup',
    {
      config: { allow: ['needs-enrolment'] },
      schema: {
        body: z.object({ password: passwordField }),
        response: {
          200: z.object({ secret: z.string(), otpauthUri: z.string() }),
          403: errorBody,
          409: errorBody,
          429: errorBody,
          503: errorBody,
        },
      },
    },
    async (req, reply) => {
      if (helpers.tooMany(req, reply)) return reply;
      if (!box) return reply.code(503).send(unavailable);
      const row = await loadUser(req.auth!.user.id);
      if (!(await verifyPassword(row.passwordHash, req.body.password)))
        return reply.code(403).send(wrongPassword);
      if (row.totpEnabledAt)
        return reply
          .code(409)
          .send({ error: 'totp_already_on', message: 'Two-factor is already on.' });

      const secret = newTotpSecret();
      await db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({ totpSecretEnc: box.seal(secret) })
          .where(eq(users.id, row.id));
        await appendAuthEvent(tx, {
          action: 'auth.totp_setup_started',
          user: row,
          summary: `${row.displayName} started setting up two-factor sign-in`,
          client: clientOf(req),
        });
      });
      return {
        secret: base32Encode(secret),
        otpauthUri: otpauthUri({ secret, username: row.username, issuer: config.APP_NAME }),
      };
    },
  );

  app.post(
    '/api/v1/auth/totp/enable',
    {
      config: { allow: ['needs-enrolment'] },
      schema: {
        body: z.object({ code }),
        response: {
          200: z.object({ recoveryCodes: z.array(z.string()) }),
          400: errorBody,
          409: errorBody,
          429: errorBody,
          503: errorBody,
        },
      },
    },
    async (req, reply) => {
      if (helpers.tooMany(req, reply)) return reply;
      if (!box) return reply.code(503).send(unavailable);
      const { user, sessionId } = req.auth!;
      const recoveryCodes = newRecoveryCodes();
      const outcome = await db.transaction(async (tx) => {
        const row = await lockUser(tx, user.id);
        if (row.totpEnabledAt || !row.totpSecretEnc) return 'not_pending';
        const step = verifyTotp(box.open(row.totpSecretEnc), req.body.code);
        if (step === null) return 'wrong_code';

        await tx
          .update(users)
          .set({ totpEnabledAt: new Date(), totpLastStep: step })
          .where(eq(users.id, user.id));
        await retireRecoveryCodes(tx, user.id);
        await tx.insert(totpRecoveryCodes).values(
          recoveryCodes.map((c) => ({
            userId: user.id,
            codeHash: hashRecoveryCode(c),
            createdAt: new Date(),
          })),
        );
        // Other devices signed in with the password alone, so they sign in again.
        await revokeAllSessions(tx, user.id, sessionId);
        await tx.update(sessions).set({ mfaPassed: true }).where(eq(sessions.id, sessionId));
        await appendAuthEvent(tx, {
          action: 'auth.totp_enabled',
          user,
          summary: `${user.displayName} turned on two-factor sign-in`,
          client: clientOf(req),
        });
        return 'ok';
      });
      if (outcome === 'wrong_code') return reply.code(400).send(wrongCode);
      if (outcome === 'not_pending')
        return reply
          .code(409)
          .send({ error: 'totp_not_started', message: 'Start two-factor setup again.' });
      return { recoveryCodes };
    },
  );

  app.post(
    '/api/v1/auth/totp/disable',
    {
      schema: {
        body: z.object({ password: passwordField, code }),
        response: {
          204: z.null(),
          400: errorBody,
          403: errorBody,
          409: errorBody,
          429: errorBody,
          503: errorBody,
        },
      },
    },
    async (req, reply) => {
      if (helpers.tooMany(req, reply)) return reply;
      if (!box) return reply.code(503).send(unavailable);
      const { user } = req.auth!;
      const row = await loadUser(user.id);
      if (!(await verifyPassword(row.passwordHash, req.body.password)))
        return reply.code(403).send(wrongPassword);
      const [home] = await db.select({ required: household.requireTotp }).from(household);
      if (home?.required)
        return reply.code(409).send({
          error: 'totp_required',
          message: 'This household requires two-factor sign-in.',
        });

      const done = await db.transaction(async (tx) => {
        const locked = await lockUser(tx, user.id);
        if (!locked.totpEnabledAt || !locked.totpSecretEnc) return false;
        const secret = box.open(locked.totpSecretEnc);
        if (verifyTotp(secret, req.body.code, new Date(), locked.totpLastStep) === null)
          return false;
        await tx
          .update(users)
          .set({ totpSecretEnc: null, totpEnabledAt: null, totpLastStep: null })
          .where(eq(users.id, user.id));
        await retireRecoveryCodes(tx, user.id);
        await appendAuthEvent(tx, {
          action: 'auth.totp_disabled',
          user,
          summary: `${user.displayName} turned off two-factor sign-in`,
          client: clientOf(req),
        });
        return true;
      });
      if (!done) return reply.code(400).send(wrongCode);
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/api/v1/auth/login/totp',
    {
      config: { allow: ['needs-code'] },
      schema: {
        body: z.union([z.object({ code }), z.object({ recoveryCode: z.string().max(40) })]),
        response: {
          200: z.object({ user: userSchema }),
          401: errorBody,
          409: errorBody,
          429: errorBody,
          503: errorBody,
        },
      },
    },
    async (req, reply) => {
      if (helpers.tooMany(req, reply)) return reply;
      if (!box) return reply.code(503).send(unavailable);
      if (req.auth!.stage !== 'needs-code')
        return reply
          .code(409)
          .send({ error: 'already_signed_in', message: 'You are already signed in.' });
      const result = await completeSignIn(db, {
        session: req.auth!,
        answer: req.body,
        client: clientOf(req),
        maxDays: config.SESSION_MAX_DAYS,
        openSecret: box.open,
      });
      if (!result) return reply.code(401).send(wrongCode);
      helpers.setCookie(req, reply, result.token);
      return { user: result.user };
    },
  );
};
