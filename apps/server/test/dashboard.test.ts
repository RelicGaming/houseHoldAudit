import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, todayIn } from '@hha/shared';
import { moneyHelpers, type Name } from './helpers/money.js';
import { browser, startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

describe.skipIf(!hasTestDb)('the home dashboard', () => {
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

  const dashboard = async (who: Name = 'sam') => {
    const res = await (await h.signedIn(who)).get('/api/v1/dashboard');
    expect(`${res.statusCode} ${res.statusCode === 200 ? '' : res.body}`).toBe('200 ');
    return res.json();
  };

  /** A project driven by Sam, with its vote open. */
  const openVote = async (title: string) => {
    const sam = await h.signedIn('sam');
    const id = (await sam.post('/api/v1/projects', { title, estimatedCostCents: 90_000 })).json()
      .project.id as string;
    expect((await sam.post(`/api/v1/projects/${id}/open-vote`, {})).statusCode).toBe(200);
    return id;
  };

  it('needs someone signed in', async () => {
    expect((await browser(t.app).get('/api/v1/dashboard')).statusCode).toBe(401);
  });

  it('starts with nothing waiting and no money figures', async () => {
    expect(await dashboard()).toMatchObject({
      today,
      votes: [],
      bills: [],
      money: { cashCents: null, mortgage: null },
      transfers: [],
    });
  });

  it('lists the votes still waiting for you, not the ones you have cast', async () => {
    const tv = await openVote('TV');
    const deck = await openVote('Deck');
    const sam = await h.signedIn('sam');
    await sam.send('PUT', `/api/v1/projects/${tv}/votes/me`, { choice: 'approve' });

    expect((await dashboard('sam')).votes).toEqual([
      { projectId: deck, title: 'Deck', estimatedCostCents: 90_000, closesAt: null },
    ]);
    expect((await dashboard('jordan')).votes.map((v: { title: string }) => v.title)).toEqual([
      'TV',
      'Deck',
    ]);
  });

  it('does not ask someone who does not vote', async () => {
    await t.sql`UPDATE users SET is_voting_member = false WHERE id = ${people.jordan}`;
    expect((await dashboard('jordan')).votes).toEqual([]);
    await t.sql`UPDATE users SET is_voting_member = true WHERE id = ${people.jordan}`;
  });

  it('drops a vote once its closing date has passed', async () => {
    const id = await openVote('Closed already');
    await t.sql`UPDATE projects SET vote_closes_at = now() - interval '1 minute' WHERE id = ${id}`;
    const titles = (await dashboard('jordan')).votes.map((v: { title: string }) => v.title);
    expect(titles).not.toContain('Closed already');
  });

  it('shows what is owed on bills overdue or due within 14 days', async () => {
    const everyday = await h.account('Everyday', 'transaction', { openingBalanceCents: 200_000 });
    const sam = await h.signedIn('sam');
    const bill = async (name: string, inDays: number) => {
      const res = await sam.post('/api/v1/bills', {
        name,
        payee: name,
        defaultAccountId: everyday,
        frequency: 'one_off',
        anchorDate: addDays(today, inDays),
        expectedAmountCents: 30_000,
      });
      expect(res.statusCode).toBe(201);
      const all = (await sam.get('/api/v1/bill-instances')).json().instances;
      return all.find((i: { billId: string }) => i.billId === res.json().bill.id).id as string;
    };
    await bill('Late', -2);
    const soon = await bill('Soon', 14);
    await bill('Far off', 15);
    const done = await bill('Paid', 1);
    const pay = (id: string, amountCents: number) =>
      sam.post(`/api/v1/bill-instances/${id}/pay`, {
        entryDate: today,
        accountId: everyday,
        amountCents,
      });
    expect((await pay(done, 30_000)).statusCode).toBe(201);
    expect((await pay(soon, 10_000)).statusCode).toBe(201);

    expect((await dashboard()).bills).toEqual([
      expect.objectContaining({ name: 'Late', remainingCents: 30_000, overdue: true }),
      expect.objectContaining({
        instanceId: soon,
        name: 'Soon',
        dueDate: addDays(today, 14),
        remainingCents: 20_000,
        overdue: false,
      }),
    ]);
  });

  it('adds up the joint cash and the net mortgage debt', async () => {
    await h.account('Rainy day', 'savings', { openingBalanceCents: 50_000 });
    await h.account('Card', 'credit_card', { openingBalanceCents: 7_000 });
    await h.account('Loan', 'loan', { openingBalanceCents: 50_000_000 });
    await h.account('Offset', 'offset', { openingBalanceCents: 8_000_000 });

    // Everyday opened at $2,000 and has paid $400 of bills.
    expect((await dashboard()).money).toEqual({
      cashCents: 160_000 + 50_000,
      mortgage: { loanCents: 50_000_000, offsetCents: 8_000_000, netCents: 42_000_000 },
    });
  });

  it('says who owes whom, by name', async () => {
    const card = await h.account('Sam card', 'personal_external', { ownerUserId: people.sam });
    const sam = await h.signedIn('sam');
    const res = await sam.post('/api/v1/entries', {
      kind: 'expense',
      entryDate: today,
      accountId: card,
      amountCents: 30_000,
      description: 'Mower',
    });
    expect(res.statusCode).toBe(201);

    const { transfers } = await dashboard();
    const full = (await sam.get('/api/v1/contributions')).json().transfers;
    expect(transfers.length).toBeGreaterThan(0);
    expect(transfers.map((x: { amountCents: number }) => x.amountCents)).toEqual(
      full.map((x: { amountCents: number }) => x.amountCents),
    );
    expect(transfers[0]).toMatchObject({ toName: 'Sam', fromName: expect.any(String) });
  });

  it('shows the latest changes, newest first, without the sign-ins', async () => {
    const { activity } = await dashboard();
    expect(activity).toHaveLength(8);
    const seqs = activity.map((a: { seq: number }) => a.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => b - a));
    expect(activity[0]).toMatchObject({
      actorUsername: 'sam',
      summary: expect.stringContaining('added expense $300.00'),
      occurredAt: expect.stringMatching(/Z$/),
    });
    expect(activity.some((a: { summary: string }) => /signed (in|out)/i.test(a.summary))).toBe(
      false,
    );
  });

  it('reports the last full check of the audit chain', async () => {
    expect((await dashboard()).chain).toEqual({ ok: null, checkedAt: null, problemSeq: null });
    await (await h.signedIn('alex')).get('/api/v1/audit/verify');
    expect((await dashboard()).chain).toMatchObject({ ok: true, problemSeq: null });
  });
});
