import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moneyHelpers, type Name } from './helpers/money.js';
import { browser, startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

interface Project {
  id: string;
  title: string;
  status: string;
  priority: string;
  ownerUserId: string;
  estimatedCostCents: number | null;
}

describe.skipIf(!hasTestDb)('projects', () => {
  let t: TestApp;
  const h = moneyHelpers(() => t);
  let people: Record<Name, string>;
  let upgrade: string;
  let water: string;

  beforeAll(async () => {
    t = await startTestApp();
    people = await h.ids();
    const { categories } = (await (await h.signedIn('sam')).get('/api/v1/categories')).json();
    upgrade = categories.find((c: { name: string }) => c.name === 'Upgrade').id;
    water = categories.find((c: { name: string }) => c.name === 'Water').id;
  });
  afterAll(async () => {
    await t?.close();
  });

  const sam = () => h.signedIn('sam');
  const tv = {
    title: 'Lounge TV + wall mount',
    categoryId: () => upgrade,
  };
  const body = (over: object = {}) => ({ title: tv.title, categoryId: tv.categoryId(), ...over });
  const create = async (over: object = {}): Promise<Project> => {
    const res = await (await sam()).post('/api/v1/projects', body(over));
    expect(`${res.statusCode} ${res.statusCode === 201 ? '' : res.body}`).toBe('201 ');
    return res.json().project;
  };
  const read = async (id: string): Promise<Project> =>
    (await (await sam()).get(`/api/v1/projects/${id}`)).json().project;
  const move = async (id: string, to: string) =>
    (await sam()).post(`/api/v1/projects/${id}/status`, { to });
  const actions = async (since: number) =>
    (await h.eventsSince(since)).filter((e) => !e.action.startsWith('auth.'));
  /** Puts a project where only voting could, to try the moves from there. */
  const force = (id: string, status: string) =>
    t.sql`UPDATE projects SET status = ${status} WHERE id = ${id}`;

  it('needs someone signed in', async () => {
    expect((await browser(t.app).get('/api/v1/projects')).statusCode).toBe(401);
  });

  describe('adding one', () => {
    it('starts as a draft, driven by whoever added it, and is recorded', async () => {
      const s = await sam();
      const seq = await h.lastSeq();
      const res = await s.post(
        '/api/v1/projects',
        body({
          description: 'Buy a TV and conceal the cables',
          estimatedCostCents: 180_000,
          targetStart: '2027-01-10',
          targetEnd: '2027-02-01',
        }),
      );
      expect(res.statusCode).toBe(201);
      const { project } = res.json();
      expect(project).toMatchObject({
        title: tv.title,
        status: 'draft',
        priority: 'normal',
        ownerUserId: people.sam,
        estimatedCostCents: 180_000,
        targetStart: '2027-01-10',
        description: 'Buy a TV and conceal the cables',
      });
      const [event] = await actions(seq);
      expect(event).toMatchObject({ action: 'project.created', entity_id: project.id });
      expect(event!.diff.after).toMatchObject({ title: tv.title, status: 'draft' });
    });

    it('shows to every member, newest first', async () => {
      const first = await create({ title: 'First' });
      const second = await create({ title: 'Second' });
      const res = await (await h.signedIn('jordan')).get('/api/v1/projects');
      const ids = res.json().projects.map((p: Project) => p.id);
      expect(ids.indexOf(second.id)).toBeLessThan(ids.indexOf(first.id));
    });

    it.each([
      ['no title', () => ({ title: '  ' })],
      ['a money category', () => ({ categoryId: water })],
      ['an owner who is nobody', () => ({ ownerUserId: water })],
      ['an end before its start', () => ({ targetStart: '2027-02-01', targetEnd: '2027-01-01' })],
      ['a negative estimate', () => ({ estimatedCostCents: -1 })],
      ['an unknown priority', () => ({ priority: 'urgent' })],
    ])('refuses %s', async (_label, over) => {
      expect((await (await sam()).post('/api/v1/projects', body(over()))).statusCode).toBe(400);
    });
  });

  describe('changing one', () => {
    it('records only what changed', async () => {
      const project = await create();
      const s = await sam();
      const seq = await h.lastSeq();
      const res = await s.patch(`/api/v1/projects/${project.id}`, {
        priority: 'high',
        title: tv.title,
      });
      expect(res.json().project.priority).toBe('high');
      const [event] = await actions(seq);
      expect(event).toMatchObject({ action: 'project.updated' });
      expect(event!.diff).toEqual({ before: { priority: 'normal' }, after: { priority: 'high' } });
    });

    it('checks the dates against each other, whichever one moves', async () => {
      const project = await create({ targetStart: '2027-02-01' });
      const res = await (
        await sam()
      ).patch(`/api/v1/projects/${project.id}`, {
        targetEnd: '2027-01-01',
      });
      expect(res.statusCode).toBe(400);
    });

    it('does not take the status as an ordinary change', async () => {
      const project = await create();
      const res = await (
        await sam()
      ).patch(`/api/v1/projects/${project.id}`, {
        status: 'approved',
      });
      expect(res.statusCode).toBe(400);
    });

    it('answers 404 for one that is not there', async () => {
      expect((await (await sam()).get(`/api/v1/projects/${water}`)).statusCode).toBe(404);
      const res = await (await sam()).patch(`/api/v1/projects/${water}`, { title: 'x' });
      expect(res.statusCode).toBe(404);
    });
  });

  describe('moving it along', () => {
    it('goes from approved to under way to done to archived, each recorded', async () => {
      const { id } = await create();
      await force(id, 'approved');
      const s = await sam();
      const seq = await h.lastSeq();
      for (const to of ['in_progress', 'completed', 'archived']) {
        const res = await s.post(`/api/v1/projects/${id}/status`, { to });
        expect(res.json().project.status).toBe(to);
      }
      const events = await actions(seq);
      expect(events.map((e) => [e.action, e.diff.after.status])).toEqual([
        ['project.status_changed', 'in_progress'],
        ['project.status_changed', 'completed'],
        ['project.archived', 'archived'],
      ]);
    });

    it('lets a rejected one be revised', async () => {
      const { id } = await create();
      await force(id, 'rejected');
      expect((await move(id, 'draft')).json().project.status).toBe('draft');
    });

    it.each([
      ['draft', 'in_progress'],
      ['draft', 'approved'],
      ['open', 'archived'],
      ['completed', 'in_progress'],
    ])('will not jump from %s to %s', async (from, to) => {
      const { id } = await create();
      await force(id, from);
      const res = await move(id, to);
      expect(res.statusCode).toBe(409);
      expect((await read(id)).status).toBe(from);
    });

    it('leaves an archived one as it is', async () => {
      const { id } = await create();
      await move(id, 'archived');
      const res = await (await sam()).patch(`/api/v1/projects/${id}`, { title: 'x' });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'archived' });
    });
  });

  it('is never deleted by the app', async () => {
    await create();
    await expect(t.sql`DELETE FROM projects`).rejects.toThrow(/permission denied/);
  });
});
