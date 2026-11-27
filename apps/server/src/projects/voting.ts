/**
 * Voting rounds and their outcomes. The rule is in the shared package; this reads who may
 * vote and what they have said, and moves the project when that settles it.
 */
import { and, asc, eq, sql } from 'drizzle-orm';
import { decide, type Choice } from '@hha/shared';
import { SYSTEM_ACTOR } from '../audit/append.js';
import type { Db, Tx } from '../db/client.js';
import { recordedTransaction, type Recorder } from '../db/ledger-tx.js';
import { household, projects, users, votes } from '../db/schema.js';
import { notify } from '../notifications/notify.js';
import { lockProject } from './lock.js';
import type { ProjectRow } from './view.js';

/** Voting members who can still sign in. */
export async function eligibleVoters(db: Db | Tx): Promise<string[]> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.status, 'active'), eq(users.isVotingMember, true)))
    .orderBy(asc(users.id));
  return rows.map((r) => r.id);
}

export const hasClosed = (project: ProjectRow, now = new Date()): boolean =>
  project.voteClosesAt !== null && project.voteClosesAt <= now;

/** Starts a new round. Votes of earlier rounds stay, and show as stale. */
export async function startRound(
  tx: Tx,
  project: ProjectRow,
  closesAt: Date | null,
  userId: string,
): Promise<ProjectRow> {
  const [row] = await tx
    .update(projects)
    .set({
      status: 'open',
      votingRound: project.votingRound + 1,
      voteOpenedAt: new Date(),
      voteClosesAt: closesAt,
      votedEstimateCents: project.estimatedCostCents,
      decidedAt: null,
      updatedAt: new Date(),
      updatedBy: userId,
    })
    .where(eq(projects.id, project.id))
    .returning();
  await notify(
    tx,
    {
      event: 'vote_needed',
      title: `Your vote is needed: ${row!.title}`,
      link: `/projects/${row!.id}`,
      key: `vote_needed:${row!.id}:${row!.votingRound}`,
    },
    { only: await eligibleVoters(tx), except: userId },
  );
  return row!;
}

/** Ends the open round with this outcome. */
export async function finishRound(
  tx: Tx,
  record: Recorder,
  project: ProjectRow,
  outcome: 'approved' | 'rejected',
  by: { id: string | null; summary: string },
): Promise<ProjectRow> {
  const [row] = await tx
    .update(projects)
    .set({ status: outcome, decidedAt: new Date(), updatedAt: new Date(), updatedBy: by.id })
    .where(eq(projects.id, project.id))
    .returning();
  record({
    entity: { type: 'project', id: project.id },
    action: `project.${outcome}`,
    summary: by.summary,
    diff: { before: { status: project.status }, after: { status: outcome } },
  });
  await notify(
    tx,
    {
      event: 'vote_decided',
      title: by.summary,
      link: `/projects/${project.id}`,
      key: `vote_decided:${project.id}:${project.votingRound}`,
    },
    { except: by.id },
  );
  return row!;
}

/** Decides a locked, open project if the votes (or the closing date) settle it. */
export async function evaluate(
  tx: Tx,
  record: Recorder,
  project: ProjectRow,
  userId: string | null,
): Promise<ProjectRow> {
  if (project.status !== 'open') return project;
  const [home] = await tx.select({ rule: household.voteRule }).from(household);
  const cast = await tx
    .select()
    .from(votes)
    .where(and(eq(votes.projectId, project.id), eq(votes.votingRound, project.votingRound)));
  const outcome = decide({
    rule: home!.rule as 'unanimous' | 'majority',
    eligible: await eligibleVoters(tx),
    votes: new Map(cast.map((v) => [v.userId, v.choice as Choice])),
    closed: hasClosed(project),
  });
  if (outcome === 'open') return project;
  return finishRound(tx, record, project, outcome, {
    id: userId,
    summary: `The vote on "${project.title}" ${outcome === 'approved' ? 'passed' : 'did not pass'}`,
  });
}

/**
 * Settles what no vote will: closing dates that have passed, and rounds waiting on someone
 * who can no longer vote. Runs at startup and just after midnight.
 */
export async function closeVotes(db: Db): Promise<number> {
  const open = await db
    .select({ id: projects.id })
    .from(projects)
    .where(sql`${projects.status} = 'open'`)
    .orderBy(asc(projects.id));
  let settled = 0;
  for (const { id } of open) {
    const status = await recordedTransaction(db, SYSTEM_ACTOR, async (tx, record) => {
      const before = await lockProject(tx, id);
      const after = await evaluate(tx, record, before, null);
      return before.status === 'open' ? after.status : null;
    });
    if (status !== null && status !== 'open') settled += 1;
  }
  return settled;
}
