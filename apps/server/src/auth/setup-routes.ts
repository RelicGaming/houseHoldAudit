import { sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { AUDIT_LOCK_KEY } from '../audit/append.js';
import type { Db } from '../db/client.js';
import { createHousehold } from '../household/create.js';
import { errorBody } from '../http/errors.js';
import { hashPassword, passwordProblem } from './password.js';
import { adminExists, isSetupToken } from './setup.js';

const name = z.string().trim().min(1).max(100);
const setupBody = z.object({
  token: z.string(),
  householdName: name,
  username: z.string().regex(/^[A-Za-z0-9._-]{2,32}$/),
  displayName: name,
  password: z.string().superRefine((value, ctx) => {
    const problem = passwordProblem(value);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  }),
});

const setupComplete = {
  error: 'setup_complete',
  message: 'Setup is already done. Sign in instead.',
};

export const setupRoutes: FastifyPluginAsyncZod<{ db: Db; setupToken?: string | null }> = async (
  app,
  { db, setupToken },
) => {
  app.get(
    '/api/v1/setup/status',
    {
      config: { access: 'public' },
      schema: { response: { 200: z.object({ required: z.boolean() }) } },
    },
    async () => ({ required: !(await adminExists(db)) }),
  );

  app.post(
    '/api/v1/setup',
    {
      config: { access: 'public' },
      schema: {
        body: setupBody,
        response: { 201: z.object({ username: z.string() }), 403: errorBody, 409: errorBody },
      },
    },
    async (req, reply) => {
      const { token, householdName, username, displayName, password } = req.body;
      if (await adminExists(db)) return reply.code(409).send(setupComplete);
      if (!isSetupToken(setupToken, token))
        return reply.code(403).send({
          error: 'invalid_setup_token',
          message: 'That setup link is not valid. Use the newest one in the container log.',
        });

      const passwordHash = await hashPassword(password);
      const created = await db.transaction(async (tx) => {
        // Taken before the check, so a second setup waits and then sees the first one's admin.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${AUDIT_LOCK_KEY})`);
        if (await adminExists(tx)) return false;
        await createHousehold(tx, {
          name: householdName,
          members: [{ username, displayName, role: 'admin', passwordHash }],
          recordedAs: 'first-member',
          via: 'first-run setup',
        });
        return true;
      });
      if (!created) return reply.code(409).send(setupComplete);
      return reply.code(201).send({ username });
    },
  );
};
