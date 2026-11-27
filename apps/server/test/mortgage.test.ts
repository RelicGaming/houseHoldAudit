import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moneyHelpers, type Name } from './helpers/money.js';
import { startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

interface Movement {
  id: string;
  entryDate: string;
  accountId: string;
  amountCents: number;
  kind: string;
  transferGroupId: string | null;
  principalCents: number | null;
  interestCents: number | null;
  paidByUserId: string | null;
  financialEntryId: string | null;
  reversesEntryId: string | null;
  replacesEntryId: string | null;
  reversedByEntryId: string | null;
  replacedByEntryId: string | null;
  description: string;
}

describe.skipIf(!hasTestDb)('mortgage and offset', () => {
  let t: TestApp;
  const h = moneyHelpers(() => t);
  let people: Record<Name, string>;
  let offset: string;
  let loan: string;
  let everyday: string;

  beforeAll(async () => {
    t = await startTestApp();
    people = await h.ids();
    offset = await h.account('Offset', 'offset');
    loan = await h.account('Home loan', 'loan');
    everyday = await h.account('Everyday', 'transaction');
  });
  afterAll(async () => {
    await t?.close();
  });

  const post = async (url: string, body: object) => (await h.signedIn('sam')).post(url, body);
  const created = async (url: string, body: object) => {
    const res = await post(url, body);
    expect(`${res.statusCode} ${res.statusCode === 201 ? '' : res.body}`).toBe('201 ');
    return res.json();
  };
  const movements = async (query = '?limit=200'): Promise<Movement[]> => {
    const res = await (await h.signedIn('jordan')).get(`/api/v1/mortgage-offset-entries${query}`);
    expect(res.statusCode).toBe(200);
    return res.json().entries;
  };
  const find = async (id: string) => (await movements()).find((m) => m.id === id)!;

  const move = (over: object) => ({
    entryDate: '2026-11-05',
    accountId: offset,
    kind: 'offset_deposit',
    amountCents: 300_000,
    ...over,
  });
  const record = async (over: object = {}): Promise<Movement[]> =>
    (await created('/api/v1/mortgage-offset-entries', move(over))).entries;
  const repayment = (over: object = {}) => ({
    entryDate: '2026-11-06',
    loanAccountId: loan,
    fromAccountId: offset,
    amountCents: 320_000,
    ...over,
  });
  const repay = async (over: object = {}): Promise<Movement[]> =>
    (await created('/api/v1/mortgage/repayments', repayment(over))).entries;

  describe('single movements', () => {
    it('records a deposit into the offset and who made it', async () => {
      const seq = await h.lastSeq();
      const [row] = await record({ paidByUserId: people.sam, description: 'Pay day' });
      expect(row).toMatchObject({
        accountId: offset,
        amountCents: 300_000,
        kind: 'offset_deposit',
        paidByUserId: people.sam,
        transferGroupId: null,
      });
      const events = (await h.eventsSince(seq)).filter((e) => e.action !== 'auth.login');
      expect(events.map((e) => [e.action, e.entity_id])).toEqual([
        ['mortgage_entry.created', row!.id],
      ]);
      expect(events[0]!.diff.after).toMatchObject({ amount_cents: 300_000 });
    });

    it.each([
      ['a withdrawal from the offset', 'offset_withdrawal', () => offset, -300_000],
      ['interest on the loan', 'interest', () => loan, 300_000],
      ['a fee on the loan', 'fee', () => loan, 300_000],
      ['a fee from the offset', 'fee', () => offset, -300_000],
      ['a redraw from the loan', 'redraw', () => loan, 300_000],
    ])('signs %s from the account’s point of view', async (_label, kind, account, amount) => {
      const [row] = await record({ kind, accountId: account() });
      expect(row).toMatchObject({ amountCents: amount, kind });
    });

    it('puts a redraw into the offset as two linked rows', async () => {
      const rows = await record({ kind: 'redraw', accountId: loan, intoAccountId: offset });
      expect(rows.map((r) => [r.accountId, r.amountCents])).toEqual([
        [loan, 300_000],
        [offset, 300_000],
      ]);
      expect(rows[0]!.transferGroupId).toEqual(expect.any(String));
      expect(rows[1]!.transferGroupId).toBe(rows[0]!.transferGroupId);
    });

    it.each([
      ['a deposit into the loan', () => ({ accountId: loan }), 'wrong_account'],
      ['interest on the offset', () => ({ kind: 'interest' }), 'wrong_account'],
      ['an everyday account', () => ({ accountId: everyday }), 'wrong_account'],
      [
        'a redraw into the loan',
        () => ({ kind: 'redraw', accountId: loan, intoAccountId: loan }),
        'wrong_account',
      ],
      [
        'a depositor on interest',
        () => ({ kind: 'interest', accountId: loan, paidByUserId: people.sam }),
        'no_payer_here',
      ],
      ['a depositor who is nobody', () => ({ paidByUserId: loan }), 'unknown_payer'],
      ['no amount', () => ({ amountCents: 0 }), undefined],
      ['a kind that is not typed in', () => ({ kind: 'repayment' }), undefined],
    ])('refuses %s', async (_label, over, code) => {
      const res = await post('/api/v1/mortgage-offset-entries', move(over()));
      expect(res.statusCode).toBe(400);
      if (code) expect(res.json()).toMatchObject({ error: code });
    });

    it('lets the description be edited, and nothing else', async () => {
      const [row] = await record();
      const sam = await h.signedIn('sam');
      const seq = await h.lastSeq();
      const res = await sam.patch(`/api/v1/mortgage-offset-entries/${row!.id}`, {
        description: 'Bonus',
      });
      expect(res.json().entry.description).toBe('Bonus');
      expect((await h.eventsSince(seq))[0]).toMatchObject({
        action: 'mortgage_entry.details_edited',
      });
      const money = await sam.patch(`/api/v1/mortgage-offset-entries/${row!.id}`, {
        amountCents: 1,
      });
      expect(money.statusCode).toBe(400);
    });
  });

  describe('repayments', () => {
    it('takes one out of the offset as two linked rows', async () => {
      const [fromOffset, onLoan] = await repay({ principalCents: 120_000, interestCents: 200_000 });
      expect(fromOffset).toMatchObject({
        accountId: offset,
        amountCents: -320_000,
        kind: 'repayment',
        principalCents: null,
      });
      expect(onLoan).toMatchObject({
        accountId: loan,
        amountCents: -320_000,
        kind: 'repayment',
        principalCents: 120_000,
        interestCents: 200_000,
        transferGroupId: fromOffset!.transferGroupId,
      });
    });

    it('records one paid straight from someone’s own money', async () => {
      const rows = await repay({ fromAccountId: null, paidByUserId: people.alex, extra: true });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        accountId: loan,
        kind: 'extra_repayment',
        paidByUserId: people.alex,
      });
    });

    it.each([
      [
        'a split that does not add up',
        () => ({ principalCents: 1, interestCents: 2 }),
        'bad_split',
      ],
      [
        'paying into something that is not a loan',
        () => ({ loanAccountId: offset }),
        'wrong_account',
      ],
      ['paying from the everyday account', () => ({ fromAccountId: everyday }), 'wrong_account'],
      ['a person as well as the offset', () => ({ paidByUserId: people.sam }), 'no_payer_here'],
    ])('refuses %s', async (_label, over, code) => {
      const res = await post('/api/v1/mortgage/repayments', repayment(over()));
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: code });
    });
  });

  describe('reversing and correcting', () => {
    it('reverses both legs of a repayment, from either one', async () => {
      const [fromOffset, onLoan] = await repay();
      const { entries } = await created(`/api/v1/mortgage-offset-entries/${onLoan!.id}/reverse`, {
        reason: 'Bounced',
      });
      expect(
        (entries as Movement[]).map((e) => [e.kind, e.amountCents, e.reversesEntryId]),
      ).toEqual([
        ['reversal', 320_000, fromOffset!.id],
        ['reversal', 320_000, onLoan!.id],
      ]);
      expect((await find(fromOffset!.id)).reversedByEntryId).toBe(entries[0].id);
    });

    it('happens only once, and a reversal cannot be reversed', async () => {
      const [row] = await record();
      const url = (id: string) => `/api/v1/mortgage-offset-entries/${id}/reverse`;
      const { entries } = await created(url(row!.id), {});
      expect((await post(url(row!.id), {})).json()).toMatchObject({ error: 'already_reversed' });
      expect((await post(url(entries[0].id), {})).json()).toMatchObject({ error: 'is_reversal' });
      expect((await post(url(people.sam), {})).statusCode).toBe(404);
    });

    it('corrects a repayment by reversing and writing both legs again', async () => {
      const [fromOffset, onLoan] = await repay();
      const { reversals, entries } = await created(
        `/api/v1/mortgage-offset-entries/${fromOffset!.id}/correct`,
        { entryDate: '2026-11-07', amountCents: 330_000 },
      );
      expect(reversals).toHaveLength(2);
      expect(
        (entries as Movement[]).map((e) => [
          e.accountId,
          e.amountCents,
          e.entryDate,
          e.replacesEntryId,
        ]),
      ).toEqual([
        [offset, -330_000, '2026-11-07', fromOffset!.id],
        [loan, -330_000, '2026-11-07', onLoan!.id],
      ]);
    });

    it('refuses a correction whose principal and interest do not add up', async () => {
      const [fromOffset] = await repay();
      const res = await post(`/api/v1/mortgage-offset-entries/${fromOffset!.id}/correct`, {
        entryDate: '2026-11-07',
        amountCents: 330_000,
        principalCents: 1,
        interestCents: 2,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: 'bad_split' });
    });

    it('changes nothing when the replacement is refused', async () => {
      const [row] = await record({ kind: 'interest', accountId: loan });
      const res = await post(`/api/v1/mortgage-offset-entries/${row!.id}/correct`, {
        entryDate: '2026-11-07',
        amountCents: 5,
        paidByUserId: people.sam,
      });
      expect(res.statusCode).toBe(400);
      expect((await find(row!.id)).reversedByEntryId).toBeNull();
    });
  });

  describe('spending from the offset (the bridge)', () => {
    const spend = (over: object = {}) => ({
      entryDate: '2026-11-08',
      accountId: offset,
      kind: 'expense',
      amountCents: 4_500,
      payee: 'Urban Utilities',
      ...over,
    });
    const bridgeOf = async (entryId: string) =>
      (await movements()).filter((m) => m.financialEntryId === entryId);
    const expense = async (over: object = {}) =>
      (await created('/api/v1/entries', spend(over))).entry as { id: string };

    it('writes the matching offset withdrawal and logs it with the expense', async () => {
      const sam = await h.signedIn('sam');
      const seq = await h.lastSeq();
      const { entry } = (await sam.post('/api/v1/entries', spend())).json();
      const [row, ...others] = await bridgeOf(entry.id);
      expect(others).toEqual([]);
      expect(row).toMatchObject({
        accountId: offset,
        amountCents: -4_500,
        kind: 'offset_withdrawal',
        entryDate: '2026-11-08',
        paidByUserId: null,
      });
      const events = (await h.eventsSince(seq)).filter((e) => e.action !== 'auth.login');
      expect(events.map((e) => [e.action, e.scope_id])).toContainEqual([
        'mortgage_entry.created',
        entry.id,
      ]);
    });

    it('writes a deposit for a refund into the offset', async () => {
      const { id } = await expense({ kind: 'refund' });
      expect((await bridgeOf(id))[0]).toMatchObject({
        kind: 'offset_deposit',
        amountCents: 4_500,
      });
    });

    it('does not take a payer: the offset is the household’s money', async () => {
      const res = await post('/api/v1/entries', spend({ paidByUserId: people.sam }));
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: 'no_payer_here' });
    });

    it('is reversed along with its expense, never on its own', async () => {
      const { id } = await expense();
      const [row] = await bridgeOf(id);
      const direct = await post(`/api/v1/mortgage-offset-entries/${row!.id}/reverse`, {});
      expect(direct.statusCode).toBe(409);
      expect(direct.json()).toMatchObject({ error: 'from_an_expense' });

      const { entry: reversal } = await created(`/api/v1/entries/${id}/reverse`, {});
      expect((await bridgeOf(reversal.id))[0]).toMatchObject({
        kind: 'reversal',
        amountCents: 4_500,
        reversesEntryId: row!.id,
      });
    });

    it('follows a correction of the amount', async () => {
      const { id } = await expense();
      const [old] = await bridgeOf(id);
      const { reversal, entry } = await created(
        `/api/v1/entries/${id}/correct`,
        spend({ amountCents: 5_000 }),
      );
      expect((await bridgeOf(reversal.id))[0]).toMatchObject({ reversesEntryId: old!.id });
      expect((await bridgeOf(entry.id))[0]).toMatchObject({
        amountCents: -5_000,
        replacesEntryId: old!.id,
      });
    });

    it('goes away when a correction moves the expense off the offset', async () => {
      const { id } = await expense();
      const { reversal, entry } = await created(
        `/api/v1/entries/${id}/correct`,
        spend({ accountId: everyday }),
      );
      expect(await bridgeOf(reversal.id)).toHaveLength(1);
      expect(await bridgeOf(entry.id)).toEqual([]);
    });

    it('appears when a correction moves an expense onto the offset', async () => {
      const { id } = await expense({ accountId: everyday });
      const { entry } = await created(`/api/v1/entries/${id}/correct`, spend());
      expect((await bridgeOf(entry.id))[0]).toMatchObject({
        amountCents: -4_500,
        replacesEntryId: null,
      });
    });
  });

  describe('what the database itself refuses', () => {
    let id: string;
    beforeAll(async () => {
      id = (await record())[0]!.id;
    });
    const insert = (account: string, amount: number, kind: string) =>
      t.sql`INSERT INTO mortgage_offset_entries (entry_date, account_id, amount_cents, kind)
            VALUES ('2026-11-05', ${account}, ${amount}, ${kind})`;

    it('does not let the app change money or delete', async () => {
      await expect(t.sql`UPDATE mortgage_offset_entries SET amount_cents = 1`).rejects.toThrow(
        /permission denied/,
      );
      await expect(t.sql`DELETE FROM mortgage_offset_entries`).rejects.toThrow(/permission denied/);
    });

    it('stops even a superuser changing or deleting', async () => {
      await expect(
        t.superuser`UPDATE mortgage_offset_entries SET amount_cents = 1 WHERE id = ${id}`,
      ).rejects.toThrow(/cannot be changed/);
      await expect(
        t.superuser`DELETE FROM mortgage_offset_entries WHERE id = ${id}`,
      ).rejects.toThrow(/cannot be deleted/);
      await expect(t.superuser`TRUNCATE mortgage_offset_entries`).rejects.toThrow(/cannot be/);
    });

    it.each([
      ['an everyday account', () => everyday, -1, 'fee'],
      ['a deposit that takes money out', () => offset, -1, 'offset_deposit'],
      ['interest on the offset', () => offset, 1, 'interest'],
      ['a repayment that raises the loan', () => loan, 1, 'repayment'],
    ])('rejects %s', async (_label, account, amount, kind) => {
      await expect(insert(account(), amount, kind)).rejects.toThrow(/does not fit/);
    });

    it('rejects an offset expense with no matching withdrawal', async () => {
      await expect(
        t.sql`INSERT INTO financial_entries (entry_date, account_id, amount_cents, kind)
              VALUES ('2026-11-05', ${offset}, 100, 'income')`,
      ).rejects.toThrow(/offset/);
    });
  });
});
