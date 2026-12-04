/** Signing in with an OpenID Connect provider, and linking a person's account to it. */
import { and, eq } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { Db } from '../db/client.js';
import { userIdentities, users } from '../db/schema.js';
import { readCookie, SESSION_COOKIE, ssoCookie, SSO_COOKIE } from '../http/cookies.js';
import { errorBody } from '../http/errors.js';
import { clientOf } from '../http/guards.js';
import { appendAuthEvent } from './events.js';
import { createOidc } from './oidc.js';
import type { AuthHelpers } from './route-helpers.js';
import { createSession, findSession } from './sessions.js';

const DAY_MS = 86_400_000;
const notEnabled = {
  error: 'not_found',
  message: 'Single sign-on is not set up.',
} as const;

export const ssoRoutes: FastifyPluginAsyncZod<{
  db: Db;
  config: AppConfig;
  helpers: AuthHelpers;
}> = async (app, { db, config, helpers }) => {
  const oidc = createOidc(config);
  const { setCookie, isSecure, waitFor } = helpers;

  const go = (reply: FastifyReply, to: string) => reply.code(302).header('location', to).send();
  const keepCookie = (req: Parameters<typeof isSecure>[0], reply: FastifyReply, sealed: string) =>
    void reply.header(
      'set-cookie',
      ssoCookie(sealed, { maxAgeSeconds: sealed ? 600 : 0, secure: isSecure(req) }),
    );

  app.get(
    '/api/v1/auth/sso',
    {
      config: { access: 'public' },
      schema: { response: { 200: z.object({ enabled: z.boolean(), name: z.string() }) } },
    },
    async () => ({ enabled: oidc !== null, name: oidc?.name ?? '' }),
  );

  /** It is a person's browser that asks, so trouble sends them back with a message. */
  const begin =
    (purpose: 'login' | 'link') =>
    async (req: Parameters<typeof isSecure>[0], reply: FastifyReply) => {
      if (!oidc) return reply.code(404).send(notEnabled);
      const home = purpose === 'link' ? '/settings' : '/';
      if (waitFor(req) > 0) return go(reply, `${home}?sso_error=busy`);
      try {
        const { url, sealed } = await oidc.begin(purpose, req.auth?.user.id ?? null);
        keepCookie(req, reply, sealed);
        return go(reply, url);
      } catch (err) {
        req.log.error({ err }, 'could not reach the sign-in provider');
        return go(reply, `${home}?sso_error=unreachable`);
      }
    };

  const responses = { 404: errorBody };
  app.get(
    '/api/v1/auth/sso/start',
    { config: { access: 'public' }, schema: { response: responses } },
    begin('login'),
  );
  app.get('/api/v1/auth/sso/link', { schema: { response: responses } }, begin('link'));

  app.get(
    '/api/v1/auth/sso/callback',
    {
      config: { access: 'public' },
      // It signs people in, so it is listed with the routes that change something.
      exposeHeadRoute: false,
      schema: { response: { 404: errorBody, 429: errorBody } },
    },
    async (req, reply) => {
      if (!oidc) return reply.code(404).send(notEnabled);
      if (waitFor(req) > 0) return go(reply, '/?sso_error=busy');
      const client = clientOf(req);
      const finished = await oidc.finish(
        readCookie(req.headers.cookie, SSO_COOKIE),
        new URL(req.url, config.APP_BASE_URL).search,
      );
      keepCookie(req, reply, ''); // it is good for one try
      const back = (purpose: 'login' | 'link' | null, result: string) =>
        go(reply, `${purpose === 'link' ? '/settings' : '/'}?${result}`);

      if (!finished.ok) return back(finished.purpose, `sso_error=${finished.reason}`);

      if (finished.purpose === 'login') {
        const [found] = await db
          .select({ identity: userIdentities.id, user: users })
          .from(userIdentities)
          .innerJoin(users, eq(users.id, userIdentities.userId))
          .where(
            and(
              eq(userIdentities.issuer, oidc.issuer),
              eq(userIdentities.subject, finished.subject),
            ),
          );
        const refusal = !found ? 'not_linked' : found.user.status !== 'active' ? 'disabled' : null;
        if (refusal || !found) {
          await db.transaction((tx) =>
            appendAuthEvent(tx, {
              action: 'auth.login_failed',
              user: found ? { id: found.user.id, username: found.user.username } : null,
              summary: found
                ? `Failed sign-in for ${found.user.username}`
                : 'Failed sign-in with a provider login that is not linked',
              client,
              meta: { reason: `sso_${refusal ?? 'not_linked'}` },
            }),
          );
          return back('login', `sso_error=${refusal ?? 'not_linked'}`);
        }
        const { user } = found;
        const token = await db.transaction(async (tx) => {
          const now = new Date();
          await tx
            .update(userIdentities)
            .set({ lastLoginAt: now })
            .where(eq(userIdentities.id, found.identity));
          await tx.update(users).set({ lastLoginAt: now }).where(eq(users.id, user.id));
          const session = await createSession(tx, user.id, client, {
            lifetimeMs: config.SESSION_MAX_DAYS * DAY_MS,
            mfaPassed: true,
            viaSso: true,
          });
          await appendAuthEvent(tx, {
            action: 'auth.sso_login',
            user,
            summary: `${user.displayName} signed in with ${oidc.name}`,
            client,
            meta: { provider: oidc.name },
          });
          return session;
        });
        setCookie(req, reply, token);
        return go(reply, '/');
      }

      // Linking: only for the person who started it, still signed in as themselves.
      const token = readCookie(req.headers.cookie, SESSION_COOKIE);
      const session = token ? await findSession(db, token, config.SESSION_IDLE_DAYS) : null;
      if (!session || session.stage !== 'full' || session.user.id !== finished.userId) {
        return back('link', 'sso_error=failed');
      }
      const { user } = session;
      const linked = await db.transaction(async (tx) => {
        const taken = await tx
          .select({
            userId: userIdentities.userId,
            issuer: userIdentities.issuer,
            subject: userIdentities.subject,
          })
          .from(userIdentities)
          .where(eq(userIdentities.issuer, oidc.issuer));
        const mine = taken.find((i) => i.userId === user.id);
        const same = taken.find((i) => i.subject === finished.subject);
        if (same?.userId === user.id) return 'again' as const;
        if (same || mine) return 'already_linked' as const;
        await tx.insert(userIdentities).values({
          userId: user.id,
          issuer: oidc.issuer,
          subject: finished.subject,
          email: finished.email.slice(0, 320),
        });
        await appendAuthEvent(tx, {
          action: 'auth.sso_linked',
          user,
          summary: `${user.displayName} linked ${oidc.name} to their account`,
          client,
          meta: { provider: oidc.name },
        });
        return 'linked' as const;
      });
      return back('link', linked === 'already_linked' ? 'sso_error=already_linked' : 'sso=linked');
    },
  );

  app.get(
    '/api/v1/auth/identities',
    {
      schema: {
        response: {
          200: z.object({
            identities: z.array(
              z.object({
                id: z.string(),
                provider: z.string(),
                email: z.string(),
                linkedAt: z.string(),
                lastLoginAt: z.string().nullable(),
              }),
            ),
          }),
        },
      },
    },
    async (req) => {
      const rows = await db
        .select()
        .from(userIdentities)
        .where(eq(userIdentities.userId, req.auth!.user.id));
      return {
        identities: rows.map((r) => ({
          id: r.id,
          provider: oidc && r.issuer === oidc.issuer ? oidc.name : r.issuer,
          email: r.email,
          linkedAt: r.linkedAt.toISOString(),
          lastLoginAt: r.lastLoginAt?.toISOString() ?? null,
        })),
      };
    },
  );

  app.delete(
    '/api/v1/auth/identities/:id',
    { schema: { params: z.object({ id: z.uuid() }), response: { 204: z.null(), 404: errorBody } } },
    async (req, reply) => {
      const { user } = req.auth!;
      const removed = await db.transaction(async (tx) => {
        const [row] = await tx
          .delete(userIdentities)
          .where(and(eq(userIdentities.id, req.params.id), eq(userIdentities.userId, user.id)))
          .returning();
        if (!row) return null;
        const provider = oidc && row.issuer === oidc.issuer ? oidc.name : 'A provider';
        await appendAuthEvent(tx, {
          action: 'auth.sso_unlinked',
          user,
          summary: `${user.displayName} unlinked ${provider} from their account`,
          client: clientOf(req),
          meta: { provider },
        });
        return row;
      });
      if (!removed) {
        return reply.code(404).send({ error: 'not_found', message: 'No such linked sign-in.' });
      }
      return reply.code(204).send(null);
    },
  );
};
