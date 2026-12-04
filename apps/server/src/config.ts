import { z } from 'zod';
import {
  DEFAULT_CURRENCY,
  DEFAULT_DATE_FORMAT,
  DEFAULT_LOCALE,
  DEFAULT_TIMEZONE,
} from '@hha/shared';

const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');

/** Database connection settings, shared by the app, migrate and seed. */
export const dbConfigSchema = z.object({
  DB_HOST: z.string().default('localhost'),
  DB_PORT: z.coerce.number().int().positive().default(5432),
  DB_NAME: z.string().default('household'),
  DB_USER: z.string().default('hha_app'),
  DB_PASSWORD: z.string().min(1, 'DB_PASSWORD is required'),
  DB_POOL_MAX: z.coerce.number().int().positive().default(10),
});

/** A setting left empty (as a compose file does) counts as not set. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

const timeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a time as HH:MM');

const appConfigSchema = dbConfigSchema.extend({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().positive().default(8080),
  APP_BASE_URL: z.url().default('http://localhost:8080'),
  APP_NAME: z.string().default('Rooftree'),
  TZ: z.string().default(DEFAULT_TIMEZONE),
  APP_LOCALE: z.string().default(DEFAULT_LOCALE),
  APP_CURRENCY: z.literal('AUD').default(DEFAULT_CURRENCY),
  APP_DATE_FORMAT: z.literal('DD/MM/YYYY').default(DEFAULT_DATE_FORMAT),
  APP_ENCRYPTION_KEY: z.string().optional(),
  SESSION_IDLE_DAYS: z.coerce.number().int().positive().default(14),
  SESSION_MAX_DAYS: z.coerce.number().int().positive().default(60),
  COOKIE_SECURE: z.enum(['auto', 'true', 'false']).default('auto'),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  UPLOAD_DIR: z.string().default('/data/uploads'),
  UPLOAD_MAX_MB: z.coerce.number().int().positive().default(20),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  API_DOCS: bool.default(false),
  WEB_DIST_DIR: z.string().optional(),
  /** When bill dates are added and closed votes settled, in TZ. */
  DAILY_JOBS_TIME: timeOfDay.default('00:10'),
  /** When the whole audit chain is verified, in TZ. */
  CHAIN_CHECK_TIME: timeOfDay.default('03:30'),
  /** Sign-in with an OpenID Connect provider (Authentik, Authelia, Google ...): all or none. */
  OIDC_ISSUER_URL: optional(z.url()),
  OIDC_CLIENT_ID: optional(z.string().min(1)),
  OIDC_CLIENT_SECRET: optional(z.string().min(1)),
  OIDC_NAME: z.string().min(1).default('Single sign-on'),
  OIDC_SCOPES: z.string().min(1).default('openid email profile'),
});

export type AppConfig = z.infer<typeof appConfigSchema>;
export type DbConfig = z.infer<typeof dbConfigSchema>;

function formatIssues(error: z.ZodError): string {
  return error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n');
}

export function loadDbConfig(env: NodeJS.ProcessEnv = process.env): DbConfig {
  const parsed = dbConfigSchema.safeParse(env);
  if (!parsed.success) throw new Error(`Invalid database settings:\n${formatIssues(parsed.error)}`);
  return parsed.data;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = appConfigSchema.safeParse(env);
  if (!parsed.success) throw new Error(`Invalid configuration:\n${formatIssues(parsed.error)}`);
  const config = parsed.data;

  const oidc = ['OIDC_ISSUER_URL', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET'] as const;
  const given = oidc.filter((name) => config[name] !== undefined);
  if (given.length > 0 && given.length < oidc.length) {
    const missing = oidc.filter((name) => config[name] === undefined);
    throw new Error(`Invalid configuration:\n  - single sign-on also needs ${missing.join(', ')}`);
  }
  if (given.length > 0 && !config.APP_ENCRYPTION_KEY) {
    throw new Error(
      'Invalid configuration:\n  - single sign-on needs APP_ENCRYPTION_KEY (openssl rand -base64 32)',
    );
  }

  if (config.NODE_ENV === 'production') {
    const key = config.APP_ENCRYPTION_KEY ? Buffer.from(config.APP_ENCRYPTION_KEY, 'base64') : null;
    if (!key || key.length !== 32) {
      throw new Error(
        'APP_ENCRYPTION_KEY must be 32 bytes, base64 encoded (openssl rand -base64 32)',
      );
    }
  }
  return config;
}
