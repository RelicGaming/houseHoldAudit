import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moneyHelpers } from './helpers/money.js';
import { browser, startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

interface Note {
  id: string;
  body: string;
  kind: string;
  resolution: string | null;
  taskId: string | null;
}

describe.skipIf(!hasTestDb)('notes on projects and their tasks', () => {
  let t: TestApp;
  const h = moneyHelpers(() => t);
  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });

  const sam = () => h.signedIn('sam');
  const project = async () => {
    const id = (await h.create<{ project: { id: string } }>('/api/v1/projects', { title: 'TV' }))
      .project.id;
    const task = (
      await h.create<{ task: { id: string } }>(`/api/v1/projects/${id}/tasks`, { title: 'Buy' })
    ).task.id;
    return { id, task };
  };
  const add = async (on: string, kind: string, body: string, parentNoteId?: string) =>
    (await sam()).post('/api/v1/notes', { on, kind, body, parentNoteId });
  const added = async (on: string, kind: string, body = kind): Promise<Note> => {
    const res = await add(on, kind, body);
    expect(`${res.statusCode} ${res.statusCode === 201 ? '' : res.body}`).toBe('201 ');
    return res.json().note;
  };
  const listed = async (on: string): Promise<Note[]> =>
    (await (await sam()).get(`/api/v1/notes?on=${on}`)).json().notes;
  const pinned = async (projectId: string): Promise<Note[]> => {
    const res = await (await sam()).get(`/api/v1/projects/${projectId}/open-notes`);
    expect(res.statusCode).toBe(200);
    return res.json().notes;
  };

  it.each(['comment', 'question', 'condition', 'change_request'])(
    'takes a %s on a project and on a task',
    async (kind) => {
      const { id, task } = await project();
      const note = await added(`project:${id}`, kind);
      expect(note).toMatchObject({
        kind,
        resolution: kind === 'comment' ? null : 'open',
        taskId: null,
      });
      expect(await added(`task:${task}`, kind)).toMatchObject({ taskId: task });
      expect((await listed(`project:${id}`)).map((n) => n.id)).toEqual([note.id]);
      expect(await listed(`task:${task}`)).toHaveLength(1);
    },
  );

  it('keeps conditions and change requests off entries and bills', async () => {
    const bill = (
      await h.create<{ bill: { id: string } }>('/api/v1/bills', {
        name: 'Rates',
        frequency: 'one_off',
        anchorDate: '2026-12-01',
        expectedAmountCents: 1,
      })
    ).bill.id;
    for (const kind of ['condition', 'change_request']) {
      expect((await add(`bill:${bill}`, kind, 'x')).statusCode).toBe(400);
    }
  });

  it('logs a task’s note in the history of its project', async () => {
    const { id, task } = await project();
    await added(`task:${task}`, 'question', 'Which size?');
    const res = await (await sam()).get(`/api/v1/history/project/${id}`);
    expect(res.json().events.map((e: { action: string }) => e.action)).toContain('note.created');
  });

  it('replies on the same record only', async () => {
    const { id, task } = await project();
    const question = await added(`project:${id}`, 'question');
    expect((await add(`project:${id}`, 'comment', 'yes', question.id)).statusCode).toBe(201);
    expect((await add(`task:${task}`, 'comment', 'no', question.id)).statusCode).toBe(400);
  });

  it('answers 404 for a project or task that is not there', async () => {
    const { id, task } = await project();
    expect((await add(`project:${task}`, 'comment', 'x')).statusCode).toBe(404);
    expect((await add(`task:${id}`, 'comment', 'x')).statusCode).toBe(404);
  });

  it('pins what is still open on the project or its tasks', async () => {
    const { id, task } = await project();
    const target = `project:${id}`;
    await added(target, 'comment', 'just saying');
    await added(target, 'question', 'open question');
    await added(`task:${task}`, 'change_request', 'on a task');
    const resolved = await added(target, 'condition', 'met already');
    const retracted = await added(target, 'question', 'never mind');
    const s = await sam();
    await s.post(`/api/v1/notes/${resolved.id}/resolve`, {});
    await s.post(`/api/v1/notes/${retracted.id}/retract`, {});
    expect((await pinned(id)).map((n) => [n.body, n.taskId])).toEqual([
      ['open question', null],
      ['on a task', task],
    ]);
  });

  it('drops what hung on a removed task from the pins', async () => {
    const { id, task } = await project();
    await added(`task:${task}`, 'question');
    await (await sam()).patch(`/api/v1/tasks/${task}`, { removed: true });
    expect(await pinned(id)).toEqual([]);
  });

  it('takes no new notes once the project is archived', async () => {
    const { id, task } = await project();
    await (await sam()).post(`/api/v1/projects/${id}/status`, { to: 'archived' });
    expect((await add(`project:${id}`, 'comment', 'late')).statusCode).toBe(409);
    expect((await add(`task:${task}`, 'comment', 'late')).statusCode).toBe(409);
  });

  it('needs someone signed in to see the pins', async () => {
    const { id } = await project();
    const res = await browser(t.app).get(`/api/v1/projects/${id}/open-notes`);
    expect(res.statusCode).toBe(401);
  });
});
