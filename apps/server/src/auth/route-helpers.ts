/** What the sign-in and two-factor routes share: one rate limit and one way to set cookies. */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import { sessionCookie } from '../http/cookies.js';
import { createRateLimiter } from '../http/rate-limit.js';
import { MAX_PASSWORD_LENGTH } from './password.js';

export const userSchema = z.object({
  id: z.string(),
  username: z.string(),
  displayName: z.string(),
  role: z.enum(['admin', 'member']),
  totpEnabled: z.boolean(),
});

export const passwordField = z.string().min(1).max(MAX_PASSWORD_LENGTH);

export type AuthHelpers = ReturnType<typeof createAuthHelpers>;

export function createAuthHelpers(config: AppConfig) {
  const attempts = createRateLimiter({ max: 10, windowMs: 60_000 });
  /** Whether cookies for this request should be marked Secure. */
  const isSecure = (req: FastifyRequest): boolean =>
    config.COOKIE_SECURE === 'auto'
      ? req.protocol === 'https' || !!req.headers.origin?.startsWith('https:')
      : config.COOKIE_SECURE === 'true';
  return {
    isSecure,
    /** Seconds this address must wait, or 0 (counting this as an attempt). */
    waitFor: (req: FastifyRequest): number => attempts.take(req.ip) || 0,
    /** Replies 429 and returns true when this address has tried too often. */
    tooMany(req: FastifyRequest, reply: FastifyReply): boolean {
      const wait = attempts.take(req.ip);
      if (!wait) return false;
      void reply
        .code(429)
        .header('retry-after', wait)
        .send({ error: 'rate_limited', message: `Too many attempts. Wait ${wait} seconds.` });
      return true;
    },
    /** An empty token removes the cookie. */
    setCookie(req: FastifyRequest, reply: FastifyReply, token: string): void {
      const secure = isSecure(req);
      const maxAgeSeconds = token ? config.SESSION_MAX_DAYS * 86_400 : 0;
      void reply.header('set-cookie', sessionCookie(token, { maxAgeSeconds, secure }));
    },
  };
}
