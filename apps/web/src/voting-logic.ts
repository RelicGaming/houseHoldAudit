/** What the vote panel works out, kept apart from the markup. */
import type { Choice } from '@hha/shared';

export interface VotePanelData {
  round: number;
  eligible: string[];
  votes: {
    userId: string;
    round: number;
    choice: string;
    rationale: string | null;
    stale: boolean;
  }[];
}

export const CHOICE_LABELS: Record<Choice, string> = {
  approve: 'Approve',
  approve_with_conditions: 'Approve with conditions',
  hold: 'Hold (not yet)',
  abstain: 'Abstain',
};

export function tallyText(panel: Pick<VotePanelData, 'eligible' | 'votes'>): string {
  const current = panel.votes.filter((v) => !v.stale && panel.eligible.includes(v.userId));
  const count = (...choices: Choice[]) =>
    current.filter((v) => choices.includes(v.choice as Choice)).length;
  const waiting = panel.eligible.length - current.length;
  return [
    `${count('approve', 'approve_with_conditions')} of ${panel.eligible.length} approve`,
    count('hold') && `${count('hold')} holding`,
    count('abstain') && `${count('abstain')} abstaining`,
    waiting && `${waiting} still to vote`,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function voteRequest(
  choice: string,
  reason: string,
): { body?: Record<string, string>; problem?: string } {
  const rationale = reason.trim();
  if (!rationale && (choice === 'hold' || choice === 'approve_with_conditions')) {
    return { problem: 'Say why, so others can answer it.' };
  }
  return { body: { choice, ...(rationale && { rationale }) } };
}

export const canDrive = (
  project: { ownerUserId: string },
  me: { id: string; role: string },
): boolean => project.ownerUserId === me.id || me.role === 'admin';
