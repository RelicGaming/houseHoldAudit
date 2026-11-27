/**
 * A project's checklist. Every change locks the project first, so tasks cannot be given the
 * same place or added to a project while it is being archived.
 */
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { changedFields, type Recorded } from '../audit/changes.js';
import type { Db, Tx } from '../db/client.js';
import { recordedTransaction } from '../db/ledger-tx.js';
import { projectTasks, users } from '../db/schema.js';
import { Refused, refusals, refuse } from '../http/errors.js';
import { centsField, dateField, idParams } from '../http/fields.js';
import { checkNotArchived, lockProject } from './routes.js';

type TaskRow = typeof projectTasks.$inferSelect;

const editable = {
  title: z.string().trim().min(1).max(200),
  details: z.string().trim().max(5000),
  assigneeUserId: z.uuid().nullable(),
  dueDate: dateField.nullable(),
  estimatedCostCents: centsField.nonnegative().nullable(),
};

const task = z.object({
  id: z.string(),
  ...editable,
  done: z.boolean(),
  doneBy: z.string().nullable(),
});

const toTask = (row: TaskRow): z.infer<typeof task> => ({
  ...row,
  done: row.doneAt !== null,
});

const recorded = (row: TaskRow): Recorded => ({
  title: row.title,
  details: row.details,
  assignee_user_id: row.assigneeUserId,
  due_date: row.dueDate,
  estimated_cost_cents: row.estimatedCostCents,
  done: row.doneAt !== null,
  removed: row.removedAt !== null,
});

/** The tasks still on the list, in order. */
const currentTasks = (db: Db | Tx, projectId: string) =>
  db
    .select()
    .from(projectTasks)
    .where(and(eq(projectTasks.projectId, projectId), isNull(projectTasks.removedAt)))
    .orderBy(asc(projectTasks.position), asc(projectTasks.id));

async function checkAssignee(tx: Tx, userId: string | null | undefined) {
  if (!userId) return;
  const [person] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId));
  if (!person) throw new Refused(400, 'unknown_assignee', 'Choose someone in the household.');
}

export const taskRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const one = z.object({ task });
  const many = z.object({ tasks: z.array(task) });

  app.get(
    '/api/v1/projects/:id/tasks',
    { schema: { params: idParams, response: { 200: many } } },
    async (req) => ({ tasks: (await currentTasks(db, req.params.id)).map(toTask) }),
  );

  app.post(
    '/api/v1/projects/:id/tasks',
    {
      schema: {
        params: idParams,
        body: z.object({
          title: editable.title,
          details: editable.details.default(''),
          assigneeUserId: editable.assigneeUserId.default(null),
          dueDate: editable.dueDate.default(null),
          estimatedCostCents: editable.estimatedCostCents.default(null),
        }),
        response: { 201: one, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      try {
        const row = await recordedTransaction(db, actor, async (tx, record) => {
          const project = await lockProject(tx, req.params.id);
          checkNotArchived(project);
          await checkAssignee(tx, req.body.assigneeUserId);
          // After everything ever on the list, removed ones included.
          const [last] = await tx
            .select({ position: sql<number>`coalesce(max(${projectTasks.position}), 0)::int` })
            .from(projectTasks)
            .where(eq(projectTasks.projectId, project.id));
          const [created] = await tx
            .insert(projectTasks)
            .values({
              ...req.body,
              projectId: project.id,
              position: last!.position + 1,
              createdBy: actor.id,
              updatedBy: actor.id,
            })
            .returning();
          record({
            entity: { type: 'task', id: created!.id },
            scope: { type: 'project', id: project.id },
            action: 'task.created',
            summary: `${actor.displayName} added the task "${created!.title}"`,
            diff: { before: null, after: recorded(created!) },
          });
          return created!;
        });
        return reply.code(201).send({ task: toTask(row) });
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.patch(
    '/api/v1/tasks/:id',
    {
      schema: {
        params: idParams,
        body: z
          .strictObject({ ...editable, done: z.boolean(), removed: z.literal(true) })
          .partial(),
        response: { 200: one, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const { done, removed, ...patch } = req.body;
      const missing = () => new Refused(404, 'not_found', 'No such task.');
      try {
        const row = await recordedTransaction(db, actor, async (tx, record) => {
          const [found] = await tx
            .select({ projectId: projectTasks.projectId })
            .from(projectTasks)
            .where(eq(projectTasks.id, req.params.id));
          if (!found) throw missing();
          checkNotArchived(await lockProject(tx, found.projectId));
          const [current] = await tx
            .select()
            .from(projectTasks)
            .where(eq(projectTasks.id, req.params.id));
          if (current!.removedAt) throw missing();
          const next: TaskRow = { ...current!, ...patch };
          if (done !== undefined && done !== (current!.doneAt !== null)) {
            next.doneAt = done ? new Date() : null;
            next.doneBy = done ? actor.id : null;
          }
          if (removed) next.removedAt = new Date();
          const changes = changedFields(recorded(current!), recorded(next));
          if (!changes) return current!;
          if (changes.keys.includes('assignee_user_id')) {
            await checkAssignee(tx, next.assigneeUserId);
          }
          await tx
            .update(projectTasks)
            .set({ ...next, updatedAt: new Date(), updatedBy: actor.id })
            .where(eq(projectTasks.id, next.id));
          const verb = removed
            ? 'removed'
            : changes.keys.includes('done')
              ? next.doneAt
                ? 'completed'
                : 'reopened'
              : 'updated';
          record({
            entity: { type: 'task', id: next.id },
            scope: { type: 'project', id: next.projectId },
            action: `task.${verb}`,
            summary: `${actor.displayName} ${verb} the task "${next.title}"`,
            diff: changes.diff,
          });
          return next;
        });
        return { task: toTask(row) };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.post(
    '/api/v1/projects/:id/tasks/reorder',
    {
      schema: {
        params: idParams,
        body: z.object({ taskIds: z.array(z.uuid()).max(500) }),
        response: { 200: many, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const { taskIds } = req.body;
      try {
        await recordedTransaction(db, actor, async (tx, record) => {
          const project = await lockProject(tx, req.params.id);
          checkNotArchived(project);
          const before = (await currentTasks(tx, project.id)).map((row) => row.id);
          const wanted = new Set(taskIds);
          if (
            wanted.size !== taskIds.length ||
            taskIds.length !== before.length ||
            !before.every((id) => wanted.has(id))
          ) {
            throw new Refused(400, 'wrong_tasks', 'The list has changed. Reload and try again.');
          }
          if (before.every((id, i) => id === taskIds[i])) return;
          for (const [i, id] of taskIds.entries()) {
            await tx
              .update(projectTasks)
              .set({ position: i + 1, updatedAt: new Date(), updatedBy: actor.id })
              .where(eq(projectTasks.id, id));
          }
          record({
            entity: { type: 'task_order', id: project.id },
            scope: { type: 'project', id: project.id },
            action: 'task.reordered',
            summary: `${actor.displayName} reordered the tasks of "${project.title}"`,
            diff: { before: { task_ids: before }, after: { task_ids: taskIds } },
          });
        });
        return { tasks: (await currentTasks(db, req.params.id)).map(toTask) };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );
};
