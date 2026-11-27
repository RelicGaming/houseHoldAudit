/** Opening, withdrawing and casting votes, and the panel that shows them. */
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { CHOICES, formatDateAU, todayIn } from '@hha/shared';
import { changedFields } from '../audit/changes.js';
import type { SignedInUser } from '../auth/sessions.js';
import type { AppConfig } from '../config.js';
import type { Db, Tx } from '../db/client.js';
import { recordedTransaction } from '../db/ledger-tx.js';
import { projects, votes } from '../db/schema.js';
import { errorBody, Refused, refusals, refuse } from '../http/errors.js';
import { dateField, idParams } from '../http/fields.js';
import { lockProject } from './lock.js';
import { projectSchema, viewProject, type ProjectRow } from './view.js';
import { eligibleVoters, evaluate, finishRound, hasClosed, startRound } from './voting.js';

function checkDrives(project: ProjectRow, actor: SignedInUser) {
  if (project.ownerUserId !== actor.id && actor.role !== 'admin') {
    throw new Refused(403, 'not_yours', 'Only whoever drives the project, or an admin, can.');
  }
}

/** The last millisecond of that day in the household's timezone. */
async function endOfDay(tx: Tx, date: string, timeZone: string): Promise<Date> {
  const [row] = (await tx.execute(sql`
    SELECT (extract(epoch FROM ((${date}::date + 1)::timestamp AT TIME ZONE ${timeZone}))
            * 1000)::bigint::text AS ms`)) as unknown as { ms: string }[];
  return new Date(Number(row!.ms) - 1);
}

export const voteRoutes: FastifyPluginAsyncZod<{ db: Db; config: AppConfig }> = async (
  app,
  { db, config },
) => {
  const one = z.object({ project: projectSchema });
  const responses = { ...refusals, 403: errorBody };

  app.get(
    '/api/v1/projects/:id/votes',
    {
      schema: {
        params: idParams,
        response: {
          200: z.object({
            round: z.number(),
            eligible: z.array(z.string()),
            votes: z.array(
              z.object({
                userId: z.string(),
                round: z.number(),
                choice: z.enum(CHOICES),
                rationale: z.string().nullable(),
                stale: z.boolean(),
              }),
            ),
          }),
          ...refusals,
        },
      },
    },
    async (req, reply) => {
      const [project] = await db.select().from(projects).where(eq(projects.id, req.params.id));
      if (!project) {
        return reply.code(404).send({ error: 'not_found', message: 'No such project.' });
      }
      const rows = await db
        .select()
        .from(votes)
        .where(eq(votes.projectId, project.id))
        .orderBy(desc(votes.votingRound), asc(votes.userId));
      return {
        round: project.votingRound,
        eligible: await eligibleVoters(db),
        votes: rows.map((v) => ({
          userId: v.userId,
          round: v.votingRound,
          choice: v.choice as (typeof CHOICES)[number],
          rationale: v.rationale,
          stale: v.votingRound !== project.votingRound,
        })),
      };
    },
  );

  app.post(
    '/api/v1/projects/:id/open-vote',
    {
      schema: {
        params: idParams,
        body: z.object({ closesOn: dateField.nullable().default(null) }),
        response: { 200: one, ...responses },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const { closesOn } = req.body;
      try {
        const row = await recordedTransaction(db, actor, async (tx, record) => {
          const current = await lockProject(tx, req.params.id);
          checkDrives(current, actor);
          if (current.status !== 'draft') {
            throw new Refused(409, 'not_allowed', 'Only a draft can be put to the vote.');
          }
          if (closesOn && closesOn < todayIn(config.TZ)) {
            throw new Refused(400, 'bad_dates', 'The closing date has already passed.');
          }
          const closesAt = closesOn ? await endOfDay(tx, closesOn, config.TZ) : null;
          const next = await startRound(tx, current, closesAt, actor.id);
          record({
            entity: { type: 'project', id: next.id },
            action: 'project.vote_opened',
            summary: `${actor.displayName} opened the vote on "${next.title}"${closesOn ? `, closing ${formatDateAU(closesOn)}` : ''}`,
            diff: {
              before: { status: current.status, voting_round: current.votingRound },
              after: {
                status: next.status,
                voting_round: next.votingRound,
                vote_closes_at: closesAt?.toISOString() ?? null,
              },
            },
          });
          return next;
        });
        return { project: await viewProject(db, row) };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.post(
    '/api/v1/projects/:id/withdraw',
    { schema: { params: idParams, response: { 200: one, ...responses } } },
    async (req, reply) => {
      const actor = req.auth!.user;
      try {
        const row = await recordedTransaction(db, actor, async (tx, record) => {
          const current = await lockProject(tx, req.params.id);
          checkDrives(current, actor);
          if (current.status !== 'open') {
            throw new Refused(409, 'not_open', 'There is no vote open to withdraw.');
          }
          return finishRound(tx, record, current, 'rejected', {
            id: actor.id,
            summary: `${actor.displayName} withdrew "${current.title}" from the vote`,
          });
        });
        return { project: await viewProject(db, row) };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );

  app.put(
    '/api/v1/projects/:id/votes/me',
    {
      schema: {
        params: idParams,
        body: z.object({
          choice: z.enum(CHOICES),
          rationale: z.string().trim().max(2000).optional(),
        }),
        response: { 200: one, ...responses },
      },
    },
    async (req, reply) => {
      const actor = req.auth!.user;
      const { choice } = req.body;
      const rationale = req.body.rationale || null;
      try {
        const row = await recordedTransaction(db, actor, async (tx, record) => {
          const project = await lockProject(tx, req.params.id);
          if (project.status !== 'open') {
            throw new Refused(409, 'not_open', 'The vote is not open.');
          }
          if (hasClosed(project)) {
            throw new Refused(409, 'vote_closed', 'The closing date has passed.');
          }
          if (!(await eligibleVoters(tx)).includes(actor.id)) {
            throw new Refused(403, 'not_a_voter', 'You are not a voting member.');
          }
          if (!rationale && (choice === 'hold' || choice === 'approve_with_conditions')) {
            throw new Refused(400, 'rationale_needed', 'Say why, so others can answer it.');
          }
          const [current] = await tx
            .select()
            .from(votes)
            .where(
              and(
                eq(votes.projectId, project.id),
                eq(votes.votingRound, project.votingRound),
                eq(votes.userId, actor.id),
              ),
            );
          const changes = current
            ? changedFields(
                { choice: current.choice, rationale: current.rationale },
                { choice, rationale },
              )
            : null;
          if (current && !changes) return project;

          let voteId = current?.id;
          if (current) {
            await tx
              .update(votes)
              .set({ choice, rationale, updatedAt: new Date() })
              .where(eq(votes.id, current.id));
          } else {
            const [created] = await tx
              .insert(votes)
              .values({
                projectId: project.id,
                votingRound: project.votingRound,
                userId: actor.id,
                choice,
                rationale,
              })
              .returning();
            voteId = created!.id;
          }
          record({
            entity: { type: 'vote', id: voteId! },
            scope: { type: 'project', id: project.id },
            action: current ? 'vote.changed' : 'vote.cast',
            summary: `${actor.displayName} ${current ? 'changed their vote to' : 'voted'} ${choice.replaceAll('_', ' ')} on "${project.title}"`,
            diff: changes?.diff ?? {
              before: null,
              after: {
                user_id: actor.id,
                voting_round: project.votingRound,
                choice,
                rationale,
              },
            },
          });
          return evaluate(tx, record, project, actor.id);
        });
        return { project: await viewProject(db, row) };
      } catch (err) {
        return refuse(err, reply);
      }
    },
  );
};
