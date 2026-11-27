import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addDays, daysInMonth, estimateInterest, todayIn } from '@hha/shared';
import { moneyHelpers, type Name } from './helpers/money.js';
import { startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

describe.skipIf(!hasTestDb)('loans, statements and the mortgage summary', () => {
  let t: TestApp;
  const h = moneyHelpers(() => t);
  let people: Record<Name, string>;
  let loanAccount: string;
  let offset: string;
  let everyday: string;
  let outside: string;
  const today = todayIn('Australia/Brisbane');

  beforeAll(async () => {
    t = await startTestApp();
    people = await h.ids();
    loanAccount = await h.account('Home loan', 'loan', {
      openingBalanceCents: 50_000_000,
      openingDate: '2026-01-01',
    });
    offset = await h.account('Offset', 'offset', {
      openingBalanceCents: 8_000_000,
      openingDate: '2026-01-01',
    });
    everyday = await h.account('Everyday', 'transaction', { openingBalanceCents: 100_000 });
    outside = await h.account('Outside', 'personal_external', { ownerUserId: people.sam });
  });
  afterAll(async () => {
    await t?.close();
  });

  const admin = () => h.signedIn('alex');
  const sam = () => h.signedIn('sam');
  const settings = (over: object = {}) => ({
    accountId: loanAccount,
    lender: 'Big Bank',
    originalPrincipalCents: 60_000_000,
    settlementDate: '2024-03-01',
    termMonths: 360,
    repaymentType: 'principal_and_interest',
    repaymentFrequency: 'monthly',
    scheduledRepaymentCents: 320_000,
    ...over,
  });
  const loans = async () =>
    (await (await sam()).get('/api/v1/loans')).json().loans as {
      id: string;
      accountId: string;
      lender: string;
      rates: { effectiveDate: string; rateBps: number }[];
    }[];
  const loanId = async () => {
    const [existing] = await loans();
    if (existing) return existing.id;
    return (await h.create<{ loan: { id: string } }>('/api/v1/loans', settings())).loan.id;
  };
  const addRate = async (effectiveDate: string, rateBps: number, note = '') =>
    (await admin()).post(`/api/v1/loans/${await loanId()}/rates`, {
      effectiveDate,
      rateBps,
      note,
    });

  describe('loan settings', () => {
    it('are added by an admin, once per loan account, and recorded', async () => {
      const a = await admin();
      const seq = await h.lastSeq();
      const res = await a.post('/api/v1/loans', settings());
      expect(res.statusCode).toBe(201);
      expect((await h.eventsSince(seq))[0]).toMatchObject({ action: 'loan.created' });
      const again = await a.post('/api/v1/loans', settings());
      expect(again.statusCode).toBe(409);
      expect((await loans())[0]).toMatchObject({ lender: 'Big Bank', rates: [] });
    });

    it.each([
      ['an account that is not a loan', { accountId: 'offset' }],
      ['no term', { termMonths: 0 }],
      ['an unknown repayment type', { repaymentType: 'balloon' }],
    ])('refuse %s', async (_label, over) => {
      const body = settings(over);
      if (body.accountId === 'offset') body.accountId = offset;
      expect((await (await admin()).post('/api/v1/loans', body)).statusCode).toBe(400);
    });

    it('are for admins to change', async () => {
      const id = await loanId();
      const member = await sam();
      expect((await member.post('/api/v1/loans', settings())).statusCode).toBe(403);
      expect((await member.patch(`/api/v1/loans/${id}`, { lender: 'x' })).statusCode).toBe(403);
      const rate = { effectiveDate: today, rateBps: 1 };
      expect((await member.post(`/api/v1/loans/${id}/rates`, rate)).statusCode).toBe(403);
    });

    it('record only what changed', async () => {
      const id = await loanId();
      const a = await admin();
      const seq = await h.lastSeq();
      await a.patch(`/api/v1/loans/${id}`, { lender: 'Other Bank', termMonths: 360 });
      const [event] = await h.eventsSince(seq);
      expect(event).toMatchObject({ action: 'loan.updated' });
      expect(event!.diff).toEqual({
        before: { lender: 'Big Bank' },
        after: { lender: 'Other Bank' },
      });
    });

    it('keep every rate there has been', async () => {
      await loanId();
      const seq = await h.lastSeq();
      expect((await addRate('2024-03-01', 589)).statusCode).toBe(201);
      await addRate('2025-06-01', 614, 'RBA rise');
      expect((await h.eventsSince(seq)).map((e) => e.action)).toContain('loan.rate_added');
      expect((await loans())[0]!.rates.map((r) => [r.effectiveDate, r.rateBps])).toEqual([
        ['2025-06-01', 614],
        ['2024-03-01', 589],
      ]);
      await expect(t.sql`UPDATE loan_rates SET rate_bps = 1`).rejects.toThrow(/permission denied/);
      await expect(t.superuser`DELETE FROM loan_rates`).rejects.toThrow(/cannot be deleted/);
    });

    it('link an offset to its loan, and nothing else', async () => {
      const id = await loanId();
      const a = await admin();
      const linked = await a.patch(`/api/v1/accounts/${offset}`, { linkedLoanId: id });
      expect(linked.json().account.linkedLoanId).toBe(id);
      const wrong = await a.patch(`/api/v1/accounts/${everyday}`, { linkedLoanId: id });
      expect(wrong.statusCode).toBe(400);
    });
  });

  describe('the mortgage summary', () => {
    const summary = async () => (await (await sam()).get('/api/v1/mortgage/summary')).json();

    it('shows the loan, the offset and what interest is charged on', async () => {
      await loanId();
      await addRate(today, 600);
      await addRate(addDays(today, 10), 700);
      const days = daysInMonth(today);
      const res = await summary();
      expect(res.totals).toEqual({
        loanCents: 50_000_000,
        offsetCents: 8_000_000,
        netCents: 42_000_000,
      });
      expect(res.loans).toHaveLength(1);
      expect(res.loans[0]).toMatchObject({
        accountId: loanAccount,
        balanceCents: 50_000_000,
        offsetCents: 8_000_000,
        netCents: 42_000_000,
        // A rate that starts later is not in force yet.
        rateBps: 600,
        estimatedInterestCents: estimateInterest(42_000_000, 600, days),
        savedByOffsetCents:
          estimateInterest(50_000_000, 600, days) - estimateInterest(42_000_000, 600, days),
      });
    });

    it('follows the movements, up to today', async () => {
      const s = await sam();
      const move = (entryDate: string, kind: string, accountId: string) =>
        s.post('/api/v1/mortgage-offset-entries', {
          entryDate,
          kind,
          accountId,
          amountCents: 100_000,
        });
      await move(today, 'offset_deposit', offset);
      await move(addDays(today, 5), 'offset_deposit', offset);
      // Before the opening balance was taken, so already part of it.
      await move('2025-12-31', 'interest', loanAccount);
      await move(today, 'interest', loanAccount);
      expect((await summary()).totals).toMatchObject({
        loanCents: 50_100_000,
        offsetCents: 8_100_000,
      });
    });

    it('has no estimate without a rate', async () => {
      const other = await h.account('Second loan', 'loan', { openingBalanceCents: 1_000 });
      await h.create('/api/v1/loans', settings({ accountId: other }));
      const res = await summary();
      expect(res.loans.find((l: { accountId: string }) => l.accountId === other)).toMatchObject({
        rateBps: null,
        estimatedInterestCents: null,
        savedByOffsetCents: null,
        offsetCents: 0,
      });
    });
  });

  describe('statements', () => {
    const record = async (accountId: string, statementDate: string, balanceCents: number) =>
      (await sam()).post(`/api/v1/accounts/${accountId}/statements`, {
        statementDate,
        balanceCents,
      });
    const balance = async (accountId: string) =>
      (await (await sam()).get('/api/v1/accounts/balances'))
        .json()
        .balances.find((b: { accountId: string }) => b.accountId === accountId);
    let account: string;

    beforeEach(async () => {
      account = await h.account(`Savings ${await h.lastSeq()}`, 'savings', {
        openingBalanceCents: 100_000,
      });
      await h.create('/api/v1/entries', {
        entryDate: '2026-02-01',
        accountId: account,
        kind: 'income',
        amountCents: 5_000,
      });
    });

    it('shows how far the ledger is from the bank', async () => {
      const s = await sam();
      const seq = await h.lastSeq();
      const res = await s.post(`/api/v1/accounts/${account}/statements`, {
        statementDate: '2026-02-28',
        balanceCents: 104_000,
      });
      expect(res.statusCode).toBe(201);
      expect((await h.eventsSince(seq))[0]).toMatchObject({ action: 'statement.recorded' });
      expect(await balance(account)).toMatchObject({
        balanceCents: 105_000,
        statement: {
          statementDate: '2026-02-28',
          balanceCents: 104_000,
          ledgerCents: 105_000,
          driftCents: -1_000,
        },
      });
    });

    it('closes the gap with a visible adjustment', async () => {
      const { statement } = (await record(account, '2026-02-28', 104_000)).json();
      const res = await (await sam()).post(`/api/v1/statements/${statement.id}/adjust`, {});
      expect(res.statusCode).toBe(201);
      expect(await balance(account)).toMatchObject({
        balanceCents: 104_000,
        statement: { driftCents: 0 },
      });
      const entries = await (await sam()).get(`/api/v1/entries?accountId=${account}`);
      expect(entries.json().entries[0]).toMatchObject({
        kind: 'adjustment',
        amountCents: -1_000,
        entryDate: '2026-02-28',
        splits: [],
      });
      const again = await (await sam()).post(`/api/v1/statements/${statement.id}/adjust`, {});
      expect(again.statusCode).toBe(409);
    });

    it('adjusts the loan in its own ledger', async () => {
      const [before] = await t.sql<{ n: number }[]>`
        SELECT account_balance(${loanAccount}, '2026-03-31')::int AS n`;
      const { statement } = (await record(loanAccount, '2026-03-31', before!.n - 700)).json();
      await (await sam()).post(`/api/v1/statements/${statement.id}/adjust`, {});
      const rows = await t.sql`
        SELECT kind, amount_cents::int AS cents FROM mortgage_offset_entries
         WHERE account_id = ${loanAccount} AND entry_date = '2026-03-31'`;
      expect(rows).toEqual([{ kind: 'adjustment', cents: -700 }]);
    });

    it('makes one adjustment when two people ask at once', async () => {
      const { statement } = (await record(account, '2026-02-28', 1)).json();
      const url = `/api/v1/statements/${statement.id}/adjust`;
      const [a, b] = [await sam(), await admin()];
      const results = await Promise.all([a.post(url, {}), b.post(url, {})]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    });

    it('are only for accounts whose balance is tracked', async () => {
      expect((await record(outside, '2026-02-28', 1)).statusCode).toBe(400);
      expect((await record(people.sam, '2026-02-28', 1)).statusCode).toBe(404);
      expect(await balance(outside)).toBeUndefined();
    });

    it('are never changed or removed', async () => {
      await record(account, '2026-02-28', 1);
      await expect(t.sql`DELETE FROM account_statements`).rejects.toThrow(/permission denied/);
      await expect(t.superuser`UPDATE account_statements SET balance_cents = 2`).rejects.toThrow(
        /cannot be changed/,
      );
    });
  });
});
