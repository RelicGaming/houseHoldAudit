import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import helmet from '@fastify/helmet';
import fastifyStatic from '@fastify/static';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { sql } from 'drizzle-orm';
import Fastify, { type RouteOptions } from 'fastify';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { z } from 'zod';
import { createChainMonitor, type ChainMonitor } from './audit/chain-monitor.js';
import { accountRoutes } from './accounts/routes.js';
import { attachmentRoutes } from './attachments/routes.js';
import { auditRoutes } from './audit/routes.js';
import { authRoutes } from './auth/auth-routes.js';
import { createAuthHelpers } from './auth/route-helpers.js';
import { ssoRoutes } from './auth/sso-routes.js';
import { totpRoutes } from './auth/totp-routes.js';
import { setupRoutes } from './auth/setup-routes.js';
import { billRoutes } from './bills/routes.js';
import { categoryRoutes } from './categories/routes.js';
import { entryRoutes } from './entries/routes.js';
import { listingRoutes } from './listings/routes.js';
import { dashboardRoutes } from './dashboard/routes.js';
import { channelRoutes } from './notifications/channel-routes.js';
import { notificationRoutes } from './notifications/routes.js';
import { contributionRoutes } from './contributions/routes.js';
import type { AppConfig } from './config.js';
import type { Db } from './db/client.js';
import { loanRoutes } from './loans/routes.js';
import { statementRoutes } from './loans/statement-routes.js';
import { mortgageRoutes } from './mortgage/routes.js';
import { noteRoutes } from './notes/routes.js';
import { householdRoutes } from './household/routes.js';
import { registerGuards } from './http/guards.js';
import { projectRoutes } from './projects/routes.js';
import { taskRoutes } from './projects/task-routes.js';
import { voteRoutes } from './projects/vote-routes.js';
import { userRoutes } from './users/routes.js';
import { APP_VERSION } from './version.js';

export { APP_VERSION };

export interface AppDeps {
  config: AppConfig;
  db: Db;
  /** Set while no admin exists; see auth/setup.ts. */
  setupToken?: string | null;
  /** The audit chain self-check, shared with the nightly timer. */
  monitor?: ChainMonitor;
  /** Told about every route; lets a test insist that each one that writes is audited. */
  onRoute?: (route: RouteOptions) => void;
}

function findWebDist(config: AppConfig): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  // An explicit WEB_DIST_DIR is the only place looked, so a wrong setting is not masked.
  const candidates = config.WEB_DIST_DIR
    ? [config.WEB_DIST_DIR]
    : [
        resolve(here, '../public'), // runtime image: /app/dist + /app/public
        resolve(here, '../../web/dist'), // repo checkout: apps/server/src → apps/web/dist
      ];
  return candidates.find((p) => existsSync(resolve(p, 'index.html'))) ?? null;
}

const healthSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  version: z.string(),
  db: z.enum(['ok', 'down']),
  chain: z.enum(['ok', 'mismatch', 'unknown']),
  head: z.object({ seq: z.number(), entry_hash: z.string() }).nullable(),
});

const metaSchema = z.object({
  name: z.string(),
  version: z.string(),
  locale: z.string(),
  currency: z.string(),
  timezone: z.string(),
  dateFormat: z.string(),
});

export async function buildApp(deps: AppDeps) {
  const { config, db } = deps;
  const app = Fastify({
    logger:
      config.NODE_ENV === 'test'
        ? false
        : {
            level: config.LOG_LEVEL,
            redact: [
              'req.headers.cookie',
              'req.headers.authorization',
              'res.headers["set-cookie"]',
            ],
            ...(config.NODE_ENV === 'development'
              ? { transport: { target: 'pino-pretty', options: { translateTime: 'SYS:HH:MM:ss' } } }
              : {}),
          },
    // Trust exactly TRUST_PROXY reverse-proxy hops for the client IP (0 = none).
    trustProxy: (_addr: string, hop: number) => hop < config.TRUST_PROXY,
    bodyLimit: 1024 * 1024,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  if (deps.onRoute) app.addHook('onRoute', deps.onRoute);
  const monitor =
    deps.monitor ?? createChainMonitor(db, (message, err) => app.log.error({ err }, message));
  app.setSerializerCompiler(serializerCompiler);

  // Added before any route, so that every route is covered.
  registerGuards(app, { config, db });

  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", ...(config.API_DOCS ? ["'unsafe-inline'"] : [])],
        // https: for listing photos, which are shown from the sites that list them.
        imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
    hsts: false, // TLS is terminated by your reverse proxy; let it set HSTS.
  });

  if (config.API_DOCS) {
    await app.register(swagger, {
      openapi: { info: { title: `${config.APP_NAME} API`, version: APP_VERSION } },
      transform: jsonSchemaTransform,
    });
    await app.register(swaggerUi, { routePrefix: '/api/docs' });
  }

  // Liveness, a cheap chain check (does the head point at the last row?) and the result of the
  // last full check.
  app.get(
    '/healthz',
    { schema: { response: { 200: healthSchema, 503: healthSchema } } },
    async (_req, reply) => {
      try {
        const rows = (await db.execute(sql`
        SELECT h.seq::text AS head_seq, h.entry_hash AS head_hash,
               l.seq::text AS last_seq, l.entry_hash AS last_hash
          FROM audit_head h
          LEFT JOIN LATERAL (SELECT seq, entry_hash FROM audit_log ORDER BY seq DESC LIMIT 1) l ON true
         WHERE h.id = 1`)) as unknown as {
          head_seq: string;
          head_hash: string;
          last_seq: string | null;
          last_hash: string | null;
        }[];
        const r = rows[0];
        if (!r)
          return reply.code(503).send({
            status: 'degraded',
            version: APP_VERSION,
            db: 'ok',
            chain: 'unknown',
            head: null,
          });
        const consistent =
          monitor.status().ok !== false &&
          (r.last_seq === null
            ? r.head_seq === '0'
            : r.last_seq === r.head_seq && r.last_hash === r.head_hash);
        const body = {
          status: consistent ? ('ok' as const) : ('degraded' as const),
          version: APP_VERSION,
          db: 'ok' as const,
          chain: consistent ? ('ok' as const) : ('mismatch' as const),
          head: { seq: Number(r.head_seq), entry_hash: r.head_hash },
        };
        return reply.code(consistent ? 200 : 503).send(body);
      } catch (err) {
        app.log.error({ err }, 'health check failed');
        return reply.code(503).send({
          status: 'degraded',
          version: APP_VERSION,
          db: 'down',
          chain: 'unknown',
          head: null,
        });
      }
    },
  );

  app.get(
    '/api/v1/meta',
    { config: { access: 'public' }, schema: { response: { 200: metaSchema } } },
    async () => ({
      name: config.APP_NAME,
      version: APP_VERSION,
      locale: config.APP_LOCALE,
      currency: config.APP_CURRENCY,
      timezone: config.TZ,
      dateFormat: config.APP_DATE_FORMAT,
    }),
  );

  await app.register(setupRoutes, { db, setupToken: deps.setupToken });
  const helpers = createAuthHelpers(config);
  await app.register(authRoutes, { db, config, helpers });
  await app.register(totpRoutes, { db, config, helpers });
  await app.register(ssoRoutes, { db, config, helpers });
  await app.register(userRoutes, { db });
  await app.register(householdRoutes, { db, config });
  await app.register(auditRoutes, { db, monitor, config });
  await app.register(accountRoutes, { db });
  await app.register(categoryRoutes, { db });
  await app.register(entryRoutes, { db });
  await app.register(mortgageRoutes, { db });
  await app.register(attachmentRoutes, { db, config });
  await app.register(billRoutes, { db, config });
  await app.register(loanRoutes, { db, config });
  await app.register(statementRoutes, { db, config });
  await app.register(contributionRoutes, { db });
  await app.register(noteRoutes, { db });
  await app.register(projectRoutes, { db });
  await app.register(taskRoutes, { db });
  await app.register(voteRoutes, { db, config });
  await app.register(listingRoutes, { db });
  await app.register(dashboardRoutes, { db, config, monitor });
  await app.register(notificationRoutes, { db });
  await app.register(channelRoutes, { db, config });

  const webDist = findWebDist(config);
  if (webDist) {
    await app.register(fastifyStatic, { root: webDist, wildcard: false, index: false });
    app.log.info({ webDist }, 'serving web app');
  } else {
    app.log.warn('web app build not found; run `npm run build -w @hha/web` (API still works)');
  }

  // SPA fallback: unknown GETs outside /api get index.html; everything else is a JSON 404.
  app.setNotFoundHandler((req, reply) => {
    const path = req.url.split('?')[0] ?? '';
    if (webDist && req.method === 'GET' && !path.startsWith('/api/') && path !== '/healthz') {
      // The shell must be revalidated every time; sendFile would otherwise set its own header.
      return reply
        .header('Cache-Control', 'no-cache')
        .sendFile('index.html', { cacheControl: false });
    }
    return reply.code(404).send({ error: 'not_found', message: `${req.method} ${path} not found` });
  });

  return app;
}
