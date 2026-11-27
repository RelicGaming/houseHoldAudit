import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moneyHelpers, type Name } from './helpers/money.js';
import { browser, startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

interface Member {
  userId: string;
  paidCents: number;
  putInCents: number;
  shareCents: number;
  netCents: number;
  balanceCents: number;
}

describe.skipIf(!hasTestDb)('contributions and settling up', () => {
  let t: TestApp;
  const h = moneyHelpers(() => t);
  let people: Record<Name, string>;
  let everyday: string;
  let samCard: string;
  let offset: string;
  let loan: string;

  beforeAll(async () => {
    t = await startTestApp();
    people = await h.ids();
    everyday = await h.account('Everyday', 'transaction');
    samCard = await h.account('Sam’s card', 'personal_external', { ownerUserId: people.sam });
    offset = await h.account('Offset', 'offset');
    loan = await h.account('Loan', 'loan');
  });
  afterAll(async () => {
    await t?.close();
  });

  const post = async (url: string, body: object) => {
    const res = await (await h.signedIn('alex')).post(url, body);
    expect(`${res.statusCode} ${res.statusCode < 300 ? '' : res.body}`).toMatch(/^2\d\d /);
    return res.json();
  };
  const entry = (date: string, over: object) =>
    post('/api/v1/entries', {
      entryDate: date,
      accountId: everyday,
      kind: 'expense',
      amountCents: 30_000,
      ...over,
    });
  const report = async (query: string) => {
    const res = await (await h.signedIn('jordan')).get(`/api/v1/contributions${query}`);
    expect(res.statusCode).toBe(200);
    return res.json() as {
      members: Member[];
      transfers: { fromUserId: string; toUserId: string; amountCents: number }[];
    };
  };
  /** Each test keeps to its own month, so they do not see each other's money. */
  const month = (m: string) => report(`?from=2026-${m}-01&to=2026-${m}-28`);
  const of = (members: Member[], name: Name) => members.find((m) => m.userId === people[name])!;

  it('needs someone signed in', async () => {
    expect((await browser(t.app).get('/api/v1/contributions')).statusCode).toBe(401);
  });

  it('counts what someone paid for the household against everyone’s share', async () => {
    await entry('2026-01-05', { accountId: samCard });
    const { members, transfers } = await month('01');
    expect(of(members, 'sam')).toMatchObject({
      paidCents: 30_000,
      shareCents: 10_000,
      netCents: 20_000,
      balanceCents: 20_000,
    });
    expect(of(members, 'alex')).toMatchObject({ paidCents: 0, balanceCents: -10_000 });
    expect(transfers).toEqual([
      { fromUserId: people.alex, toUserId: people.sam, amountCents: 10_000 },
      { fromUserId: people.jordan, toUserId: people.sam, amountCents: 10_000 },
    ]);
  });

  it('takes refunds off and ignores what was reversed', async () => {
    const { entry: paid } = await entry('2026-02-05', { accountId: samCard });
    await entry('2026-02-06', { accountId: samCard, kind: 'refund', amountCents: 3_000 });
    const { members } = await month('02');
    expect(of(members, 'sam')).toMatchObject({ paidCents: 27_000, shareCents: 9_000 });
    await post(`/api/v1/entries/${paid.id}/reverse`, {});
    expect(of((await month('02')).members, 'sam')).toMatchObject({
      paidCents: -3_000,
      shareCents: -1_000,
    });
  });

  it('counts deposits, direct repayments and contributions as money put in', async () => {
    await post('/api/v1/mortgage-offset-entries', {
      entryDate: '2026-03-01',
      accountId: offset,
      kind: 'offset_deposit',
      amountCents: 100_000,
      paidByUserId: people.alex,
    });
    await post('/api/v1/mortgage/repayments', {
      entryDate: '2026-03-02',
      loanAccountId: loan,
      amountCents: 50_000,
      paidByUserId: people.sam,
    });
    await entry('2026-03-03', { kind: 'income', amountCents: 20_000, paidByUserId: people.jordan });
    // Rent from nobody in particular is nobody's contribution.
    await entry('2026-03-04', { kind: 'income', amountCents: 999 });
    const { members } = await month('03');
    expect(members.map((m) => [m.userId, m.putInCents, m.paidCents])).toEqual([
      [people.alex, 100_000, 0],
      [people.sam, 50_000, 0],
      [people.jordan, 20_000, 0],
    ]);
    expect(members.reduce((sum, m) => sum + m.balanceCents, 0)).toBe(0);
  });

  it('takes a reversed deposit and repayment back out', async () => {
    const deposit = await post('/api/v1/mortgage-offset-entries', {
      entryDate: '2026-04-01',
      accountId: offset,
      kind: 'offset_deposit',
      amountCents: 100,
      paidByUserId: people.alex,
    });
    const repayment = await post('/api/v1/mortgage/repayments', {
      entryDate: '2026-04-02',
      loanAccountId: loan,
      amountCents: 200,
      paidByUserId: people.sam,
    });
    for (const made of [deposit, repayment]) {
      await post(`/api/v1/mortgage-offset-entries/${made.entries[0].id}/reverse`, {});
    }
    const { members } = await month('04');
    expect(members.every((m) => m.putInCents === 0)).toBe(true);
  });

  it('does not count money spent from the offset as anyone’s own', async () => {
    await entry('2026-05-01', { accountId: offset });
    const { members, transfers } = await month('05');
    expect(members.map((m) => [m.paidCents, m.putInCents, m.shareCents])).toEqual([
      [0, 0, 10_000],
      [0, 0, 10_000],
      [0, 0, 10_000],
    ]);
    expect(transfers).toEqual([]);
  });

  it('follows the household’s custom shares when sharing out the pool', async () => {
    const bps = { [people.alex]: 5_000, [people.sam]: 5_000 };
    await t.sql`UPDATE household SET default_split_mode = 'custom',
                  default_split_bps = ${JSON.stringify(bps)}::text::jsonb`;
    try {
      await post('/api/v1/mortgage-offset-entries', {
        entryDate: '2026-06-01',
        accountId: offset,
        kind: 'offset_deposit',
        amountCents: 1_000,
        paidByUserId: people.alex,
      });
      const { members } = await month('06');
      expect(members.map((m) => m.balanceCents)).toEqual([500, -500, 0]);
    } finally {
      await t.sql`UPDATE household SET default_split_mode = 'equal', default_split_bps = NULL`;
    }
  });

  it.each(['?from=yesterday', '?to=2026-02-30'])('refuses a period like %s', async (query) => {
    const res = await (await h.signedIn('sam')).get(`/api/v1/contributions${query}`);
    expect(res.statusCode).toBe(400);
  });
});
