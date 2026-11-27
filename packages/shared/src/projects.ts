/** The life of a project (Data Model: state machine). */

export const PROJECT_STATUSES = [
  'draft',
  'open',
  'approved',
  'rejected',
  'in_progress',
  'completed',
  'archived',
] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

/** Moves a person makes directly. Opening, approving and rejecting belong to voting. */
const MANUAL: Record<ProjectStatus, readonly ProjectStatus[]> = {
  draft: ['archived'],
  open: [],
  approved: ['in_progress'],
  rejected: ['draft', 'archived'],
  in_progress: ['completed'],
  completed: ['archived'],
  archived: [],
};

export const manualMoves = (from: ProjectStatus): readonly ProjectStatus[] => MANUAL[from];
