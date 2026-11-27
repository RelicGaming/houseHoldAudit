/** Household projects. Any member may add and change them; voting decides them. */
import { desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { isMaterialChange, manualMoves, PROJECT_STATUSES, type ProjectStatus } from '@hha/shared';
import { changedFields } from '../audit/changes.js';
import type { Db, Tx } from '../db/client.js';
import { recordedTransaction, type Recorder } from '../db/ledger-tx.js';
import { categories, household, projects, users } from '../db/schema.js';
import { Refused, refusals, refuse } from '../http/errors.js';
import { centsField, dateField, idParams } from '../http/fields.js';
import { checkNotArchived, lockProject } from './lock.js';
import { hasClosed, startRound } from './voting.js';
import {
  actualCosts,
  priority,
  projectSchema,
  recordedProject,
  toProject,
  viewProject,
  type ProjectRow,
} from './view.js';

const editable = {
  title: z.string().trim().min(1).max(200),
  categoryId: z.uuid().nullable(),
  description: z.string().trim().max(20_000),
  estimatedCostCents: centsField.nonnegative().nullable(),
  targetStart: dateField.nullable(),
  targetEnd: dateField.nullable(),
  priority,
  ownerUserId: z.uuid(),
};

/** A big enough change of estimate puts an open or approved project to the vote again. */
async function revoteIfMaterial(
  tx: Tx,
  record: Recorder,
  project: ProjectRow,
  userId: string,
): Promise<ProjectRow> {
  if (project.status !== 'open' && project.status !== 'approved') return project;
  const [home] = await tx.select().from(household);
  if (
    !home!.revoteEnabled ||
    !isMaterialChange(project.votedEstimateCents, project.estimatedCostCents, home!.revoteChangeBps)
  ) {
    return project;
  }
  const closesAt = hasClosed(project) ? null : project.voteClosesAt;
  const next = await startRound(tx, project, closesAt, userId);
  record({
    entity: { type: 'project', id: project.id },
    action: 'project.round_reset',
    summary: `The estimate for "${project.title}" changed enough to vote again`,
    diff: {
      before: { status: project.status, voting_round: project.votingRound },
      after: { status: next.status, voting_round: next.votingRound },
    },
  });
  return next;
}

async function checkProject(tx: Tx, next: ProjectRow, previous?: ProjectRow) {
  if (next.targetStart && next.targetEnd && next.targetEnd < next.targetStart) {
    throw new Refused(400, 'bad_dates', 'The end cannot be before the start.');
  }
  if (next.categoryId && next.categoryId !== previous?.categoryId) {
    const [category] = await tx.select().from(categories).where(eq(categories.id, next.categoryId));
    if (!category || category.appliesTo !== 'project' || category.archivedAt) {
      throw new Refused(400, 'unknown_category', 'Choose a project category that is in use.');
    }
  }
  if (next.ownerUserId !== previous?.ownerUserId) {
    const [owner] = await tx.select().from(users).where(eq(users.id, next.ownerUserId));
    if (owner?.status !== 'active') {
      throw new Refused(400, 'unknown_owner', 'Choose someone in the household.');
    }
  }
}

export const projectRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const one = z.object({ project: projectSchema });

  app.get(
    '/api/v1/projects',
    { schema: { response: { 200: z.object({ projects: z.array(projectSchema) }) } } },
    async () => {
      const rows = await db.select().from(projects).orderBy(desc(projects.id));
      const costs = await actualCosts(db);
      return { projects: rows.map((row) => toProject(row, costs.get(row.id) ?? 0)) };
    },
  );

  app.get(
    '/api/v1/projects/:id',
    { schema: { params: idParams, response: { 200: one, ...refusals } } },
    async (req, reply) => {
      const [row] = await db.select().from(projects).where(eq(projects.id, req.params.id));
      if (!row) return reply.code(404).send({ error: 'not_found', message: 'No such project.' });
      return { project: await viewProject(db, row) };
    },
  );

  app.post(
    '/api/v1/projects',
    {
      schema: {
        body: z.object({
          title: editable.title,
          categoryId: editable.categoryId.default(null),
          description: editable.description.default(''),
          estimatedCostCents: editable.estimatedCostCents.default(null),
          targetStart: editable.targetStart.default(null),
          targetEnd: editable.targetEnd.default(null),
          priority: editable.priority.default('normal'),
          ownerUserId: editable.ownerUserId.optional(),
        }),
        response: { 201: one, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const { description, ...body } = req.body;
      try {
        const row = await recordedTransaction(db, actor, async (tx, record) => {
          const values = {
            ...body,
            descriptionMd: description,
            ownerUserId: body.ownerUserId ?? actor.id,
          };
          await checkProject(tx, values as ProjectRow);
          const [created] = await tx
            .insert(projects)
            .values({ ...values, createdBy: actor.id, updatedBy: actor.id })
            .returning();
          record({
            entity: { type: 'project', id: created!.id },
            action: 'project.created',
            summary: `${actor.displayName} added the project "${created!.title}"`,
            diff: { before: null, after: recordedProject(created!) },
          });
          return created!;
        });
        return reply.code(201).send({ project: await viewProject(db, row) });
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.patch(
    '/api/v1/projects/:id',
    {
      schema: {
        params: idParams,
        body: z.strictObject(editable).partial(),
        response: { 200: one, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const { description, ...patch } = req.body;
      try {
        const row = await recordedTransaction(db, actor, async (tx, record) => {
          const current = await lockProject(tx, req.params.id);
          checkNotArchived(current);
          const next: ProjectRow = { ...current, ...patch };
          if (description !== undefined) next.descriptionMd = description;
          const changes = changedFields(recordedProject(current), recordedProject(next));
          if (!changes) return current;
          await checkProject(tx, next, current);
          await tx
            .update(projects)
            .set({ ...next, updatedAt: new Date(), updatedBy: actor.id })
            .where(eq(projects.id, current.id));
          record({
            entity: { type: 'project', id: current.id },
            action: 'project.updated',
            summary: `${actor.displayName} changed the project "${next.title}"`,
            diff: changes.diff,
          });
          return revoteIfMaterial(tx, record, next, actor.id);
        });
        return { project: await viewProject(db, row) };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.post(
    '/api/v1/projects/:id/status',
    {
      schema: {
        params: idParams,
        body: z.object({ to: z.enum(PROJECT_STATUSES) }),
        response: { 200: one, ...refusals },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const { to } = req.body;
      try {
        const row = await recordedTransaction(db, actor, async (tx, record) => {
          const current = await lockProject(tx, req.params.id);
          const from = current.status as ProjectStatus;
          if (!manualMoves(from).includes(to)) {
            throw new Refused(409, 'not_allowed', `A project cannot go from ${from} to ${to}.`);
          }
          const next: ProjectRow = {
            ...current,
            status: to,
            archivedAt: to === 'archived' ? new Date() : null,
          };
          await tx
            .update(projects)
            .set({
              status: next.status,
              archivedAt: next.archivedAt,
              updatedAt: new Date(),
              updatedBy: actor.id,
            })
            .where(eq(projects.id, current.id));
          const archiving = to === 'archived';
          record({
            entity: { type: 'project', id: current.id },
            action: archiving ? 'project.archived' : 'project.status_changed',
            summary: `${actor.displayName} ${archiving ? 'archived' : `moved to ${to.replace('_', ' ')}:`} "${current.title}"`,
            diff: { before: { status: from }, after: { status: to } },
          });
          return next;
        });
        return { project: await viewProject(db, row) };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );
};
