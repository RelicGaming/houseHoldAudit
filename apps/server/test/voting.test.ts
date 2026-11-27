import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addDays, todayIn } from '@hha/shared';
import { closeVotes } from '../src/projects/voting.js';
import { moneyHelpers, type Name } from './helpers/money.js';
import { browser, startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

describe.skipIf(!hasTestDb)('voting on projects', () => {
  let t: TestApp;
  const h = moneyHelpers(() => t);
  let people: Record<Name, string>;
  const today = todayIn('Australia/Brisbane');

  beforeAll(async () => {
    t = await startTestApp();
    people = await h.ids();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.sql`UPDATE household SET vote_rule = 'unanimous', revote_enabled = true,
                  revote_change_bps = 1000`;
    await t.sql`UPDATE users SET is_voting_member = true, status = 'active'`;
  });

  const as = (who: Name) => h.signedIn(who);
  /** A project driven by Sam. */
  const project = async (over: object = {}): Promise<string> => {
    const res = await (await as('sam')).post('/api/v1/projects', { title: 'TV', ...over });
    return res.json().project.id;
  };
  const url = (id: string) => `/api/v1/projects/${id}`;
  const openVote = async (id: string, body: object = {}, who: Name = 'sam') =>
    (await as(who)).post(`${url(id)}/open-vote`, body);
  const opened = async (over: object = {}, body: object = {}): Promise<string> => {
    const id = await project(over);
    expect((await openVote(id, body)).statusCode).toBe(200);
    return id;
  };
  const vote = async (id: string, who: Name, choice: string, rationale?: string) =>
    (await as(who)).send('PUT', `${url(id)}/votes/me`, { choice, rationale });
  const everyone = async (id: string, choice = 'approve') => {
    for (const who of ['alex', 'sam', 'jordan'] as const) {
      expect((await vote(id, who, choice, 'because')).statusCode).toBe(200);
    }
  };
  const read = async (id: string) => (await (await as('sam')).get(url(id))).json().project;
  const panel = async (id: string) => (await (await as('sam')).get(`${url(id)}/votes`)).json();
  const actions = async (since: number) =>
    (await h.eventsSince(since)).filter((e) => !e.action.startsWith('auth.'));

  it('needs someone signed in', async () => {
    const id = await project();
    expect((await browser(t.app).get(`${url(id)}/votes`)).statusCode).toBe(401);
  });

  describe('opening', () => {
    it('starts a round, recorded', async () => {
      const id = await project();
      const sam = await as('sam');
      const seq = await h.lastSeq();
      const res = await sam.post(`${url(id)}/open-vote`, {});
      expect(res.json().project).toMatchObject({ status: 'open', votingRound: 1 });
      const [event] = await actions(seq);
      expect(event).toMatchObject({ action: 'project.vote_opened', entity_id: id });
    });

    it('is for whoever drives it, or an admin', async () => {
      const id = await project();
      expect((await openVote(id, {}, 'jordan')).statusCode).toBe(403);
      expect((await openVote(id, {}, 'alex')).statusCode).toBe(200);
    });

    it('only works on a draft', async () => {
      const id = await opened();
      expect((await openVote(id)).statusCode).toBe(409);
    });

    it('takes a closing date that has not passed', async () => {
      const id = await project();
      expect((await openVote(id, { closesOn: addDays(today, -1) })).statusCode).toBe(400);
      const res = await openVote(id, { closesOn: today });
      // The end of that day in Brisbane.
      expect(res.json().project.voteClosesAt).toBe(`${today}T13:59:59.999Z`);
    });
  });

  describe('casting', () => {
    it('records a vote, and a change of mind as a change', async () => {
      const id = await opened();
      const jordan = await as('jordan');
      const seq = await h.lastSeq();
      await jordan.send('PUT', `${url(id)}/votes/me`, { choice: 'hold', rationale: 'Cost?' });
      await jordan.send('PUT', `${url(id)}/votes/me`, { choice: 'approve' });
      const events = await actions(seq);
      expect(events.map((e) => [e.action, e.scope_id])).toEqual([
        ['vote.cast', id],
        ['vote.changed', id],
      ]);
      expect(events[1]!.diff).toEqual({
        before: { choice: 'hold', rationale: 'Cost?' },
        after: { choice: 'approve', rationale: null },
      });
      const { votes } = await panel(id);
      expect(votes).toEqual([
        { userId: people.jordan, round: 1, choice: 'approve', rationale: null, stale: false },
      ]);
    });

    it('records nothing when nothing changes', async () => {
      const id = await opened();
      await vote(id, 'alex', 'approve');
      const alex = await as('alex');
      const seq = await h.lastSeq();
      await alex.send('PUT', `${url(id)}/votes/me`, { choice: 'approve' });
      expect(await h.lastSeq()).toBe(seq);
    });

    it.each(['approve_with_conditions', 'hold'])('wants a reason for %s', async (choice) => {
      const id = await opened();
      expect((await vote(id, 'alex', choice, '  ')).statusCode).toBe(400);
      expect((await vote(id, 'alex', choice, 'Only a 65 inch')).statusCode).toBe(200);
    });

    it('is only for voting members', async () => {
      const id = await opened();
      await t.sql`UPDATE users SET is_voting_member = false WHERE id = ${people.jordan}`;
      expect((await vote(id, 'jordan', 'approve')).statusCode).toBe(403);
    });

    it('is only while the vote is open', async () => {
      expect((await vote(await project(), 'alex', 'approve')).statusCode).toBe(409);
    });

    it('stops at the closing date even before the nightly job has run', async () => {
      const id = await opened({}, { closesOn: today });
      await t.sql`UPDATE projects SET vote_closes_at = now() - interval '1 minute'
                   WHERE id = ${id}`;
      const res = await vote(id, 'alex', 'approve');
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'vote_closed' });
    });
  });

  describe('deciding', () => {
    it('approves once everyone has voted with no Hold', async () => {
      const id = await opened();
      await vote(id, 'alex', 'approve');
      await vote(id, 'sam', 'abstain');
      expect((await read(id)).status).toBe('open');
      const jordan = await as('jordan');
      const seq = await h.lastSeq();
      await jordan.send('PUT', `${url(id)}/votes/me`, {
        choice: 'approve_with_conditions',
        rationale: 'Under $2,000',
      });
      expect(await read(id)).toMatchObject({ status: 'approved', decidedAt: expect.any(String) });
      expect((await actions(seq)).map((e) => e.action)).toEqual(['vote.cast', 'project.approved']);
      expect((await vote(id, 'jordan', 'hold', 'wait')).statusCode).toBe(409);
    });

    it('stays open on a Hold, until it is changed', async () => {
      const id = await opened();
      await vote(id, 'alex', 'approve');
      await vote(id, 'sam', 'approve');
      await vote(id, 'jordan', 'hold', 'Too dear');
      expect((await read(id)).status).toBe('open');
      await vote(id, 'jordan', 'approve');
      expect((await read(id)).status).toBe('approved');
    });

    it('lets the owner or an admin withdraw it, which rejects it', async () => {
      const id = await opened();
      expect((await (await as('jordan')).post(`${url(id)}/withdraw`, {})).statusCode).toBe(403);
      const sam = await as('sam');
      const seq = await h.lastSeq();
      const res = await sam.post(`${url(id)}/withdraw`, {});
      expect(res.json().project.status).toBe('rejected');
      expect((await actions(seq))[0]).toMatchObject({ action: 'project.rejected' });
      expect((await sam.post(`${url(id)}/withdraw`, {})).statusCode).toBe(409);
    });

    it('follows the household’s majority rule', async () => {
      await t.sql`UPDATE household SET vote_rule = 'majority'`;
      const id = await opened();
      await vote(id, 'alex', 'approve');
      await vote(id, 'sam', 'approve');
      await vote(id, 'jordan', 'hold', 'No');
      expect((await read(id)).status).toBe('approved');
    });

    it('settles votes past their closing date, as the system', async () => {
      const approved = await opened({}, { closesOn: today });
      const held = await opened({}, { closesOn: today });
      const still = await opened();
      await vote(approved, 'alex', 'approve');
      await vote(held, 'alex', 'hold', 'No');
      await t.sql`UPDATE projects SET vote_closes_at = now() - interval '1 minute'
                   WHERE id IN (${approved}, ${held})`;
      const seq = await h.lastSeq();
      expect(await closeVotes(t.db)).toBeGreaterThanOrEqual(2);
      expect(await closeVotes(t.db)).toBe(0);
      expect((await read(approved)).status).toBe('approved');
      expect((await read(held)).status).toBe('rejected');
      expect((await read(still)).status).toBe('open');
      const events = (await actions(seq)).filter((e) => [approved, held].includes(e.entity_id));
      expect(events.map((e) => JSON.parse(e.canonical).actor.username)).toEqual([
        'system',
        'system',
      ]);
    });

    it('catches up when someone who had not voted no longer can', async () => {
      const id = await opened();
      await vote(id, 'alex', 'approve');
      await vote(id, 'sam', 'approve');
      await t.sql`UPDATE users SET status = 'disabled' WHERE id = ${people.jordan}`;
      await closeVotes(t.db);
      expect((await read(id)).status).toBe('approved');
    });
  });

  describe('the panel', () => {
    it('shows who may vote, who has, and the votes of earlier rounds as stale', async () => {
      const id = await opened();
      await vote(id, 'alex', 'hold', 'First go');
      const sam = await as('sam');
      await sam.post(`${url(id)}/withdraw`, {});
      await sam.post(`${url(id)}/status`, { to: 'draft' });
      await openVote(id);
      await vote(id, 'sam', 'approve');
      const result = await panel(id);
      expect(result.round).toBe(2);
      expect(result.eligible).toEqual([people.alex, people.sam, people.jordan]);
      expect(
        result.votes.map((v: { userId: string; round: number; stale: boolean }) => [
          v.userId,
          v.round,
          v.stale,
        ]),
      ).toEqual([
        [people.sam, 2, false],
        [people.alex, 1, true],
      ]);
    });
  });

  describe('changing the estimate', () => {
    const estimate = async (id: string, estimatedCostCents: number) =>
      (await as('sam')).patch(url(id), { estimatedCostCents });
    const approved = async () => {
      const id = await opened({ estimatedCostCents: 100_000 });
      await everyone(id);
      expect((await read(id)).status).toBe('approved');
      return id;
    };

    it('puts an approved project back to the vote past the threshold', async () => {
      const id = await approved();
      const sam = await as('sam');
      const seq = await h.lastSeq();
      await sam.patch(url(id), { estimatedCostCents: 115_000 });
      expect(await read(id)).toMatchObject({ status: 'open', votingRound: 2, decidedAt: null });
      expect((await actions(seq)).map((e) => e.action)).toEqual([
        'project.updated',
        'project.round_reset',
      ]);
      const { votes } = await panel(id);
      expect(votes.every((v: { stale: boolean }) => v.stale)).toBe(true);
    });

    it('counts several small rises together', async () => {
      const id = await approved();
      await estimate(id, 106_000);
      expect((await read(id)).status).toBe('approved');
      await estimate(id, 112_000);
      expect((await read(id)).status).toBe('open');
    });

    it('starts a new round for a vote still open', async () => {
      const id = await opened({ estimatedCostCents: 100_000 });
      await vote(id, 'alex', 'approve');
      await estimate(id, 200_000);
      expect(await read(id)).toMatchObject({ status: 'open', votingRound: 2 });
    });

    it('does nothing when re-voting is switched off', async () => {
      const id = await approved();
      await t.sql`UPDATE household SET revote_enabled = false`;
      await estimate(id, 500_000);
      expect((await read(id)).status).toBe('approved');
    });

    it('leaves work under way alone', async () => {
      const id = await approved();
      await (await as('sam')).post(`${url(id)}/status`, { to: 'in_progress' });
      await estimate(id, 500_000);
      expect((await read(id)).status).toBe('in_progress');
    });
  });

  describe('what the database itself refuses', () => {
    it('takes votes only for the open round, and never loses one', async () => {
      const id = await opened();
      await vote(id, 'alex', 'approve');
      const insert = (round: number, choice: string, rationale: string | null) =>
        t.sql`INSERT INTO votes (project_id, voting_round, user_id, choice, rationale)
              VALUES (${id}, ${round}, ${people.sam}, ${choice}, ${rationale})`;
      await expect(insert(2, 'approve', null)).rejects.toThrow(/open round/);
      await expect(insert(1, 'hold', null)).rejects.toThrow(/check constraint/);
      await expect(t.sql`DELETE FROM votes`).rejects.toThrow(/permission denied/);
      await expect(t.superuser`DELETE FROM votes`).rejects.toThrow(/cannot be deleted/);
      await (await as('sam')).post(`${url(id)}/withdraw`, {});
      await expect(
        t.sql`UPDATE votes SET choice = 'abstain' WHERE project_id = ${id}`,
      ).rejects.toThrow(/open round/);
    });
  });
});
