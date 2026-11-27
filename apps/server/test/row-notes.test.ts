import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moneyHelpers } from './helpers/money.js';
import { startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

describe.skipIf(!hasTestDb)('what a row says before it is opened', () => {
  let t: TestApp;
  const h = moneyHelpers(() => t);
  let everyday: string;

  beforeAll(async () => {
    t = await startTestApp();
    everyday = await h.account('Everyday', 'transaction');
  });
  afterAll(async () => {
    await t?.close();
  });

  const sam = () => h.signedIn('sam');
  const make = async (url: string, body: object) => {
    const res = await (await sam()).post(url, body);
    expect(`${url} ${res.statusCode < 300 ? 'ok' : res.body}`).toBe(`${url} ok`);
    return res.json();
  };
  const spend = (over: object = {}) => ({
    entryDate: '2026-11-10',
    accountId: everyday,
    kind: 'expense',
    amountCents: 100,
    ...over,
  });
  const newEntry = async () => (await make('/api/v1/entries', spend())).entry.id as string;
  const note = async (on: string, kind: string) =>
    (await make('/api/v1/notes', { on, kind, body: 'x' })).note.id as string;
  const entryNotes = async (id: string) => {
    const res = await (await sam()).get('/api/v1/entries?limit=200');
    return res.json().entries.find((e: { id: string }) => e.id === id).notes;
  };
  const newBill = async () =>
    (
      await make('/api/v1/bills', {
        name: 'Rates',
        frequency: 'one_off',
        anchorDate: '2026-12-01',
        expectedAmountCents: 100,
      })
    ).bill.id as string;
  const billNotes = async (id: string) => {
    const res = await (await sam()).get('/api/v1/bills');
    return res.json().bills.find((b: { id: string }) => b.id === id).notes;
  };

  it('counts an entry’s notes, and the ones still open', async () => {
    const id = await newEntry();
    expect(await entryNotes(id)).toEqual({ total: 0, open: 0 });
    await note(`entry:${id}`, 'comment');
    const question = await note(`entry:${id}`, 'question');
    expect(await entryNotes(id)).toEqual({ total: 2, open: 1 });
    await (await sam()).post(`/api/v1/notes/${question}/resolve`, {});
    expect(await entryNotes(id)).toEqual({ total: 2, open: 0 });
  });

  it('leaves out what was taken back', async () => {
    const id = await newEntry();
    const mine = await note(`entry:${id}`, 'question');
    await (await sam()).post(`/api/v1/notes/${mine}/retract`, {});
    expect(await entryNotes(id)).toEqual({ total: 0, open: 0 });
  });

  it('carries the count to the correction, as the notes themselves are', async () => {
    const id = await newEntry();
    await note(`entry:${id}`, 'question');
    const { entry } = await make(`/api/v1/entries/${id}/correct`, spend({ amountCents: 200 }));
    expect(entry.notes).toEqual({ total: 1, open: 1 });
    await note(`entry:${entry.id}`, 'comment');
    expect(await entryNotes(entry.id)).toEqual({ total: 2, open: 1 });
    expect(await entryNotes(id)).toEqual({ total: 1, open: 1 });
  });

  it('counts a bill’s notes', async () => {
    const id = await newBill();
    await note(`bill:${id}`, 'question');
    expect(await billNotes(id)).toEqual({ total: 1, open: 1 });
  });

  describe('paying a bill for a project', () => {
    const due = async (billId: string) => {
      const res = await (await sam()).get('/api/v1/bill-instances');
      return res.json().instances.find((i: { billId: string }) => i.billId === billId).id as string;
    };
    const project = async () => (await make('/api/v1/projects', { title: 'TV' })).project.id;

    it('links the payment, so it counts towards the project', async () => {
      const projectId = await project();
      const instance = await due(await newBill());
      const { entry } = await make(`/api/v1/bill-instances/${instance}/pay`, {
        entryDate: '2026-11-10',
        accountId: everyday,
        amountCents: 100,
        projectId,
      });
      expect(entry.projectId).toBe(projectId);
      const res = await (await sam()).get(`/api/v1/projects/${projectId}`);
      expect(res.json().project.actualCostCents).toBe(100);
    });

    it('refuses a project that is not there, and pays nothing', async () => {
      const instance = await due(await newBill());
      const res = await (
        await sam()
      ).post(`/api/v1/bill-instances/${instance}/pay`, {
        entryDate: '2026-11-10',
        accountId: everyday,
        amountCents: 100,
        projectId: everyday,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: 'unknown_project' });
      const [row] = await t.sql`SELECT status FROM bill_instances WHERE id = ${instance}`;
      expect(row!.status).toBe('upcoming');
    });
  });
});
