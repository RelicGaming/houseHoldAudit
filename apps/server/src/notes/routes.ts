/**
 * Notes on entries, bills, projects and tasks. Conditions and change requests are for projects. Notes are never deleted: retracting one hides
 * it, and every wording it had stays in the audit log.
 */
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { JsonValue } from '@hha/shared';
import type { Db, Tx } from '../db/client.js';
import { recordedTransaction } from '../db/ledger-tx.js';
import { notify } from '../notifications/notify.js';
import { bills, financialEntries, notes, projects, projectTasks } from '../db/schema.js';
import { checkNotArchived, lockProject } from '../projects/lock.js';
import { errorBody, Refused, refusals, refuse } from '../http/errors.js';
import { idParams } from '../http/fields.js';

type NoteRow = typeof notes.$inferSelect;

const target = z
  .string()
  .regex(
    /^(entry|bill|project|task):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    'Say entry:<id>, bill:<id>, project:<id> or task:<id>.',
  );
const KINDS = ['comment', 'question', 'condition', 'change_request'] as const;
type Target = 'entry' | 'bill' | 'project' | 'task';
const PROJECT_TARGETS = new Set<Target>(['project', 'task']);
const body = z.string().trim().min(1).max(5000);
const note = z.object({
  id: z.string(),
  parentNoteId: z.string().nullable(),
  authorUserId: z.string(),
  kind: z.enum(KINDS),
  /** Set when the note is on a task rather than the project or other record itself. */
  taskId: z.string().nullable(),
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
  taskId: row.projectTaskId,
  body: row.retractedAt ? '' : row.bodyMd,
  resolution: row.resolution as z.infer<typeof note>['resolution'],
  resolvedBy: row.resolvedBy,
  edited: row.editedAt !== null,
  retracted: row.retractedAt !== null,
  createdAt: row.createdAt.toISOString(),
});

const COLUMNS = {
  entry: notes.financialEntryId,
  bill: notes.billId,
  project: notes.projectId,
  task: notes.projectTaskId,
} as const;

const idOn = (row: NoteRow, type: Target) =>
  ({
    entry: row.financialEntryId,
    bill: row.billId,
    project: row.projectId,
    task: row.projectTaskId,
  })[type];

/** Whose history the note belongs in. A task's notes are part of its project's. */
async function scopeOf(tx: Tx, row: NoteRow): Promise<{ type: string; id: string }> {
  if (row.financialEntryId) return { type: 'entry', id: row.financialEntryId };
  if (row.billId) return { type: 'bill', id: row.billId };
  if (row.projectId) return { type: 'project', id: row.projectId };
  const [task] = await tx
    .select({ projectId: projectTasks.projectId })
    .from(projectTasks)
    .where(eq(projectTasks.id, row.projectTaskId!));
  return { type: 'project', id: task!.projectId };
}

/** The screen that shows a note on this record. */
const linkTo = (scope: { type: string; id: string }): string =>
  scope.type === 'project' ? `/projects/${scope.id}` : scope.type === 'bill' ? '/bills' : '/money';

/** New notes stop when a project is archived. Takes the project lock. */
async function checkOpenToNotes(tx: Tx, type: Target, id: string) {
  if (!PROJECT_TARGETS.has(type)) return;
  const [task] =
    type === 'task' ? await tx.select().from(projectTasks).where(eq(projectTasks.id, id)) : [];
  checkNotArchived(await lockProject(tx, task?.projectId ?? id));
}

/**
 * The records whose notes show together: an entry and every entry it is a correction of, so
 * nothing said about it drops out of sight.
 */
async function targetIds(db: Db | Tx, type: Target, id: string): Promise<string[]> {
  if (type === 'project') {
    const [row] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, id));
    return row ? [row.id] : [];
  }
  if (type === 'task') {
    const [row] = await db
      .select({ id: projectTasks.id })
      .from(projectTasks)
      .where(and(eq(projectTasks.id, id), isNull(projectTasks.removedAt)));
    return row ? [row.id] : [];
  }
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
      const [type, id] = req.query.on.split(':') as [Target, string];
      const ids = await targetIds(db, type, id);
      if (ids.length === 0) return { notes: [] };
      const rows = await db
        .select()
        .from(notes)
        .where(inArray(COLUMNS[type], ids))
        .orderBy(asc(notes.id));
      return { notes: rows.map(toNote) };
    },
  );

  // What is still waiting on someone, so it can be pinned at the top of a project.
  app.get(
    '/api/v1/projects/:id/open-notes',
    { schema: { params: idParams, response: { 200: z.object({ notes: z.array(note) }) } } },
    async (req) => {
      const tasks = await db
        .select({ id: projectTasks.id })
        .from(projectTasks)
        .where(and(eq(projectTasks.projectId, req.params.id), isNull(projectTasks.removedAt)));
      const rows = await db
        .select()
        .from(notes)
        .where(
          and(
            eq(notes.resolution, 'open'),
            isNull(notes.retractedAt),
            or(
              eq(notes.projectId, req.params.id),
              inArray(
                notes.projectTaskId,
                tasks.map((t) => t.id),
              ),
            ),
          ),
        )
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
          kind: z.enum(KINDS),
          body,
          parentNoteId: z.uuid().nullable().default(null),
        }),
        response: { 201: one, ...responses },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const { on, kind, parentNoteId } = req.body;
      const [type, id] = on.split(':') as [Target, string];
      try {
        const row = await recordedTransaction(db, actor, async (tx, record) => {
          if (!PROJECT_TARGETS.has(type) && kind !== 'comment' && kind !== 'question') {
            throw new Refused(400, 'wrong_kind', 'Conditions and changes are for projects.');
          }
          const ids = await targetIds(tx, type, id);
          if (ids.length === 0) throw new Refused(404, 'not_found', `No such ${type}.`);
          await checkOpenToNotes(tx, type, id);
          let livesOn = id;
          if (parentNoteId) {
            const [parent] = await tx.select().from(notes).where(eq(notes.id, parentNoteId));
            const where = parent && idOn(parent, type);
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
              projectId: type === 'project' ? livesOn : null,
              projectTaskId: type === 'task' ? livesOn : null,
              authorUserId: actor.id,
              kind,
              bodyMd: req.body.body,
              resolution: kind === 'comment' ? null : 'open',
            })
            .returning();
          record({
            entity: { type: 'note', id: created!.id },
            scope: await scopeOf(tx, created!),
            action: 'note.created',
            summary: `${actor.displayName} added a ${kind.replace('_', ' ')} to ${type === 'entry' ? 'an' : 'a'} ${type}`,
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
          const asks = {
            question: ['note_question', 'asked a question'],
            change_request: ['note_change_request', 'asked for a change'],
          } as const;
          if (kind === 'question' || kind === 'change_request') {
            const [event, did] = asks[kind];
            await notify(
              tx,
              {
                event,
                title: `${actor.displayName} ${did}`,
                body: created!.bodyMd.slice(0, 200),
                link: linkTo(await scopeOf(tx, created!)),
                key: `note:${created!.id}`,
              },
              { except: actor.id },
            );
          }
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
        scope: await scopeOf(tx, row),
        action: `note.${verb}`,
        summary: `${actor.displayName} ${verb} a ${row.kind.replace('_', ' ')}`,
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
