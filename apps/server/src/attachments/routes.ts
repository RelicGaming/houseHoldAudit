/**
 * Uploading, downloading and linking receipts. An upload is the raw file as the request body;
 * what it is comes from its first bytes, never from what the browser says.
 */
import { createReadStream } from 'node:fs';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { Db } from '../db/client.js';
import { recordedTransaction } from '../db/ledger-tx.js';
import { attachmentLinks, attachments, financialEntries } from '../db/schema.js';
import { errorBody, Refused, refusals, refuse } from '../http/errors.js';
import { idParams } from '../http/fields.js';
import { cleanName, sha256Of, sniffMimeType, storageKey, storeFile } from './files.js';
import { linkFile } from './service.js';

const attachment = z.object({
  id: z.string(),
  name: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number(),
  sha256: z.string(),
});

const toView = (row: typeof attachments.$inferSelect): z.infer<typeof attachment> => ({
  id: row.id,
  name: row.originalName,
  mimeType: row.mimeType,
  sizeBytes: row.sizeBytes,
  sha256: row.sha256,
});

export const attachmentRoutes: FastifyPluginAsyncZod<{ db: Db; config: AppConfig }> = async (
  app,
  { db, config },
) => {
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) =>
    done(null, body),
  );
  const byId = async (id: string) => {
    const [row] = await db.select().from(attachments).where(eq(attachments.id, id));
    return row;
  };
  const missing = { error: 'not_found', message: 'No such file.' };

  app.post(
    '/api/v1/attachments',
    {
      bodyLimit: config.UPLOAD_MAX_MB * 1024 * 1024,
      schema: {
        querystring: z.object({ name: z.string().max(1000).default('file') }),
        response: {
          200: z.object({ attachment }),
          201: z.object({ attachment }),
          400: errorBody,
          415: errorBody,
        },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const content = req.body;
      if (!Buffer.isBuffer(content) || content.length === 0) {
        return reply.code(400).send({ error: 'empty_file', message: 'That file is empty.' });
      }
      const mimeType = sniffMimeType(content);
      if (!mimeType) {
        return reply.code(415).send({
          error: 'unsupported_type',
          message: 'Attach a PDF, or a JPEG, PNG, WebP or HEIC picture.',
        });
      }
      const sha256 = sha256Of(content);
      const key = storageKey(sha256);
      // On disk before the database mentions it; an unused file does no harm.
      await storeFile(config.UPLOAD_DIR, key, content);
      const { row, added } = await recordedTransaction(db, actor, async (tx, record) => {
        const [created] = await tx
          .insert(attachments)
          .values({
            sha256,
            originalName: cleanName(req.query.name),
            mimeType,
            sizeBytes: content.length,
            storageKey: key,
            uploadedBy: actor.id,
          })
          .onConflictDoNothing({ target: attachments.sha256 })
          .returning();
        if (!created) {
          const [existing] = await tx
            .select()
            .from(attachments)
            .where(eq(attachments.sha256, sha256));
          return { row: existing!, added: false };
        }
        record({
          entity: { type: 'attachment', id: created.id },
          action: 'attachment.uploaded',
          summary: `${actor.displayName} uploaded "${created.originalName}"`,
          diff: {
            before: null,
            after: {
              sha256,
              original_name: created.originalName,
              mime_type: mimeType,
              size_bytes: content.length,
            },
          },
        });
        return { row: created, added: true };
      });
      return reply.code(added ? 201 : 200).send({ attachment: toView(row) });
    },
  );

  app.get('/api/v1/attachments/:id', { schema: { params: idParams } }, async (req, reply) => {
    const row = await byId(req.params.id);
    if (!row) return reply.code(404).send(missing);
    const path = join(config.UPLOAD_DIR, row.storageKey);
    try {
      await access(path);
    } catch (err) {
      req.log.error({ err, attachment: row.id }, 'stored file is missing');
      return reply.code(404).send({ error: 'file_missing', message: 'The file is not on disk.' });
    }
    // Always a download, and nothing in it may run if a browser opens it anyway.
    void reply
      .header('content-type', row.mimeType)
      .header(
        'content-disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(row.originalName)}`,
      )
      .header('content-security-policy', "default-src 'none'; sandbox")
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, no-store');
    return reply.send(createReadStream(path));
  });

  app.post(
    '/api/v1/attachments/:id/links',
    {
      schema: {
        params: idParams,
        body: z.object({ entryId: z.uuid() }),
        response: { 201: z.object({ linkId: z.string() }), ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const { entryId } = req.body;
      try {
        const linkId = await recordedTransaction(db, actor, async (tx, record) => {
          // One at a time per entry, so the same file cannot be linked twice at once.
          const [entry] = await tx
            .select({ id: financialEntries.id })
            .from(financialEntries)
            .where(eq(financialEntries.id, entryId))
            .for('update');
          if (!entry) throw new Refused(404, 'not_found', 'No such entry.');
          const [file] = await tx
            .select()
            .from(attachments)
            .where(eq(attachments.id, req.params.id));
          if (!file) throw new Refused(404, 'not_found', 'No such file.');
          const [linked] = await tx
            .select({ id: attachmentLinks.id })
            .from(attachmentLinks)
            .where(
              and(
                eq(attachmentLinks.attachmentId, file.id),
                eq(attachmentLinks.financialEntryId, entryId),
                isNull(attachmentLinks.unlinkedAt),
              ),
            );
          if (linked) throw new Refused(409, 'already_linked', 'That file is already attached.');
          return linkFile(tx, record, actor, file, entryId);
        });
        return reply.code(201).send({ linkId });
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.delete(
    '/api/v1/attachments/:id/links/:linkId',
    {
      schema: {
        params: z.object({ id: z.uuid(), linkId: z.uuid() }),
        response: { 200: z.object({ ok: z.boolean() }), ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const { id, linkId } = req.params;
      try {
        await recordedTransaction(db, actor, async (tx, record) => {
          const [link] = await tx
            .update(attachmentLinks)
            .set({ unlinkedAt: new Date(), unlinkedBy: actor.id })
            .where(
              and(
                eq(attachmentLinks.id, linkId),
                eq(attachmentLinks.attachmentId, id),
                isNull(attachmentLinks.unlinkedAt),
              ),
            )
            .returning();
          if (!link) throw new Refused(404, 'not_found', 'That file is not attached there.');
          const [file] = await tx.select().from(attachments).where(eq(attachments.id, id));
          record({
            entity: { type: 'attachment', id },
            scope: { type: 'entry', id: link.financialEntryId },
            action: 'attachment.unlinked',
            summary: `${actor.displayName} removed "${file!.originalName}" from an entry`,
            diff: {
              before: { sha256: file!.sha256, entry_id: link.financialEntryId, link_id: linkId },
              after: null,
            },
          });
        });
        return { ok: true };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );
};
