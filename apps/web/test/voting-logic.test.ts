import { describe, expect, it } from 'vitest';
import { createApi } from '../src/api.js';
import {
  canDrive,
  CHOICE_LABELS,
  reasonAfterChoosing,
  tallyText,
  voteRequest,
} from '../src/voting-logic.js';

const vote = (userId: string, choice: string, stale = false) => ({
  userId,
  round: stale ? 1 : 2,
  choice,
  rationale: null,
  stale,
});

describe('summing up a vote', () => {
  const eligible = ['a', 'b', 'c'];

  it('counts approvals and who is still to vote', () => {
    const votes = [vote('a', 'approve'), vote('b', 'approve_with_conditions')];
    expect(tallyText({ eligible, votes })).toBe('2 of 3 approve · 1 still to vote');
  });

  it('mentions holds and abstentions', () => {
    const votes = [vote('a', 'approve'), vote('b', 'hold'), vote('c', 'abstain')];
    expect(tallyText({ eligible, votes })).toBe('1 of 3 approve · 1 holding · 1 abstaining');
  });

  it('leaves out earlier rounds and people who cannot vote', () => {
    const votes = [vote('a', 'approve', true), vote('x', 'hold')];
    expect(tallyText({ eligible, votes })).toBe('0 of 3 approve · 3 still to vote');
  });
});

describe('what the vote buttons send', () => {
  it('sends a reason only when there is one', () => {
    expect(voteRequest('approve', '  ')).toEqual({ body: { choice: 'approve' } });
    expect(voteRequest('abstain', 'away')).toEqual({
      body: { choice: 'abstain', rationale: 'away' },
    });
  });

  it.each(['hold', 'approve_with_conditions'])('wants a reason for %s', (choice) => {
    expect(voteRequest(choice, ' ').problem).toMatch(/why/i);
    expect(voteRequest(choice, 'cost').body).toBeDefined();
  });

  it('has words for every choice', () => {
    expect(Object.keys(CHOICE_LABELS)).toHaveLength(4);
  });
});

describe('who can open or withdraw a vote', () => {
  const project = { ownerUserId: 'sam' };

  it('is whoever drives it, or an admin', () => {
    expect(canDrive(project, { id: 'sam', role: 'member' })).toBe(true);
    expect(canDrive(project, { id: 'alex', role: 'admin' })).toBe(true);
    expect(canDrive(project, { id: 'jo', role: 'member' })).toBe(false);
  });
});

describe('casting a vote from the browser', () => {
  it('uses PUT with a JSON body', async () => {
    let seen: RequestInit | undefined;
    const api = createApi(async (_url, init) => {
      seen = init;
      return new Response('{}');
    });
    await api('PUT', '/x', { choice: 'approve' });
    expect(seen).toMatchObject({ method: 'PUT', body: '{"choice":"approve"}' });
  });
});

describe('the reason box when the choice changes', () => {
  const mine = { choice: 'hold', rationale: 'Check the wall first' };

  it('does not carry the old reason over to a different choice', () => {
    expect(reasonAfterChoosing('approve', 'Check the wall first', mine)).toBe('');
  });

  it('brings it back with the old choice', () => {
    expect(reasonAfterChoosing('hold', '', mine)).toBe('Check the wall first');
  });

  it('keeps whatever has been typed since', () => {
    expect(reasonAfterChoosing('approve', 'Wall is fine', mine)).toBe('Wall is fine');
    expect(reasonAfterChoosing('hold', 'Not yet', undefined)).toBe('Not yet');
  });
});
