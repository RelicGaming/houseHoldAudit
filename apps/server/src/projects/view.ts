/** A project as the API shows it, and as the audit log records it. */
import { z } from 'zod';
import { PROJECT_STATUSES, type ProjectStatus } from '@hha/shared';
import type { Recorded } from '../audit/changes.js';
import type { projects } from '../db/schema.js';

export type ProjectRow = typeof projects.$inferSelect;

export const priority = z.enum(['low', 'normal', 'high']);

export const projectSchema = z.object({
  id: z.string(),
  title: z.string(),
  categoryId: z.string().nullable(),
  status: z.enum(PROJECT_STATUSES),
  description: z.string(),
  estimatedCostCents: z.number().nullable(),
  targetStart: z.string().nullable(),
  targetEnd: z.string().nullable(),
  priority,
  ownerUserId: z.string(),
  votingRound: z.number(),
  voteClosesAt: z.string().nullable(),
  decidedAt: z.string().nullable(),
});

export const toProject = (row: ProjectRow): z.infer<typeof projectSchema> => ({
  id: row.id,
  title: row.title,
  categoryId: row.categoryId,
  status: row.status as ProjectStatus,
  description: row.descriptionMd,
  estimatedCostCents: row.estimatedCostCents,
  targetStart: row.targetStart,
  targetEnd: row.targetEnd,
  priority: row.priority as z.infer<typeof priority>,
  ownerUserId: row.ownerUserId,
  votingRound: row.votingRound,
  voteClosesAt: row.voteClosesAt?.toISOString() ?? null,
  decidedAt: row.decidedAt?.toISOString() ?? null,
});

export const recordedProject = (row: ProjectRow): Recorded => ({
  title: row.title,
  category_id: row.categoryId,
  status: row.status,
  description: row.descriptionMd,
  estimated_cost_cents: row.estimatedCostCents,
  target_start: row.targetStart,
  target_end: row.targetEnd,
  priority: row.priority,
  owner_user_id: row.ownerUserId,
  voting_round: row.votingRound,
});
