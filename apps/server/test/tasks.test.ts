import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moneyHelpers, type Name } from './helpers/money.js';
import { browser, startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

interface Task {
  id: string;
  title: string;
  details: string;
  assigneeUserId: string | null;
  dueDate: string | null;
  estimatedCostCents: number | null;
  done: boolean;
  doneBy: string | null;
}

describe.skipIf(!hasTestDb)('project tasks', () => {
  let t: TestApp;
  const h = moneyHelpers(() => t);
  let people: Record<Name, string>;

  beforeAll(async () => {
    t = await startTestApp();
    people = await h.ids();
  });
  afterAll(async () => {
    await t?.close();
  });

  const sam = () => h.signedIn('sam');
  const project = async (): Promise<string> =>
    (await h.create<{ project: { id: string } }>('/api/v1/projects', { title: 'TV' })).project.id;
  const add = async (projectId: string, body: object) =>
    (await sam()).post(`/api/v1/projects/${projectId}/tasks`, body);
  const added = async (projectId: string, title: string, over: object = {}): Promise<Task> => {
    const res = await add(projectId, { title, ...over });
    expect(`${res.statusCode} ${res.statusCode === 201 ? '' : res.body}`).toBe('201 ');
    return res.json().task;
  };
  const list = async (projectId: string): Promise<Task[]> =>
    (await (await sam()).get(`/api/v1/projects/${projectId}/tasks`)).json().tasks;
  const titles = async (projectId: string) => (await list(projectId)).map((task) => task.title);
  const change = async (id: string, body: object) =>
    (await sam()).patch(`/api/v1/tasks/${id}`, body);
  const reorder = async (projectId: string, taskIds: string[]) =>
    (await sam()).post(`/api/v1/projects/${projectId}/tasks/reorder`, { taskIds });
  const actions = async (since: number) =>
    (await h.eventsSince(since)).filter((e) => !e.action.startsWith('auth.'));

  it('needs someone signed in', async () => {
    const id = await project();
    expect((await browser(t.app).get(`/api/v1/projects/${id}/tasks`)).statusCode).toBe(401);
  });

  it('adds tasks in order, each recorded against the project', async () => {
    const id = await project();
    const s = await sam();
    const seq = await h.lastSeq();
    const res = await s.post(`/api/v1/projects/${id}/tasks`, {
      title: 'Measure wall & locate studs',
      assigneeUserId: people.jordan,
      dueDate: '2027-01-05',
      estimatedCostCents: 0,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().task).toMatchObject({
      assigneeUserId: people.jordan,
      dueDate: '2027-01-05',
      done: false,
      details: '',
    });
    const [event] = await actions(seq);
    expect(event).toMatchObject({ action: 'task.created', scope_id: id });
    await added(id, 'Buy TV & bracket');
    expect(await titles(id)).toEqual(['Measure wall & locate studs', 'Buy TV & bracket']);
  });

  it.each([
    ['no title', { title: ' ' }],
    ['an assignee who is nobody', { assigneeUserId: '0199a000-0000-7000-8000-000000000000' }],
    ['a date that does not exist', { dueDate: '2027-02-30' }],
  ])('refuses a task with %s', async (_label, over) => {
    expect((await add(await project(), { title: 'x', ...over })).statusCode).toBe(400);
  });

  it('records only what an edit changed', async () => {
    const id = await project();
    const task = await added(id, 'Buy');
    const s = await sam();
    const seq = await h.lastSeq();
    await s.patch(`/api/v1/tasks/${task.id}`, { details: '65 inch', title: 'Buy' });
    const [event] = await actions(seq);
    expect(event).toMatchObject({ action: 'task.updated', scope_id: id });
    expect(event!.diff).toEqual({ before: { details: '' }, after: { details: '65 inch' } });
    const same = await h.lastSeq();
    await s.patch(`/api/v1/tasks/${task.id}`, { details: '65 inch' });
    expect(await h.lastSeq()).toBe(same);
  });

  it('ticks a task off and back on, saying who did it', async () => {
    const task = await added(await project(), 'Conceal cables');
    const seq = await h.lastSeq();
    const done = (await change(task.id, { done: true })).json().task;
    expect(done).toMatchObject({ done: true, doneBy: people.sam });
    const undone = (await change(task.id, { done: false })).json().task;
    expect(undone).toMatchObject({ done: false, doneBy: null });
    expect((await actions(seq)).map((e) => e.action)).toEqual(['task.completed', 'task.reopened']);
  });

  it('removes a task from the list without erasing it', async () => {
    const id = await project();
    const task = await added(id, 'Mistake');
    const seq = await h.lastSeq();
    expect((await change(task.id, { removed: true })).statusCode).toBe(200);
    expect((await actions(seq))[0]).toMatchObject({ action: 'task.removed' });
    expect(await list(id)).toEqual([]);
    expect((await change(task.id, { title: 'x' })).statusCode).toBe(404);
    const [row] = await t.sql`SELECT title FROM project_tasks WHERE id = ${task.id}`;
    expect(row!.title).toBe('Mistake');
    await expect(t.sql`DELETE FROM project_tasks`).rejects.toThrow(/permission denied/);
  });

  it('puts them in a new order', async () => {
    const id = await project();
    const a = await added(id, 'a');
    const b = await added(id, 'b');
    const c = await added(id, 'c');
    const s = await sam();
    const seq = await h.lastSeq();
    const res = await s.post(`/api/v1/projects/${id}/tasks/reorder`, {
      taskIds: [c.id, a.id, b.id],
    });
    expect(res.statusCode).toBe(200);
    expect(await titles(id)).toEqual(['c', 'a', 'b']);
    const [event] = await actions(seq);
    expect(event).toMatchObject({ action: 'task.reordered', scope_id: id });
    expect(event!.diff.after.task_ids).toEqual([c.id, a.id, b.id]);
    await added(id, 'd');
    expect(await titles(id)).toEqual(['c', 'a', 'b', 'd']);
  });

  it('wants every current task, once, when reordering', async () => {
    const id = await project();
    const a = await added(id, 'a');
    const b = await added(id, 'b');
    for (const taskIds of [[a.id], [a.id, a.id], [a.id, b.id, people.sam]]) {
      expect((await reorder(id, taskIds)).statusCode).toBe(400);
    }
  });

  it('changes nothing on an archived project', async () => {
    const id = await project();
    const task = await added(id, 'a');
    await (await sam()).post(`/api/v1/projects/${id}/status`, { to: 'archived' });
    expect((await add(id, { title: 'b' })).statusCode).toBe(409);
    expect((await change(task.id, { done: true })).statusCode).toBe(409);
    expect((await reorder(id, [task.id])).statusCode).toBe(409);
  });

  it('answers 404 for a project or task that is not there', async () => {
    expect((await add(people.sam, { title: 'x' })).statusCode).toBe(404);
    expect((await change(people.sam, { title: 'x' })).statusCode).toBe(404);
  });
});
