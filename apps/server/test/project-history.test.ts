import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moneyHelpers } from './helpers/money.js';
import { startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

describe.skipIf(!hasTestDb)('the history of a project', () => {
  let t: TestApp;
  const h = moneyHelpers(() => t);
  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });

  it('holds everything done to it, its tasks, votes and notes, and nothing else', async () => {
    const sam = await h.signedIn('sam');
    const make = async (url: string, body: object) => {
      const res = await sam.post(url, body);
      expect(res.statusCode).toBeLessThan(300);
      return res.json();
    };
    const id = (await make('/api/v1/projects', { title: 'TV' })).project.id;
    await make('/api/v1/projects', { title: 'Another' });
    const url = `/api/v1/projects/${id}`;
    const task = (await make(`${url}/tasks`, { title: 'Measure' })).task.id;
    const second = (await make(`${url}/tasks`, { title: 'Buy' })).task.id;
    await make(`${url}/tasks/reorder`, { taskIds: [second, task] });
    await make('/api/v1/notes', { on: `task:${task}`, kind: 'question', body: 'Which wall?' });
    await make('/api/v1/notes', { on: `project:${id}`, kind: 'comment', body: 'Nice' });
    await make(`${url}/open-vote`, {});
    await sam.send('PUT', `${url}/votes/me`, { choice: 'approve' });

    const res = await sam.get(`/api/v1/history/project/${id}?limit=200`);
    expect(res.json().events.map((e: { action: string }) => e.action)).toEqual([
      'vote.cast',
      'project.vote_opened',
      'note.created',
      'note.created',
      'task.reordered',
      'task.created',
      'task.created',
      'project.created',
    ]);
  });
});
