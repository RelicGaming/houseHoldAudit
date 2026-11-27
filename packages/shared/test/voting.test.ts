import { describe, expect, it } from 'vitest';
import { decide, isMaterialChange, type Choice } from '../src/voting.js';

const eligible = ['a', 'b', 'c'];
const votes = (...choices: (Choice | null)[]) =>
  new Map(choices.flatMap((c, i) => (c ? [[eligible[i]!, c] as const] : [])));
const unanimous = (cast: Map<string, Choice>, closed = false) =>
  decide({ rule: 'unanimous', eligible, votes: cast, closed });
const majority = (cast: Map<string, Choice>, closed = false) =>
  decide({ rule: 'majority', eligible, votes: cast, closed });

describe('deciding a unanimous vote (a Hold keeps it open)', () => {
  it('waits for everyone', () => {
    expect(unanimous(votes('approve', 'approve', null))).toBe('open');
  });

  it('approves once everyone has voted with no Hold', () => {
    expect(unanimous(votes('approve', 'approve_with_conditions', 'abstain'))).toBe('approved');
  });

  it('stays open while anyone holds', () => {
    expect(unanimous(votes('approve', 'approve', 'hold'))).toBe('open');
  });

  it('does not approve what nobody approved', () => {
    expect(unanimous(votes('abstain', 'abstain', 'abstain'))).toBe('open');
  });

  it.each([
    [votes('approve', null, null), 'approved'],
    [votes('approve', 'hold', null), 'rejected'],
    [votes('abstain', null, null), 'rejected'],
    [votes(null, null, null), 'rejected'],
  ])('counts non-voters as abstaining once it closes: %o', (cast, outcome) => {
    expect(unanimous(cast, true)).toBe(outcome);
  });

  it('ignores a vote from someone who no longer has one', () => {
    const cast = new Map<string, Choice>([
      ...votes('approve', 'approve', 'approve'),
      ['x', 'hold'],
    ]);
    expect(unanimous(cast)).toBe('approved');
  });

  it('decides nothing when there is nobody to vote', () => {
    expect(decide({ rule: 'unanimous', eligible: [], votes: new Map(), closed: false })).toBe(
      'open',
    );
  });
});

describe('deciding by majority', () => {
  it('approves when more approve than hold, once everyone has voted', () => {
    expect(majority(votes('approve', 'approve', 'hold'))).toBe('approved');
    expect(majority(votes('approve', 'approve', null))).toBe('open');
  });

  it('stays open on a tie or more holds, until it closes', () => {
    expect(majority(votes('approve', 'hold', 'abstain'))).toBe('open');
    expect(majority(votes('approve', 'hold', 'abstain'), true)).toBe('rejected');
    expect(majority(votes('hold', 'hold', 'approve'))).toBe('open');
  });
});

describe('whether a new estimate means voting again', () => {
  it.each([
    [10_000, 11_000, false],
    [10_000, 11_001, true],
    [10_000, 9_000, false],
    [10_000, 8_999, true],
    [10_000, 10_000, false],
    [null, null, false],
    [null, 1, true],
    [10_000, null, true],
    [0, 1, true],
  ])('from %s to %s at 10 %%: %s', (voted, next, material) => {
    expect(isMaterialChange(voted, next, 1_000)).toBe(material);
  });
});
