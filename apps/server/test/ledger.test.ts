import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { moneyHelpers, type Name } from './helpers/money.js';
import { startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

interface Entry {
  id: string;
  entryDate: string;
  amountCents: number;
  kind: string;
  paidByUserId: string | null;
  payee: string;
  description: string;
  categoryId: string | null;
  reversesEntryId: string | null;
  replacesEntryId: string | null;
  reversedByEntryId: string | null;
  replacedByEntryId: string | null;
  splits: { userId: string; shareCents: number }[];
}

describe.skipIf(!hasTestDb)('the expense ledger', () => {
  let t: TestApp;
  const h = moneyHelpers(() => t);
  let people: Record<Name, string>;
  let everyday: string;
  let samCard: string;
  let loan: string;
  let closed: string;

  beforeAll(async () => {
    t = await startTestApp();
    people = await h.ids();
    everyday = await h.account('Everyday', 'transaction');
    samCard = await h.account('Sam’s card', 'personal_external', { ownerUserId: people.sam });
    loan = await h.account('Home loan', 'loan');
    closed = await h.account('Closed', 'savings');
    await (await h.signedIn('alex')).patch(`/api/v1/accounts/${closed}`, { archived: true });
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.sql`UPDATE household SET default_split_mode = 'equal', default_split_bps = NULL`;
  });

  const expense = (over: object = {}) => ({
    entryDate: '2026-11-10',
    accountId: everyday,
    kind: 'expense',
    amountCents: 10_000,
    payee: 'Bunnings',
    ...over,
  });
  const add = async (over: object = {}): Promise<Entry> => {
    const res = await (await h.signedIn('sam')).post('/api/v1/entries', expense(over));
    expect(`${res.statusCode} ${res.statusCode === 201 ? '' : res.body}`).toBe('201 ');
    return res.json().entry;
  };
  const refusedWith = async (body: object, code?: string) => {
    const before = await h.lastSeq();
    const res = await (await h.signedIn('sam')).post('/api/v1/entries', body);
    expect(res.statusCode).toBe(400);
    if (code) expect(res.json()).toMatchObject({ error: code });
    expect(await h.lastSeq()).toBeGreaterThanOrEqual(before);
  };
  const list = async (query = ''): Promise<{ entries: Entry[]; nextCursor: string | null }> => {
    const res = await (await h.signedIn('jordan')).get(`/api/v1/entries${query}`);
    expect(res.statusCode).toBe(200);
    return res.json();
  };
  const find = async (id: string) => (await list('?limit=200')).entries.find((e) => e.id === id)!;
  const shares = (entry: Entry) =>
    Object.fromEntries(entry.splits.map((s) => [s.userId, s.shareCents]));

  it('tells every member who is in the household', async () => {
    const res = await (await h.signedIn('jordan')).get('/api/v1/members');
    expect(res.statusCode).toBe(200);
    expect(res.json().members).toContainEqual({
      id: people.sam,
      displayName: 'Sam',
      active: true,
    });
  });

  describe('adding', () => {
    it('stores money going out as negative and splits it in thirds', async () => {
      const entry = await add();
      expect(entry).toMatchObject({ amountCents: -10_000, kind: 'expense', paidByUserId: null });
      expect(shares(entry)).toEqual({
        [people.alex]: 3334,
        [people.sam]: 3333,
        [people.jordan]: 3333,
      });
    });

    it('records it with its splits', async () => {
      const seq = await h.lastSeq();
      const entry = await add();
      const [event] = await h.eventsSince(seq + 1); // after sam's sign-in
      expect(event).toMatchObject({ action: 'entry.created', entity_id: entry.id });
      expect(event!.diff.after).toMatchObject({
        entry_date: '2026-11-10',
        amount_cents: -10_000,
        kind: 'expense',
        account_id: everyday,
        payee: 'Bunnings',
      });
      expect(event!.diff.after.splits).toHaveLength(3);
    });

    it('follows the household’s custom shares', async () => {
      const bps = { [people.alex]: 5000, [people.sam]: 5000, [people.jordan]: 0 };
      await t.sql`UPDATE household SET default_split_mode = 'custom', default_split_bps = ${JSON.stringify(bps)}::text::jsonb`;
      expect(shares(await add())).toEqual({ [people.alex]: 5000, [people.sam]: 5000 });
    });

    it('takes a split chosen for this one entry', async () => {
      const entry = await add({ splits: [{ userId: people.jordan, shareCents: 10_000 }] });
      expect(shares(entry)).toEqual({ [people.jordan]: 10_000 });
    });

    it.each([
      ['does not add up', () => [{ userId: people.sam, shareCents: 9_999 }]],
      ['is for nobody here', () => [{ userId: loan, shareCents: 10_000 }]],
      [
        'names someone twice',
        () => [
          { userId: people.sam, shareCents: 5_000 },
          { userId: people.sam, shareCents: 5_000 },
        ],
      ],
    ])('refuses a split that %s', async (_label, splits) => {
      await refusedWith(expense({ splits: splits() }), 'bad_split');
    });

    it('stores income as positive, with no split', async () => {
      const entry = await add({ kind: 'income', paidByUserId: people.jordan });
      expect(entry).toMatchObject({
        amountCents: 10_000,
        paidByUserId: people.jordan,
        splits: [],
      });
      await refusedWith(
        expense({ kind: 'income', splits: [{ userId: people.sam, shareCents: 10_000 }] }),
        'bad_split',
      );
    });

    it('takes the owner of a personal account as the payer unless told otherwise', async () => {
      expect((await add({ accountId: samCard })).paidByUserId).toBe(people.sam);
      const other = await add({ accountId: samCard, paidByUserId: people.alex });
      expect(other.paidByUserId).toBe(people.alex);
      await refusedWith(expense({ accountId: samCard, paidByUserId: null }), 'payer_needed');
    });

    it.each([
      ['a loan account', () => ({ accountId: loan }), 'wrong_account'],
      ['an archived account', () => ({ accountId: closed }), 'wrong_account'],
      ['an account that is not there', () => ({ accountId: people.sam }), 'wrong_account'],
      ['a payer who is nobody', () => ({ paidByUserId: loan }), 'unknown_payer'],
      ['a category that is not there', () => ({ categoryId: loan }), 'unknown_category'],
      ['no amount', () => ({ amountCents: 0 }), undefined],
      ['a negative amount', () => ({ amountCents: -5 }), undefined],
      ['a date that does not exist', () => ({ entryDate: '2026-04-31' }), undefined],
      ['a kind people do not add by hand', () => ({ kind: 'reversal' }), undefined],
    ])('refuses %s', async (_label, over, code) => {
      await refusedWith(expense(over()), code);
    });
  });

  describe('finding', () => {
    let ids: string[];
    let water: string;
    beforeAll(async () => {
      const categories = (await (await h.signedIn('sam')).get('/api/v1/categories')).json();
      water = categories.categories.find((c: { name: string }) => c.name === 'Water').id;
      const make = async (over: object) => (await add({ accountId: samCard, ...over })).id;
      ids = [
        await make({ entryDate: '2025-03-01', payee: 'Urban Utilities', categoryId: water }),
        await make({ entryDate: '2025-03-15', payee: 'Shop', description: '100% cotton' }),
        await make({ entryDate: '2025-04-01', kind: 'income', payee: 'Rent' }),
      ];
    });
    const found = async (query: string) =>
      (await list(query)).entries.map((e) => e.id).filter((id) => ids.includes(id));

    it('lists the newest day first', async () => {
      expect(await found(`?accountId=${samCard}`)).toEqual([ids[2], ids[1], ids[0]]);
    });

    it.each([
      ['dates', '?from=2025-03-02&to=2025-03-31', [1]],
      ['kind', '?kind=income&to=2025-12-31', [2]],
      ['a word in the payee', '?q=utilit', [0]],
      ['a word in the description', '?q=cotton', [1]],
      ['a percent sign, taken literally', '?q=%25', [1]],
    ])('filters by %s', async (_label, query, expected) => {
      expect(await found(query)).toEqual(expected.map((i) => ids[i]));
    });

    it('filters by category', async () => {
      expect(await found(`?categoryId=${water}`)).toEqual([ids[0]]);
    });

    it('hands out a page at a time', async () => {
      const first = await list(`?from=2025-01-01&to=2025-12-31&limit=2`);
      expect(first.entries.map((e) => e.id)).toEqual([ids[2], ids[1]]);
      const rest = await list(`?from=2025-01-01&to=2025-12-31&limit=2&cursor=${first.nextCursor}`);
      expect(rest.entries.map((e) => e.id)).toEqual([ids[0]]);
      expect(rest.nextCursor).toBeNull();
    });
  });

  describe('editing the details', () => {
    it('changes them and records only what moved', async () => {
      const entry = await add();
      const sam = await h.signedIn('sam');
      const seq = await h.lastSeq();
      const res = await sam.patch(`/api/v1/entries/${entry.id}`, {
        description: 'Deck screws',
        payee: 'Bunnings',
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().entry.description).toBe('Deck screws');
      const [event] = await h.eventsSince(seq);
      expect(event).toMatchObject({ action: 'entry.details_edited', entity_id: entry.id });
      expect(event!.diff).toEqual({
        before: { description: '' },
        after: { description: 'Deck screws' },
      });
    });

    it('records nothing when nothing changes', async () => {
      const entry = await add();
      const sam = await h.signedIn('sam');
      const seq = await h.lastSeq();
      await sam.patch(`/api/v1/entries/${entry.id}`, { payee: 'Bunnings' });
      expect(await h.lastSeq()).toBe(seq);
    });

    it.each([{ amountCents: 5 }, { entryDate: '2026-01-02' }, { accountId: 'x' }])(
      'will not change the money: %o',
      async (change) => {
        const entry = await add();
        const res = await (await h.signedIn('sam')).patch(`/api/v1/entries/${entry.id}`, change);
        expect(res.statusCode).toBe(400);
      },
    );

    it('answers 404 for an entry that is not there', async () => {
      const res = await (await h.signedIn('sam')).patch(`/api/v1/entries/${loan}`, { payee: 'x' });
      expect(res.statusCode).toBe(404);
    });
  });

  describe('reversing', () => {
    const reverse = async (id: string, body: object = {}) =>
      (await h.signedIn('alex')).post(`/api/v1/entries/${id}/reverse`, body);

    it('adds the opposite entry on the same day, with the same split', async () => {
      const entry = await add();
      const res = await reverse(entry.id, { reason: 'Entered twice' });
      expect(res.statusCode).toBe(201);
      const reversal: Entry = res.json().entry;
      expect(reversal).toMatchObject({
        kind: 'reversal',
        amountCents: 10_000,
        entryDate: entry.entryDate,
        description: 'Entered twice',
        reversesEntryId: entry.id,
      });
      expect(shares(reversal)).toEqual(shares(entry));
      expect((await find(entry.id)).reversedByEntryId).toBe(reversal.id);
    });

    it('shows in the history of the original', async () => {
      const entry = await add();
      const reversal = (await reverse(entry.id)).json().entry;
      const history = await (await h.signedIn('sam')).get(`/api/v1/history/entry/${entry.id}`);
      expect(history.json().events.map((e: { action: string }) => e.action)).toEqual([
        'entry.reversed',
        'entry.created',
      ]);
      expect(history.json().events[0].entity.id).toBe(reversal.id);
    });

    it('happens only once, and a reversal cannot be reversed', async () => {
      const entry = await add();
      const reversal = (await reverse(entry.id)).json().entry;
      const again = await reverse(entry.id);
      expect(again.statusCode).toBe(409);
      expect(again.json()).toMatchObject({ error: 'already_reversed' });
      const undo = await reverse(reversal.id);
      expect(undo.statusCode).toBe(409);
      expect(undo.json()).toMatchObject({ error: 'is_reversal' });
    });

    it('survives two people reversing at once', async () => {
      const entry = await add();
      const results = await Promise.all([reverse(entry.id), reverse(entry.id)]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    });
  });

  describe('correcting', () => {
    const correct = async (id: string, over: object) =>
      (await h.signedIn('alex')).post(`/api/v1/entries/${id}/correct`, expense(over));

    it('reverses the old entry and adds the right one, linked', async () => {
      const entry = await add();
      const alex = await h.signedIn('alex');
      const seq = await h.lastSeq();
      const res = await alex.post(
        `/api/v1/entries/${entry.id}/correct`,
        expense({ amountCents: 12_000 }),
      );
      expect(res.statusCode).toBe(201);
      const { reversal, entry: replacement } = res.json();
      expect(reversal).toMatchObject({ reversesEntryId: entry.id, amountCents: 10_000 });
      expect(replacement).toMatchObject({ replacesEntryId: entry.id, amountCents: -12_000 });
      const events = await h.eventsSince(seq);
      expect(await find(entry.id)).toMatchObject({
        reversedByEntryId: reversal.id,
        replacedByEntryId: replacement.id,
      });
      expect(events.map((e) => [e.action, e.scope_id])).toEqual([
        ['entry.reversed', entry.id],
        ['entry.corrected', entry.id],
      ]);
      expect(events[1]!.diff.before.amount_cents).toBe(-10_000);
      expect(events[1]!.diff.after.amount_cents).toBe(-12_000);
    });

    it('shares the right amount the way the old one was shared', async () => {
      const entry = await add({
        splits: [
          { userId: people.sam, shareCents: 7_500 },
          { userId: people.jordan, shareCents: 2_500 },
        ],
      });
      const res = await correct(entry.id, { amountCents: 20_000 });
      expect(shares(res.json().entry)).toEqual({
        [people.sam]: 15_000,
        [people.jordan]: 5_000,
      });
    });

    it('changes nothing when the replacement is refused', async () => {
      const entry = await add();
      const res = await correct(entry.id, { accountId: loan });
      expect(res.statusCode).toBe(400);
      expect((await find(entry.id)).reversedByEntryId).toBeNull();
    });

    it('can keep an account that has since been archived', async () => {
      const old = await h.account('Soon closed', 'transaction');
      const entry = await add({ accountId: old });
      await (await h.signedIn('alex')).patch(`/api/v1/accounts/${old}`, { archived: true });
      expect((await correct(entry.id, { accountId: old, amountCents: 1 })).statusCode).toBe(201);
    });

    it('refuses an entry already reversed', async () => {
      const entry = await add();
      await (await h.signedIn('alex')).post(`/api/v1/entries/${entry.id}/reverse`, {});
      expect((await correct(entry.id, {})).statusCode).toBe(409);
    });
  });

  describe('what the database itself refuses', () => {
    let id: string;
    beforeAll(async () => {
      id = (await add()).id;
    });

    it('does not let the app change money or delete', async () => {
      await expect(t.sql`UPDATE financial_entries SET amount_cents = -1`).rejects.toThrow(
        /permission denied/,
      );
      await expect(t.sql`DELETE FROM financial_entries`).rejects.toThrow(/permission denied/);
      await expect(t.sql`UPDATE entry_splits SET share_cents = 1`).rejects.toThrow(
        /permission denied/,
      );
      await expect(t.sql`DELETE FROM entry_splits`).rejects.toThrow(/permission denied/);
    });

    it.each([
      'amount_cents = -1',
      "entry_date = '2020-01-01'",
      "kind = 'income', amount_cents = 1",
      'paid_by_user_id = created_by',
    ])('stops even a superuser setting %s', async (change) => {
      await expect(
        t.superuser.unsafe(`UPDATE financial_entries SET ${change} WHERE id = '${id}'`),
      ).rejects.toThrow(/cannot be changed/);
    });

    it('stops even a superuser deleting or emptying the ledger', async () => {
      await expect(t.superuser`DELETE FROM financial_entries WHERE id = ${id}`).rejects.toThrow(
        /cannot be deleted/,
      );
      await expect(t.superuser`DELETE FROM entry_splits`).rejects.toThrow(/cannot be/);
      await expect(t.superuser`TRUNCATE financial_entries CASCADE`).rejects.toThrow(/cannot be/);
    });

    it('rejects shares that do not add up to the entry', async () => {
      await expect(
        t.sql`INSERT INTO financial_entries (entry_date, account_id, amount_cents, kind)
              VALUES ('2026-01-01', ${everyday}, -100, 'expense')`,
      ).rejects.toThrow(/shares/);
      const [outsider] = await t.superuser<{ id: string }[]>`
        INSERT INTO users (username, display_name, password_hash)
        VALUES ('late', 'Late', '$argon2id$x') RETURNING id`;
      await expect(
        t.sql`INSERT INTO entry_splits (entry_id, user_id, share_cents)
              VALUES (${id}, ${outsider!.id}, 1)`,
      ).rejects.toThrow(/shares/);
    });

    it('rejects a “reversal” that does not undo its entry', async () => {
      await expect(
        t.sql`INSERT INTO financial_entries
                (entry_date, account_id, amount_cents, kind, reverses_entry_id)
              VALUES ('2026-11-10', ${everyday}, 1, 'reversal', ${id})`,
      ).rejects.toThrow(/reversal/);
    });
  });
});
