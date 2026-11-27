/**
 * How a vote on a project comes out (decision D4). Abstaining never blocks. A Hold keeps a
 * vote open to be talked through; only a closing date turns it into a rejection.
 */

export const CHOICES = ['approve', 'approve_with_conditions', 'hold', 'abstain'] as const;
export type Choice = (typeof CHOICES)[number];

export type Outcome = 'approved' | 'rejected' | 'open';

export function decide(input: {
  rule: 'unanimous' | 'majority';
  eligible: readonly string[];
  votes: ReadonlyMap<string, Choice>;
  /** The closing date has passed: whoever has not voted counts as abstaining. */
  closed: boolean;
}): Outcome {
  const { rule, eligible, votes, closed } = input;
  const cast = eligible.flatMap((id) => votes.get(id) ?? []);
  if (!closed && (eligible.length === 0 || cast.length < eligible.length)) return 'open';
  const holds = cast.filter((c) => c === 'hold').length;
  const approvals = cast.filter((c) => c === 'approve' || c === 'approve_with_conditions').length;
  const passes =
    rule === 'unanimous' ? holds === 0 && approvals > 0 : approvals > holds && approvals > 0;
  if (passes) return 'approved';
  return closed ? 'rejected' : 'open';
}

/**
 * Whether an estimate has moved far enough from the one people voted on to ask them again.
 * Measured from that one, so several small increases cannot slip under the threshold.
 */
export function isMaterialChange(
  voted: number | null,
  next: number | null,
  thresholdBps: number,
): boolean {
  if (voted === next) return false;
  if (voted === null || next === null || voted === 0) return true;
  return BigInt(Math.abs(next - voted)) * 10_000n > BigInt(voted) * BigInt(thresholdBps);
}
