import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, todayIn } from '@hha/shared';
import { runBillSchedule } from '../src/bills/schedule.js';
import { moneyHelpers, type Name } from './helpers/money.js';
import { startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

interface Instance {
  id: string;
  billId: string;
  name: string;
  dueDate: string;
  amountDueCents: number;
  paidCents: number;
  status: 'upcoming' | 'part_paid' | 'paid' | 'skipped';
  skipReason: string | null;
  overdue: boolean;
  dueSoon: boolean;
}

describe.skipIf(!hasTestDb)('bills', () => {
  let t: TestApp;
  const h = moneyHelpers(() => t);
  let people: Record<Name, string>;
  let everyday: string;
  let offset: string;
  let loan: string;
  let water: string;
  const today = todayIn('Australia/Brisbane');

  beforeAll(async () => {
    t = await startTestApp();
    people = await h.ids();
    everyday = await h.account('Everyday', 'transaction');
    offset = await h.account('Offset', 'offset');
    loan = await h.account('Loan', 'loan');
    const res = await (await h.signedIn('sam')).get('/api/v1/categories');
    water = res.json().categories.find((c: { name: string }) => c.name === 'Water').id;
  });
  afterAll(async () => {
    await t?.close();
  });

  const bill = (over: object = {}) => ({
    name: 'Water rates',
    payee: 'Urban Utilities',
    categoryId: water,
    defaultAccountId: everyday,
    frequency: 'one_off',
    anchorDate: addDays(today, 3),
    expectedAmountCents: 30_000,
    ...over,
  });
  const sam = () => h.signedIn('sam');
  const create = async (over: object = {}): Promise<string> => {
    const res = await (await sam()).post('/api/v1/bills', bill(over));
    expect(`${res.statusCode} ${res.statusCode === 201 ? '' : res.body}`).toBe('201 ');
    return res.json().bill.id;
  };
  const instances = async (billId: string, query = ''): Promise<Instance[]> => {
    const res = await (await sam()).get(`/api/v1/bill-instances${query}`);
    expect(res.statusCode).toBe(200);
    return res.json().instances.filter((i: Instance) => i.billId === billId);
  };
  const first = async (over: object = {}): Promise<Instance> =>
    (await instances(await create(over)))[0]!;
  const reload = async (instance: Instance) =>
    (await instances(instance.billId)).find((i) => i.id === instance.id)!;
  const payment = (over: object = {}) => ({
    entryDate: today,
    accountId: everyday,
    amountCents: 30_000,
    ...over,
  });
  const pay = async (instance: Instance, over: object = {}) =>
    (await sam()).post(`/api/v1/bill-instances/${instance.id}/pay`, payment(over));
  const actionsSince = async (seq: number) =>
    (await h.eventsSince(seq)).map((e) => e.action).filter((a) => a !== 'auth.login');

  describe('setting one up', () => {
    it('records the bill and the dates it will fall due', async () => {
      const s = await sam();
      const seq = await h.lastSeq();
      const res = await s.post('/api/v1/bills', bill({ frequency: 'monthly', anchorDate: today }));
      expect(res.statusCode).toBe(201);
      expect(res.json().bill).toMatchObject({
        name: 'Water rates',
        active: true,
        remindDaysBefore: 7,
        splitMode: 'household_default',
      });
      expect(await actionsSince(seq)).toEqual(['bill.created', 'system.bill_instances_generated']);
      const dates = (await instances(res.json().bill.id)).map((i) => i.dueDate);
      expect(dates[0]).toBe(today);
      expect(dates.length).toBeGreaterThanOrEqual(2);
    });

    it.each([
      ['an amount of nothing', () => ({ expectedAmountCents: 0 })],
      ['an unknown frequency', () => ({ frequency: 'daily' })],
      ['a loan as the account', () => ({ defaultAccountId: loan })],
      ['a category that is not there', () => ({ categoryId: loan })],
      [
        'custom shares that do not reach 100 %',
        () => ({
          splitMode: 'custom',
          customSplitBps: { [people.sam]: 9_000 },
        }),
      ],
      [
        'custom shares for nobody',
        () => ({
          splitMode: 'custom',
          customSplitBps: { [loan]: 10_000 },
        }),
      ],
      ['custom splitting without shares', () => ({ splitMode: 'custom' })],
    ])('refuses %s', async (_label, over) => {
      expect((await (await sam()).post('/api/v1/bills', bill(over()))).statusCode).toBe(400);
    });
  });

  describe('the daily schedule', () => {
    it('adds what has come into view, once, as the system', async () => {
      const id = await create({ frequency: 'monthly', anchorDate: today });
      const before = (await instances(id)).length;
      const seq = await h.lastSeq();
      await runBillSchedule(t.db, today);
      expect(await h.lastSeq()).toBe(seq);

      await runBillSchedule(t.db, addDays(today, 90));
      expect((await instances(id)).length).toBeGreaterThan(before);
      const [event] = await h.eventsSince(seq);
      expect(event!.action).toBe('system.bill_instances_generated');
      expect(JSON.parse(event!.canonical).actor).toEqual({ id: null, username: 'system' });
      const again = await h.lastSeq();
      await runBillSchedule(t.db, addDays(today, 90));
      expect(await h.lastSeq()).toBe(again);
    });

    it('leaves switched-off bills alone', async () => {
      const id = await create({ frequency: 'weekly', anchorDate: today });
      await (await sam()).patch(`/api/v1/bills/${id}`, { active: false });
      const count = async () => {
        const [row] = await t.sql<{ n: number }[]>`
          SELECT count(*)::int AS n FROM bill_instances WHERE bill_id = ${id}`;
        return row!.n;
      };
      const before = await count();
      await runBillSchedule(t.db, addDays(today, 200));
      expect(await count()).toBe(before);
    });
  });

  describe('the list', () => {
    it('flags what is overdue and what is due soon', async () => {
      const late = await first({ anchorDate: addDays(today, -2) });
      const soon = await first({ anchorDate: addDays(today, 3) });
      const later = await first({ anchorDate: addDays(today, 30) });
      expect(late).toMatchObject({ overdue: true, dueSoon: false, name: 'Water rates' });
      expect(soon).toMatchObject({ overdue: false, dueSoon: true, paidCents: 0 });
      expect(later).toMatchObject({ overdue: false, dueSoon: false });
    });

    it('can show only what is still open, or only what is paid', async () => {
      const instance = await first();
      expect(await instances(instance.billId, '?status=paid')).toEqual([]);
      await pay(instance);
      expect(await instances(instance.billId, '?status=open')).toEqual([]);
      expect(await instances(instance.billId, '?status=paid')).toHaveLength(1);
    });

    it('keeps overdue bills in view after one is switched off, but not future ones', async () => {
      const id = await create({ frequency: 'weekly', anchorDate: addDays(today, -7) });
      await (await sam()).patch(`/api/v1/bills/${id}`, { active: false });
      const left = await instances(id);
      expect(left.map((i) => i.dueDate)).toEqual([addDays(today, -7)]);
    });
  });

  describe('paying', () => {
    it('adds the payment to the ledger and marks the bill paid', async () => {
      const instance = await first();
      const s = await sam();
      const seq = await h.lastSeq();
      const res = await s.post(`/api/v1/bill-instances/${instance.id}/pay`, payment());
      expect(res.statusCode).toBe(201);
      expect(res.json().entry).toMatchObject({
        kind: 'bill_payment',
        amountCents: -30_000,
        payee: 'Urban Utilities',
        categoryId: water,
        billInstanceId: instance.id,
      });
      expect(res.json().entry.splits).toHaveLength(3);
      expect(await actionsSince(seq)).toEqual(['entry.created', 'bill_instance.paid']);
      expect(await reload(instance)).toMatchObject({ status: 'paid', paidCents: 30_000 });
    });

    it('can be done in parts, and not beyond', async () => {
      const instance = await first();
      await pay(instance, { amountCents: 10_000 });
      expect(await reload(instance)).toMatchObject({ status: 'part_paid', paidCents: 10_000 });
      await pay(instance, { amountCents: 20_000 });
      expect((await reload(instance)).status).toBe('paid');
      const more = await pay(instance);
      expect(more.statusCode).toBe(409);
      expect(more.json()).toMatchObject({ error: 'already_paid' });
    });

    it('takes only one of two people paying at once', async () => {
      const instance = await first();
      const results = await Promise.all([pay(instance), pay(instance)]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    });

    it('writes the offset withdrawal when paid from the offset', async () => {
      const instance = await first();
      const { entry } = (await pay(instance, { accountId: offset })).json();
      const rows = await t.sql`SELECT amount_cents::int AS cents FROM mortgage_offset_entries
                                WHERE financial_entry_id = ${entry.id}`;
      expect(rows).toEqual([{ cents: -30_000 }]);
    });

    it.each([
      ['household', {}, () => ({ [people.alex]: 10_000, [people.sam]: 10_000 })],
      [
        'its own custom shares',
        () => ({
          splitMode: 'custom',
          customSplitBps: { [people.alex]: 7_500, [people.sam]: 2_500 },
        }),
        () => ({ [people.alex]: 22_500, [people.sam]: 7_500 }),
      ],
    ])('splits by %s', async (_label, over, expected) => {
      const instance = await first(typeof over === 'function' ? over() : over);
      const { entry } = (await pay(instance)).json();
      const shares = Object.fromEntries(
        entry.splits.map((s: { userId: string; shareCents: number }) => [s.userId, s.shareCents]),
      );
      expect(shares).toMatchObject(expected());
    });

    it('reopens the bill when the payment is reversed', async () => {
      const instance = await first();
      const { entry } = (await pay(instance)).json();
      const s = await sam();
      const seq = await h.lastSeq();
      await s.post(`/api/v1/entries/${entry.id}/reverse`, {});
      expect(await actionsSince(seq)).toEqual(['entry.reversed', 'bill_instance.payment_reversed']);
      expect(await reload(instance)).toMatchObject({ status: 'upcoming', paidCents: 0 });
    });

    it('follows a corrected payment', async () => {
      const instance = await first();
      const { entry } = (await pay(instance)).json();
      const res = await (
        await sam()
      ).post(`/api/v1/entries/${entry.id}/correct`, {
        entryDate: today,
        accountId: everyday,
        kind: 'expense',
        amountCents: 25_000,
      });
      expect(res.json().entry).toMatchObject({ kind: 'bill_payment' });
      expect(await reload(instance)).toMatchObject({ status: 'part_paid', paidCents: 25_000 });
    });
  });

  describe('skipping and changing an instance', () => {
    const skip = async (instance: Instance, body: object = { reason: 'Waived this quarter' }) =>
      (await sam()).post(`/api/v1/bill-instances/${instance.id}/skip`, body);

    it('skips with a reason', async () => {
      const instance = await first();
      const res = await skip(instance);
      expect(res.statusCode).toBe(200);
      expect(await reload(instance)).toMatchObject({
        status: 'skipped',
        skipReason: 'Waived this quarter',
        overdue: false,
      });
    });

    it('wants a reason, and will not skip money already paid', async () => {
      const instance = await first();
      expect((await skip(instance, {})).statusCode).toBe(400);
      await pay(instance, { amountCents: 1 });
      expect((await skip(instance)).statusCode).toBe(409);
    });

    it('can still pay a skipped one, in case skipping was the mistake', async () => {
      const instance = await first();
      await skip(instance);
      expect((await pay(instance)).statusCode).toBe(201);
      expect(await reload(instance)).toMatchObject({ status: 'paid', skipReason: null });
    });

    it('changes the amount due for one date', async () => {
      const instance = await first();
      const s = await sam();
      const seq = await h.lastSeq();
      const res = await s.patch(`/api/v1/bill-instances/${instance.id}`, {
        amountDueCents: 34_567,
      });
      expect(res.statusCode).toBe(200);
      const [event] = await h.eventsSince(seq);
      expect(event).toMatchObject({ action: 'bill_instance.amount_changed' });
      expect(event!.diff).toEqual({
        before: { amount_due_cents: 30_000 },
        after: { amount_due_cents: 34_567 },
      });
    });
  });

  describe('changing the bill', () => {
    it('moves untouched future dates to a new amount, leaving hand-set ones', async () => {
      const id = await create({ frequency: 'weekly', anchorDate: addDays(today, -7) });
      const [past, next, after] = await instances(id);
      const s = await sam();
      await s.patch(`/api/v1/bill-instances/${after!.id}`, { amountDueCents: 99 });
      await s.patch(`/api/v1/bills/${id}`, { expectedAmountCents: 31_000 });
      const amounts = Object.fromEntries(
        (await instances(id)).map((i) => [i.id, i.amountDueCents]),
      );
      expect(amounts[past!.id]).toBe(30_000);
      expect(amounts[next!.id]).toBe(31_000);
      expect(amounts[after!.id]).toBe(99);
    });

    it('records switching it off', async () => {
      const id = await create();
      const s = await sam();
      const seq = await h.lastSeq();
      await s.patch(`/api/v1/bills/${id}`, { active: false });
      expect(await actionsSince(seq)).toEqual(['bill.deactivated']);
    });

    it('does not change when it falls due; a new bill does that', async () => {
      const id = await create();
      const res = await (await sam()).patch(`/api/v1/bills/${id}`, { frequency: 'weekly' });
      expect(res.statusCode).toBe(400);
    });
  });

  it('is never deleted by the app', async () => {
    await expect(t.sql`DELETE FROM bills`).rejects.toThrow(/permission denied/);
    await expect(t.sql`DELETE FROM bill_instances`).rejects.toThrow(/permission denied/);
    await expect(t.sql`UPDATE financial_entries SET bill_instance_id = NULL`).rejects.toThrow(
      /permission denied/,
    );
  });
});
