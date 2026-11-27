/** The audit log in the app (Audit Log Spec §8–§9). Every member may read and download it. */
import { sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  auditCsv,
  EXPORT_FORMAT,
  isIsoDate,
  todayIn,
  type AuditExport,
  type AuditFilter,
  type ExportedAuditEvent,
} from '@hha/shared';
import type { AppConfig } from '../config.js';
import type { Db } from '../db/client.js';
import { household } from '../db/schema.js';
import { appendAudit, AUDIT_LOCK_KEY } from './append.js';
import { chainFailed, notify } from '../notifications/notify.js';
import type { ChainMonitor } from './chain-monitor.js';
import { checkStoredChain, readEvents, readHead } from './read.js';
import { readVerifierPage } from './verifier-page.js';

const date = z.string().refine(isIsoDate, 'not a calendar date');
const filterShape = {
  from: date.optional(),
  to: date.optional(),
  actor: z.string().max(64).optional(),
  entity: z
    .string()
    .max(200)
    .regex(/^[a-z_]+(:.+)?$/)
    .optional(),
  action: z
    .string()
    .regex(/^[a-z_]+\.[a-z_]+$/)
    .optional(),
};
const page = {
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
};

const listed = (e: ExportedAuditEvent) => ({
  seq: e.seq,
  occurredAt: e.occurred_at,
  actor: e.actor,
  entity: e.entity,
  scope: e.scope,
  action: e.action,
  summary: e.summary,
  diff: e.diff,
  meta: e.meta,
  entryHash: e.entry_hash,
});

/** One more than asked for is read, to know whether there is an older page. */
function toPage(rows: ExportedAuditEvent[], limit: number) {
  const events = rows.slice(0, limit);
  return {
    events: events.map(listed),
    nextCursor: rows.length > limit ? events.at(-1)!.seq : null,
  };
}

// GET routes that write must not also answer HEAD, which would record without sending.
const writes = { exposeHeadRoute: false };

export const auditRoutes: FastifyPluginAsyncZod<{
  db: Db;
  monitor: ChainMonitor;
  config: AppConfig;
}> = async (app, { db, monitor, config }) => {
  const home = async () => {
    const [row] = await db.select({ id: household.id, name: household.name }).from(household);
    // The server's TZ is the one timezone: dates and job times everywhere follow it.
    return { ...row!, timezone: config.TZ };
  };
  const actorOf = (req: FastifyRequest) => ({
    id: req.auth!.user.id,
    username: req.auth!.user.username,
  });

  app.get(
    '/api/v1/audit',
    { schema: { querystring: z.object({ ...filterShape, ...page }) } },
    async (req) => {
      const { before, limit, ...filter } = req.query;
      const { timezone } = await home();
      const rows = await readEvents(db, {
        filter,
        before,
        limit: limit + 1,
        newestFirst: true,
        timeZone: timezone,
      });
      return toPage(rows, limit);
    },
  );

  app.get(
    '/api/v1/history/:entityType/:id',
    {
      schema: {
        params: z.object({
          entityType: z.string().regex(/^[a-z_]+$/),
          id: z.string().max(200),
        }),
        querystring: z.object(page),
      },
    },
    async (req) => {
      const { before, limit } = req.query;
      const rows = await readEvents(db, {
        historyOf: { type: req.params.entityType, id: req.params.id },
        before,
        limit: limit + 1,
        newestFirst: true,
      });
      return toPage(rows, limit);
    },
  );

  app.get('/api/v1/audit/status', async () => monitor.status());

  app.get('/api/v1/audit/verifier.html', async (_req, reply) => {
    void reply
      .header('content-disposition', 'attachment; filename="audit-verifier.html"')
      .type('text/html; charset=utf-8');
    return readVerifierPage();
  });

  app.get('/api/v1/audit/verify', writes, async (req) => {
    const { ok, checked, head, problems } = await checkStoredChain(db);
    monitor.note({ ok, problems });
    const checkedAt = new Date().toISOString();
    const name = req.auth!.user.displayName;
    await db.transaction(async (tx) => {
      if (problems[0]) await notify(tx, chainFailed(problems[0].seq));
      await appendAudit(tx, {
        actor: actorOf(req),
        entity: { type: 'audit', id: 'chain' },
        action: 'audit.verified',
        summary: ok
          ? `${name} verified the audit log: ${checked} entries, all good`
          : `${name} verified the audit log and found problems`,
        diff: {
          before: null,
          after: {
            ok,
            checked,
            head_seq: head?.seq ?? 0,
            head_hash: head?.entry_hash ?? null,
          },
        },
      });
    });
    return { ok, checked, head, problems: problems.slice(0, 100), checkedAt };
  });

  /** Records the download first, so the download contains the record of itself. */
  const recordExport = (req: FastifyRequest, format: 'json' | 'csv', filter: AuditFilter | null) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${AUDIT_LOCK_KEY})`);
      const head = await readHead(tx);
      return appendAudit(tx, {
        actor: actorOf(req),
        entity: { type: 'audit', id: 'chain' },
        action: 'audit.exported',
        summary: `${req.auth!.user.displayName} downloaded the audit log (${format.toUpperCase()}${
          filter ? ', filtered' : ''
        })`,
        diff: {
          before: null,
          after: {
            format,
            from_seq: 1,
            to_seq: head.seq + 1,
            filter: filter && { ...filter },
            head_seq: head.seq,
            head_hash: head.entry_hash,
          },
        },
      });
    });

  async function buildExport(
    req: FastifyRequest,
    format: 'json' | 'csv',
    query: AuditFilter,
  ): Promise<{ file: AuditExport; timezone: string }> {
    const filter = Object.keys(query).length > 0 ? query : null;
    const own = await recordExport(req, format, filter);
    const { id, name, timezone } = await home();
    const check = await checkStoredChain(db);
    const upToOwn = (events: ExportedAuditEvent[]) => events.filter((e) => e.seq <= own.seq);

    let events = upToOwn(check.events);
    if (filter) {
      const matches = upToOwn(await readEvents(db, { filter, timeZone: timezone }));
      const wanted = new Set([...matches.map((e) => e.seq), own.seq]);
      events = events.filter((e) => wanted.has(e.seq));
    }
    return {
      timezone,
      file: {
        format: EXPORT_FORMAT,
        format_version: 1,
        hash_algorithm: 'SHA-256',
        canonicalization: 'RFC8785-JCS',
        household: { id, name },
        exported_at: own.occurredAt,
        exported_by: req.auth!.user.username,
        range: { from_seq: events[0]!.seq, to_seq: events.at(-1)!.seq },
        complete_chain: !filter,
        filter,
        head: { seq: own.seq, entry_hash: own.entryHash },
        server_check: { ok: check.ok, checked_at: new Date().toISOString() },
        events,
      },
    };
  }

  const attachment = (extension: string, timezone: string) =>
    `attachment; filename="audit-${todayIn(timezone)}.${extension}"`;
  const exportSchema = { schema: { querystring: z.object(filterShape) } };

  app.get('/api/v1/audit/export.json', { ...writes, ...exportSchema }, async (req, reply) => {
    const { file, timezone } = await buildExport(req, 'json', req.query);
    void reply.header('content-disposition', attachment('json', timezone));
    return file;
  });

  app.get('/api/v1/audit/export.csv', { ...writes, ...exportSchema }, async (req, reply) => {
    const { file, timezone } = await buildExport(req, 'csv', req.query);
    void reply
      .header('content-disposition', attachment('csv', timezone))
      .type('text/csv; charset=utf-8');
    return auditCsv(file.events, timezone);
  });
};
