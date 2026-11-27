/**
 * Checks every API request before it reaches its route (Architecture: how a request flows).
 * A route needs a signed-in user unless it says `access: 'public'`, so forgetting is safe.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { findSession, type AuthContext, type Client, type Stage } from '../auth/sessions.js';
import type { AppConfig } from '../config.js';
import type { Db } from '../db/client.js';
import { readCookie, SESSION_COOKIE } from './cookies.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: 'public' | 'member' | 'admin';
    /** Half-finished sign-ins that may use this route too. */
    allow?: Exclude<Stage, 'full'>[];
  }
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** CSRF: a change must come from our own pages (the configured address or the one used). */
function isOwnOrigin(req: FastifyRequest, baseUrl: string): boolean {
  const { origin } = req.headers;
  if (!origin || !URL.canParse(origin)) return false;
  const url = new URL(origin);
  return url.origin === new URL(baseUrl).origin || url.host === req.host;
}

export const clientOf = (req: FastifyRequest): Client => ({
  ip: req.ip,
  userAgent: (req.headers['user-agent'] ?? '').slice(0, 300),
});

export function registerGuards(
  app: FastifyInstance,
  { config, db }: { config: AppConfig; db: Db },
) {
  app.decorateRequest('auth', null);
  app.removeContentTypeParser('text/plain'); // JSON bodies only

  app.addHook('onRequest', async (req, reply) => {
    // The matched route, not the raw URL, which may be percent-encoded.
    if (!req.routeOptions.url?.startsWith('/api/')) return;

    if (!SAFE_METHODS.has(req.method) && !isOwnOrigin(req, config.APP_BASE_URL)) {
      return reply
        .code(403)
        .send({ error: 'bad_origin', message: 'This request did not come from the app.' });
    }
    if (req.routeOptions.config.access === 'public') return;

    const token = readCookie(req.headers.cookie, SESSION_COOKIE);
    req.auth = token ? await findSession(db, token, config.SESSION_IDLE_DAYS) : null;
    if (!req.auth) {
      return reply.code(401).send({ error: 'not_signed_in', message: 'Sign in to continue.' });
    }

    const { stage } = req.auth;
    if (req.routeOptions.config.access === 'admin' && req.auth.user.role !== 'admin') {
      return reply.code(403).send({ error: 'admin_only', message: 'Only an admin can do that.' });
    }
    if (stage === 'full' || req.routeOptions.config.allow?.includes(stage)) return;
    if (stage === 'needs-code') {
      return reply
        .code(401)
        .send({ error: 'code_required', message: 'Enter your one-time code to continue.' });
    }
    return reply.code(403).send({
      error: 'totp_enrolment_required',
      message: 'Set up two-factor sign-in to continue.',
    });
  });
}
