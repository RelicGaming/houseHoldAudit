import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addDays, todayIn } from '@hha/shared';
import { createChainMonitor } from '../src/audit/chain-monitor.js';
import { notifyBills } from '../src/notifications/bills.js';
import { closeVotes } from '../src/projects/voting.js';
import { moneyHelpers, type Name } from './helpers/money.js';
import { browser, startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

interface Notification {
  id: string;
  event: string;
  title: string;
  body: string;
  link: string;
  createdAt: string;
  read: boolean;
}

describe.skipIf(!hasTestDb)('notifications', () => {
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
    await t.sql`UPDATE users SET is_voting_member = true, status = 'active'`;
    await t.superuser`DELETE FROM notifications`;
  });

  const inbox = async (who: Name) => {
    const res = await (await h.signedIn(who)).get('/api/v1/notifications');
    expect(`${res.statusCode} ${res.statusCode === 200 ? '' : res.body}`).toBe('200 ');
    return res.json() as { unread: number; notifications: Notification[] };
  };
  /** Who has been told about an event, in name order. */
  const told = async (event: string) =>
    (
      await t.sql<{ username: string }[]>`
        SELECT u.username FROM notifications n JOIN users u ON u.id = n.user_id
         WHERE n.event = ${event} ORDER BY u.username`
    ).map((r) => r.username);
  /** A project driven by Sam, with its vote opened by Sam. */
  const openVote = async (title: string, extra: object = {}) => {
    const sam = await h.signedIn('sam');
    const id = (await sam.post('/api/v1/projects', { title, ...extra })).json().project
      .id as string;
    expect((await sam.post(`/api/v1/projects/${id}/open-vote`, {})).statusCode).toBe(200);
    return id;
  };
  const vote = async (id: string, who: Name) =>
    (await h.signedIn(who)).send('PUT', `/api/v1/projects/${id}/votes/me`, { choice: 'approve' });

  it('needs someone signed in', async () => {
    expect((await browser(t.app).get('/api/v1/notifications')).statusCode).toBe(401);
  });

  describe('about votes', () => {
    it('asks the other voters when one is opened', async () => {
      const id = await openVote('TV');
      expect(await told('vote_needed')).toEqual(['alex', 'jordan']);
      expect((await inbox('alex')).notifications[0]).toMatchObject({
        event: 'vote_needed',
        title: 'Your vote is needed: TV',
        link: `/projects/${id}`,
        read: false,
      });
    });

    it('does not ask someone who does not vote', async () => {
      await t.sql`UPDATE users SET is_voting_member = false WHERE id = ${people.jordan}`;
      await openVote('Deck');
      expect(await told('vote_needed')).toEqual(['alex']);
    });

    it('tells the others how it went', async () => {
      const id = await openVote('Shed');
      await vote(id, 'sam');
      await vote(id, 'alex');
      expect(await told('vote_decided')).toEqual([]);
      await vote(id, 'jordan');
      expect(await told('vote_decided')).toEqual(['alex', 'sam']);
      expect((await inbox('sam')).notifications[0]).toMatchObject({
        title: 'The vote on "Shed" passed',
      });
    });

    it('tells everyone when the closing date settles it', async () => {
      const id = await openVote('Pool');
      await t.sql`UPDATE projects SET vote_closes_at = now() - interval '1 minute' WHERE id = ${id}`;
      await closeVotes(t.db);
      expect(await told('vote_decided')).toEqual(['alex', 'jordan', 'sam']);
    });

    it('asks again when a changed estimate starts a new round', async () => {
      const id = await openVote('Roof', { estimatedCostCents: 100_000 });
      await t.superuser`DELETE FROM notifications`;
      const sam = await h.signedIn('sam');
      const res = await sam.patch(`/api/v1/projects/${id}`, { estimatedCostCents: 200_000 });
      expect(res.json().project.votingRound).toBe(2);
      expect(await told('vote_needed')).toEqual(['alex', 'jordan']);
    });
  });

  describe('about notes', () => {
    const note = async (kind: string) => {
      const sam = await h.signedIn('sam');
      const id = (await sam.post('/api/v1/projects', { title: 'Fence' })).json().project.id;
      const res = await sam.post('/api/v1/notes', {
        on: `project:${id}`,
        kind,
        body: 'Timber or steel?',
        parentNoteId: null,
      });
      expect(res.statusCode).toBe(201);
      return id as string;
    };

    it.each([
      ['question', 'note_question', 'Sam asked a question'],
      ['change_request', 'note_change_request', 'Sam asked for a change'],
    ])('tells the others about a %s', async (kind, event, title) => {
      const id = await note(kind);
      expect(await told(event)).toEqual(['alex', 'jordan']);
      expect((await inbox('jordan')).notifications[0]).toMatchObject({
        title,
        body: 'Timber or steel?',
        link: `/projects/${id}`,
      });
    });

    it('says nothing about a comment', async () => {
      await note('comment');
      expect((await inbox('alex')).notifications).toEqual([]);
    });

    it('leaves out people who can no longer sign in', async () => {
      await t.sql`UPDATE users SET status = 'disabled' WHERE id = ${people.jordan}`;
      await note('question');
      expect(await told('note_question')).toEqual(['alex']);
    });
  });

  describe('about bills', () => {
    it('reminds everyone once when due soon, and once more when overdue', async () => {
      const everyday = await h.account('Everyday', 'transaction');
      const res = await (
        await h.signedIn('sam')
      ).post('/api/v1/bills', {
        name: 'Water',
        payee: 'Urban Utilities',
        defaultAccountId: everyday,
        frequency: 'one_off',
        anchorDate: addDays(today, 3),
        expectedAmountCents: 30_000,
        remindDaysBefore: 5,
      });
      expect(res.statusCode).toBe(201);

      expect(await notifyBills(t.db, addDays(today, -3))).toBe(0);
      expect(await notifyBills(t.db, today)).toBe(3);
      expect(await notifyBills(t.db, today)).toBe(0);
      expect((await inbox('sam')).notifications[0]).toMatchObject({
        event: 'bill_due',
        body: '$300.00 to pay',
        link: '/bills',
      });

      expect(await notifyBills(t.db, addDays(today, 4))).toBe(3);
      expect((await inbox('sam')).notifications[0]).toMatchObject({
        event: 'bill_overdue',
        title: 'Water is overdue',
      });
    });
  });

  describe('the inbox', () => {
    it('counts what is unread and marks it read', async () => {
      await openVote('One');
      await openVote('Two');
      const before = await inbox('alex');
      expect(before.unread).toBe(2);
      expect(before.notifications.map((n) => n.title)).toEqual([
        'Your vote is needed: Two',
        'Your vote is needed: One',
      ]);

      const alex = await h.signedIn('alex');
      const [first] = before.notifications;
      expect((await alex.post(`/api/v1/notifications/${first!.id}/read`)).statusCode).toBe(204);
      const after = await inbox('alex');
      expect(after.unread).toBe(1);
      expect(after.notifications.map((n) => n.read)).toEqual([true, false]);

      expect((await alex.post('/api/v1/notifications/read-all')).statusCode).toBe(204);
      expect((await inbox('alex')).unread).toBe(0);
      expect((await inbox('jordan')).unread).toBe(2);
    });

    it('keeps each person to their own', async () => {
      await openVote('Private');
      const [mine] = (await inbox('alex')).notifications;
      const jordan = await h.signedIn('jordan');
      expect((await jordan.post(`/api/v1/notifications/${mine!.id}/read`)).statusCode).toBe(404);
      expect((await inbox('alex')).unread).toBe(1);
    });

    it('cannot have a notification rewritten by the app', async () => {
      await openVote('Fixed');
      await expect(t.sql`UPDATE notifications SET title = 'x'`).rejects.toThrow(/permission/);
      await expect(t.sql`DELETE FROM notifications`).rejects.toThrow(/permission/);
    });
  });

  // Last: it leaves the chain broken.
  it('tells everyone once when the audit log does not check out', async () => {
    await t.superuser.unsafe(`
      ALTER TABLE audit_log DISABLE TRIGGER USER;
      UPDATE audit_log SET summary = 'x' WHERE seq = 2;
      ALTER TABLE audit_log ENABLE TRIGGER USER;`);
    const monitor = createChainMonitor(t.db, () => {});
    await monitor.check();
    await monitor.check();
    expect(await told('chain_verify_failed')).toEqual(['alex', 'jordan', 'sam']);
    expect((await inbox('alex')).notifications[0]).toMatchObject({
      title: 'The audit log does not check out',
      body: 'From entry #2.',
      link: '/audit',
    });
  });
});
