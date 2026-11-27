import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moneyHelpers } from './helpers/money.js';
import { startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

describe.skipIf(!hasTestDb)('what a project has actually cost', () => {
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
  const project = async (): Promise<string> =>
    (await h.create<{ project: { id: string } }>('/api/v1/projects', { title: 'TV' })).project.id;
  const body = (over: object = {}) => ({
    entryDate: '2026-11-10',
    accountId: everyday,
    kind: 'expense',
    amountCents: 50_000,
    ...over,
  });
  const spend = async (over: object = {}) => {
    const res = await (await sam()).post('/api/v1/entries', body(over));
    expect(`${res.statusCode} ${res.statusCode === 201 ? '' : res.body}`).toBe('201 ');
    return res.json().entry as { id: string; projectId: string | null };
  };
  const actual = async (id: string): Promise<number> =>
    (await (await sam()).get(`/api/v1/projects/${id}`)).json().project.actualCostCents;
  const linked = async (id: string) =>
    (await (await sam()).get(`/api/v1/entries?projectId=${id}`)).json().entries as {
      id: string;
    }[];

  it('is nothing until something is linked', async () => {
    expect(await actual(await project())).toBe(0);
  });

  it('adds up the linked spending, less money back', async () => {
    const id = await project();
    const tv = await spend({ projectId: id });
    expect(tv.projectId).toBe(id);
    await spend({ projectId: id, amountCents: 8_000 });
    await spend({ projectId: id, kind: 'refund', amountCents: 3_000 });
    await spend({ amountCents: 999 });
    expect(await actual(id)).toBe(55_000);
    expect(await linked(id)).toHaveLength(3);
    const all = (await (await sam()).get('/api/v1/projects')).json().projects;
    expect(all.find((p: { id: string }) => p.id === id).actualCostCents).toBe(55_000);
  });

  it('can be linked and unlinked afterwards, each recorded', async () => {
    const id = await project();
    const entry = await spend();
    const s = await sam();
    const seq = await h.lastSeq();
    await s.patch(`/api/v1/entries/${entry.id}`, { projectId: id });
    expect(await actual(id)).toBe(50_000);
    expect((await h.eventsSince(seq))[0]!.diff).toEqual({
      before: { project_id: null },
      after: { project_id: id },
    });
    await s.patch(`/api/v1/entries/${entry.id}`, { projectId: null });
    expect(await actual(id)).toBe(0);
  });

  it('drops a reversed payment, wherever its link was added', async () => {
    const id = await project();
    const entry = await spend();
    const s = await sam();
    await s.post(`/api/v1/entries/${entry.id}/reverse`, {});
    // Linking the original afterwards must not count money that was taken back.
    await s.patch(`/api/v1/entries/${entry.id}`, { projectId: id });
    expect(await actual(id)).toBe(0);
    expect(await linked(id)).toHaveLength(2);
  });

  it('does not let a reversal be linked on its own', async () => {
    const id = await project();
    const entry = await spend();
    const reversal = (await (await sam()).post(`/api/v1/entries/${entry.id}/reverse`, {})).json()
      .entry;
    const res = await (await sam()).patch(`/api/v1/entries/${reversal.id}`, { projectId: id });
    expect(res.statusCode).toBe(409);
  });

  it('keeps the link through a correction unless told otherwise', async () => {
    const id = await project();
    const other = await project();
    const entry = await spend({ projectId: id });
    const s = await sam();
    const corrected = await s.post(
      `/api/v1/entries/${entry.id}/correct`,
      body({ amountCents: 45_000 }),
    );
    expect(corrected.json().entry.projectId).toBe(id);
    expect(await actual(id)).toBe(45_000);
    await s.post(
      `/api/v1/entries/${corrected.json().entry.id}/correct`,
      body({ amountCents: 45_000, projectId: other }),
    );
    expect(await actual(id)).toBe(0);
    expect(await actual(other)).toBe(45_000);
  });

  it('refuses a project that is not there or is archived', async () => {
    const id = await project();
    await (await sam()).post(`/api/v1/projects/${id}/status`, { to: 'archived' });
    for (const projectId of [id, everyday]) {
      const res = await (await sam()).post('/api/v1/entries', body({ projectId }));
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: 'unknown_project' });
    }
  });
});
