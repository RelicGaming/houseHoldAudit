/**
 * Comments and questions on entries and bills. Notes are never deleted: retracting one hides
 * it, and every wording it had stays in the audit log.
 */
import { asc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { JsonValue } from '@hha/shared';
import type { Db, Tx } from '../db/client.js';
import { recordedTransaction } from '../db/ledger-tx.js';
import { bills, financialEntries, notes } from '../db/schema.js';
import { errorBody, Refused, refusals, refuse } from '../http/errors.js';
import { idParams } from '../http/fields.js';

type NoteRow = typeof notes.$inferSelect;

const target = z
  .string()
  .regex(
    /^(entry|bill):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    'Say entry:<id> or bill:<id>.',
  );
const body = z.string().trim().min(1).max(5000);
const note = z.object({
  id: z.string(),
  parentNoteId: z.string().nullable(),
  authorUserId: z.string(),
  kind: z.enum(['comment', 'question', 'condition', 'change_request']),
  body: z.string(),
  resolution: z.enum(['open', 'resolved', 'wont_do']).nullable(),
  resolvedBy: z.string().nullable(),
  edited: z.boolean(),
  retracted: z.boolean(),
  createdAt: z.string(),
});

const toNote = (row: NoteRow): z.infer<typeof note> => ({
  id: row.id,
  parentNoteId: row.parentNoteId,
  authorUserId: row.authorUserId,
  kind: row.kind as z.infer<typeof note>['kind'],
  body: row.retractedAt ? '' : row.bodyMd,
  resolution: row.resolution as z.infer<typeof note>['resolution'],
  resolvedBy: row.resolvedBy,
  edited: row.editedAt !== null,
  retracted: row.retractedAt !== null,
  createdAt: row.createdAt.toISOString(),
});

const scopeOf = (row: NoteRow) =>
  row.financialEntryId
    ? { type: 'entry', id: row.financialEntryId }
    : { type: 'bill', id: row.billId! };

/**
 * The records whose notes show together: an entry and every entry it is a correction of, so
 * nothing said about it drops out of sight.
 */
async function targetIds(db: Db | Tx, type: string, id: string): Promise<string[]> {
  if (type === 'bill') {
    const [bill] = await db.select({ id: bills.id }).from(bills).where(eq(bills.id, id));
    return bill ? [bill.id] : [];
  }
  const rows = (await db.execute(sql`
    WITH RECURSIVE chain AS (
      SELECT id, replaces_entry_id FROM ${financialEntries} WHERE id = ${id}::uuid
      UNION ALL
      SELECT f.id, f.replaces_entry_id
        FROM ${financialEntries} f JOIN chain c ON f.id = c.replaces_entry_id
    )
    SELECT id FROM chain`)) as unknown as { id: string }[];
  return rows.map((r) => r.id);
}

const columnFor = (type: string) => (type === 'bill' ? notes.billId : notes.financialEntryId);

async function lockNote(tx: Tx, id: string): Promise<NoteRow> {
  const [row] = await tx.select().from(notes).where(eq(notes.id, id)).for('update');
  if (!row) throw new Refused(404, 'not_found', 'No such note.');
  return row;
}

export const noteRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const one = z.object({ note });
  const responses = { ...refusals, 403: errorBody };

  app.get(
    '/api/v1/notes',
    {
      schema: {
        querystring: z.object({ on: target }),
        response: { 200: z.object({ notes: z.array(note) }) },
      },
    },
    async (req) => {
      const [type, id] = req.query.on.split(':') as [string, string];
      const ids = await targetIds(db, type, id);
      if (ids.length === 0) return { notes: [] };
      const rows = await db
        .select()
        .from(notes)
        .where(inArray(columnFor(type), ids))
        .orderBy(asc(notes.id));
      return { notes: rows.map(toNote) };
    },
  );

  app.post(
    '/api/v1/notes',
    {
      schema: {
        body: z.object({
          on: target,
          kind: z.enum(['comment', 'question']),
          body,
          parentNoteId: z.uuid().nullable().default(null),
        }),
        response: { 201: one, ...responses },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const { on, kind, parentNoteId } = req.body;
      const [type, id] = on.split(':') as [string, string];
      try {
        const row = await recordedTransaction(db, actor, async (tx, record) => {
          const ids = await targetIds(tx, type, id);
          if (ids.length === 0) throw new Refused(404, 'not_found', `No such ${type}.`);
          let livesOn = id;
          if (parentNoteId) {
            const [parent] = await tx.select().from(notes).where(eq(notes.id, parentNoteId));
            const where = type === 'bill' ? parent?.billId : parent?.financialEntryId;
            if (!parent || parent.parentNoteId || !where || !ids.includes(where)) {
              throw new Refused(400, 'bad_reply', 'Reply to a note on the same record.');
            }
            // A reply lives where the note it answers does.
            livesOn = where;
          }
          const [created] = await tx
            .insert(notes)
            .values({
              parentNoteId,
              financialEntryId: type === 'entry' ? livesOn : null,
              billId: type === 'bill' ? livesOn : null,
              authorUserId: actor.id,
              kind,
              bodyMd: req.body.body,
              resolution: kind === 'comment' ? null : 'open',
            })
            .returning();
          record({
            entity: { type: 'note', id: created!.id },
            scope: scopeOf(created!),
            action: 'note.created',
            summary: `${actor.displayName} ${kind === 'question' ? 'asked a question' : 'commented'} on ${type === 'bill' ? 'a bill' : 'an entry'}`,
            diff: {
              before: null,
              after: {
                kind,
                body: created!.bodyMd,
                parent_note_id: parentNoteId,
                resolution: created!.resolution,
              },
            },
          });
          return created!;
        });
        return reply.code(201).send({ note: toNote(row) });
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  /** One change to one note: check it may happen, write it, and record before and after. */
  const change = (
    verb: 'edited' | 'resolved' | 'reopened' | 'retracted',
    actor: { id: string; username: string; displayName: string; role: string },
    noteId: string,
    decide: (row: NoteRow) => {
      set: Partial<NoteRow>;
      before: Record<string, JsonValue>;
      after: Record<string, JsonValue>;
    } | null,
  ) =>
    recordedTransaction(db, actor, async (tx, record) => {
      const row = await lockNote(tx, noteId);
      if (row.retractedAt) throw new Refused(409, 'retracted', 'That note was taken back.');
      const decided = decide(row);
      if (!decided) return row;
      const [updated] = await tx
        .update(notes)
        .set(decided.set)
        .where(eq(notes.id, noteId))
        .returning();
      record({
        entity: { type: 'note', id: noteId },
        scope: scopeOf(row),
        action: `note.${verb}`,
        summary: `${actor.displayName} ${verb} a ${row.kind}`,
        diff: { before: decided.before, after: decided.after },
      });
      return updated!;
    });

  app.patch(
    '/api/v1/notes/:id',
    {
      schema: {
        params: idParams,
        body: z.strictObject({ body }),
        response: { 200: one, ...responses },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      try {
        const row = await change('edited', actor, req.params.id, (current) => {
          if (current.authorUserId !== actor.id) {
            throw new Refused(403, 'not_yours', 'Only the author can change the words.');
          }
          if (current.bodyMd === req.body.body) return null;
          return {
            set: { bodyMd: req.body.body, editedAt: new Date() },
            before: { body: current.bodyMd },
            after: { body: req.body.body },
          };
        });
        return { note: toNote(row) };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.post(
    '/api/v1/notes/:id/resolve',
    {
      schema: {
        params: idParams,
        body: z.object({ resolution: z.enum(['resolved', 'wont_do']).default('resolved') }),
        response: { 200: one, ...responses },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const { resolution } = req.body;
      try {
        const row = await change('resolved', actor, req.params.id, (current) => {
          if (current.resolution !== 'open') {
            throw new Refused(409, 'not_open', 'There is nothing open on that note.');
          }
          return {
            set: { resolution, resolvedBy: actor.id, resolvedAt: new Date() },
            before: { resolution: current.resolution },
            after: { resolution },
          };
        });
        return { note: toNote(row) };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.post(
    '/api/v1/notes/:id/reopen',
    { schema: { params: idParams, response: { 200: one, ...responses } } },
    async (req, reply) => {
      const actor = req.auth!.user;
      try {
        const row = await change('reopened', actor, req.params.id, (current) => {
          if (current.resolution === null || current.resolution === 'open') {
            throw new Refused(409, 'not_closed', 'That note is not closed.');
          }
          return {
            set: { resolution: 'open', resolvedBy: null, resolvedAt: null },
            before: { resolution: current.resolution },
            after: { resolution: 'open' },
          };
        });
        return { note: toNote(row) };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.post(
    '/api/v1/notes/:id/retract',
    { schema: { params: idParams, response: { 200: one, ...responses } } },
    async (req, reply) => {
      const actor = req.auth!.user;
      try {
        const row = await change('retracted', actor, req.params.id, (current) => {
          if (current.authorUserId !== actor.id && actor.role !== 'admin') {
            throw new Refused(403, 'not_yours', 'Only the author or an admin can take it back.');
          }
          return {
            set: { retractedAt: new Date() },
            before: { retracted: false, body: current.bodyMd },
            after: { retracted: true },
          };
        });
        return { note: toNote(row) };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );
};
