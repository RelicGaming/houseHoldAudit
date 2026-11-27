/** What the project screens work out, kept apart from the markup. */
import type { ProjectStatus } from '@hha/shared';
import { formatCents, parseMoneyInput } from '@hha/shared';

export interface Project {
  id: string;
  title: string;
  categoryId: string | null;
  status: ProjectStatus;
  description: string;
  estimatedCostCents: number | null;
  targetStart: string | null;
  targetEnd: string | null;
  priority: 'low' | 'normal' | 'high';
  ownerUserId: string;
  votingRound: number;
  actualCostCents: number;
  voteClosesAt: string | null;
  decidedAt: string | null;
}

export const STATUS_LABELS: Record<ProjectStatus, string> = {
  open: 'Open for vote',
  in_progress: 'Under way',
  approved: 'Approved',
  draft: 'Draft',
  rejected: 'Not approved',
  completed: 'Completed',
  archived: 'Archived',
};

const MOVE_LABELS: Partial<Record<ProjectStatus, string>> = {
  in_progress: 'Start work',
  completed: 'Mark completed',
  archived: 'Archive',
  draft: 'Revise',
};

export const moveLabel = (to: ProjectStatus): string => MOVE_LABELS[to] ?? STATUS_LABELS[to];

/** The board, in the order above: what is waiting on people comes first. */
export function groupProjects<T extends { status: ProjectStatus }>(projects: T[]) {
  return (Object.keys(STATUS_LABELS) as ProjectStatus[])
    .map((status) => ({
      status,
      title: STATUS_LABELS[status],
      projects: projects.filter((p) => p.status === status),
    }))
    .filter((group) => group.projects.length > 0);
}

export const projectIdFrom = (path: string): string | null =>
  /^\/projects\/([^/]+)$/.exec(path)?.[1] ?? null;

export interface ProjectForm {
  title: string;
  categoryId: string;
  description: string;
  estimate: string;
  targetStart: string;
  targetEnd: string;
  priority: string;
  ownerUserId: string;
}

export function projectRequest(typed: ProjectForm): {
  body?: Record<string, unknown>;
  problem?: string;
} {
  const title = typed.title.trim();
  if (!title) return { problem: 'Give the project a name.' };
  let estimatedCostCents: number | null = null;
  if (typed.estimate.trim()) {
    estimatedCostCents = parseMoneyInput(typed.estimate);
    if (estimatedCostCents === null || estimatedCostCents < 0) {
      return { problem: 'The estimate is not an amount of money.' };
    }
  }
  if (typed.targetStart && typed.targetEnd && typed.targetEnd < typed.targetStart) {
    return { problem: 'The end cannot be before the start.' };
  }
  return {
    body: {
      title,
      categoryId: typed.categoryId || null,
      description: typed.description.trim(),
      estimatedCostCents,
      targetStart: typed.targetStart || null,
      targetEnd: typed.targetEnd || null,
      priority: typed.priority,
      ownerUserId: typed.ownerUserId,
    },
  };
}

export function costText(actualCents: number, estimateCents: number | null): string {
  const of = estimateCents === null ? '' : ` of ${formatCents(estimateCents)} estimated`;
  if (actualCents === 0) return `Nothing spent yet${of}.`;
  const spent = `${formatCents(actualCents)} spent`;
  if (estimateCents === null) return `${spent}. There is no estimate to compare.`;
  const left = estimateCents - actualCents;
  const rest =
    left === 0 ? 'on the estimate' : `${formatCents(Math.abs(left))} ${left > 0 ? 'left' : 'over'}`;
  return `${spent}${of} · ${rest}`;
}
