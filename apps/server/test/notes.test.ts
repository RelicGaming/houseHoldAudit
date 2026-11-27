import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moneyHelpers, type Name } from './helpers/money.js';
import { browser, startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

interface Note {
  id: string;
  parentNoteId: string | null;
  authorUserId: string;
  kind: 'comment' | 'question';
  body: string;
  resolution: 'open' | 'resolved' | 'wont_do' | null;
  resolvedBy: string | null;
  edited: boolean;
  retracted: boolean;
  createdAt: string;
}

describe.skipIf(!hasTestDb)('notes on entries and bills', () => {
  let t: TestApp;
  const h = moneyHelpers(() => t);
  let people: Record<Name, string>;
  let everyday: string;
  let billId: string;

  beforeAll(async () => {
    t = await startTestApp();
    people = await h.ids();
    everyday = await h.account('Everyday', 'transaction');
    billId = (
      await h.create<{ bill: { id: string } }>('/api/v1/bills', {
        name: 'Rates',
        frequency: 'one_off',
        anchorDate: '2026-12-01',
        expectedAmountCents: 100,
      })
    ).bill.id;
  });
  afterAll(async () => {
    await t?.close();
  });

  const newEntry = async (): Promise<string> =>
    (
      await h.create<{ entry: { id: string } }>('/api/v1/entries', {
        entryDate: '2026-11-10',
        accountId: everyday,
        kind: 'expense',
        amountCents: 100,
      })
    ).entry.id;
  const sam = () => h.signedIn('sam');
  const add = async (body: object, who: Name = 'sam') =>
    (await h.signedIn(who)).post('/api/v1/notes', body);
  const added = async (body: object, who: Name = 'sam'): Promise<Note> => {
    const res = await add(body, who);
    expect(`${res.statusCode} ${res.statusCode === 201 ? '' : res.body}`).toBe('201 ');
    return res.json().note;
  };
  const on = async (target: string): Promise<Note[]> => {
    const res = await (await sam()).get(`/api/v1/notes?on=${target}`);
    expect(res.statusCode).toBe(200);
    return res.json().notes;
  };
  const act = async (id: string, verb: string, who: Name = 'sam', body: object = {}) =>
    (await h.signedIn(who)).post(`/api/v1/notes/${id}/${verb}`, body);
  const actions = async (since: number) =>
    (await h.eventsSince(since)).filter((e) => !e.action.startsWith('auth.'));

  it('needs someone signed in', async () => {
    const res = await browser(t.app).get(`/api/v1/notes?on=bill:${billId}`);
    expect(res.statusCode).toBe(401);
  });

  it('adds a comment to an entry, logged in that entry’s history', async () => {
    const entryId = await newEntry();
    const s = await sam();
    const seq = await h.lastSeq();
    const res = await s.post('/api/v1/notes', {
      on: `entry:${entryId}`,
      kind: 'comment',
      body: '  Receipt is in the drawer  ',
    });
    expect(res.json().note).toMatchObject({
      body: 'Receipt is in the drawer',
      kind: 'comment',
      authorUserId: people.sam,
      resolution: null,
      edited: false,
      retracted: false,
    });
    const [event] = await actions(seq);
    expect(event).toMatchObject({ action: 'note.created', scope_id: entryId });
    expect(event!.diff.after).toMatchObject({ body: 'Receipt is in the drawer' });
    expect((await on(`entry:${entryId}`)).map((n) => n.body)).toEqual(['Receipt is in the drawer']);
  });

  it('keeps a question open until someone resolves it', async () => {
    const note = await added({ on: `bill:${billId}`, kind: 'question', body: 'Why so high?' });
    expect(note.resolution).toBe('open');
    const seq = await h.lastSeq();
    const res = await act(note.id, 'resolve', 'alex');
    expect(res.json().note).toMatchObject({ resolution: 'resolved', resolvedBy: people.alex });
    expect((await actions(seq))[0]).toMatchObject({ action: 'note.resolved' });
    expect((await act(note.id, 'resolve')).statusCode).toBe(409);

    const again = await h.lastSeq();
    expect((await act(note.id, 'reopen')).json().note).toMatchObject({
      resolution: 'open',
      resolvedBy: null,
    });
    expect((await actions(again))[0]).toMatchObject({ action: 'note.reopened' });
    const wont = await act(note.id, 'resolve', 'sam', { resolution: 'wont_do' });
    expect(wont.json().note.resolution).toBe('wont_do');
  });

  it('has nothing to resolve on a comment', async () => {
    const note = await added({ on: `bill:${billId}`, kind: 'comment', body: 'fyi' });
    expect((await act(note.id, 'resolve')).statusCode).toBe(409);
    expect((await act(note.id, 'reopen')).statusCode).toBe(409);
  });

  it('shows replies one level deep', async () => {
    const entryId = await newEntry();
    const target = `entry:${entryId}`;
    const question = await added({ on: target, kind: 'question', body: 'Whose?' });
    const reply = await added(
      { on: target, kind: 'comment', body: 'Mine', parentNoteId: question.id },
      'alex',
    );
    expect(reply.parentNoteId).toBe(question.id);
    const deeper = await add({ on: target, kind: 'comment', body: 'x', parentNoteId: reply.id });
    expect(deeper.statusCode).toBe(400);
    const elsewhere = await add({
      on: `bill:${billId}`,
      kind: 'comment',
      body: 'x',
      parentNoteId: question.id,
    });
    expect(elsewhere.statusCode).toBe(400);
    expect((await on(target)).map((n) => n.body)).toEqual(['Whose?', 'Mine']);
  });

  it.each([
    ['nothing to say', { kind: 'comment', body: '   ' }, 400],
    ['a kind that is for projects', { kind: 'condition', body: 'x' }, 400],
  ])('refuses a note with %s', async (_label, over, status) => {
    expect((await add({ on: `bill:${billId}`, ...over })).statusCode).toBe(status);
  });

  it('refuses a note on something that is not there', async () => {
    const body = { kind: 'comment', body: 'x' };
    expect((await add({ on: `entry:${billId}`, ...body })).statusCode).toBe(404);
    expect((await add({ on: `project:${billId}`, ...body })).statusCode).toBe(404);
    expect((await add({ on: `vote:${billId}`, ...body })).statusCode).toBe(400);
  });

  it('lets only its author edit it, keeping the old words in the log', async () => {
    const note = await added({ on: `bill:${billId}`, kind: 'comment', body: 'Frist' });
    const url = `/api/v1/notes/${note.id}`;
    const other = await (await h.signedIn('alex')).patch(url, { body: 'x' });
    expect(other.statusCode).toBe(403);
    const s = await sam();
    const seq = await h.lastSeq();
    const res = await s.patch(url, { body: 'First' });
    expect(res.json().note).toMatchObject({ body: 'First', edited: true });
    const [event] = await actions(seq);
    expect(event).toMatchObject({ action: 'note.edited' });
    expect(event!.diff).toEqual({ before: { body: 'Frist' }, after: { body: 'First' } });
    const same = await h.lastSeq();
    await s.patch(url, { body: 'First' });
    expect(await h.lastSeq()).toBe(same);
  });

  it('can be taken back by its author or an admin, hiding but not erasing it', async () => {
    const target = `entry:${await newEntry()}`;
    const mine = await added({ on: target, kind: 'comment', body: 'Oops' });
    expect((await act(mine.id, 'retract', 'jordan')).statusCode).toBe(403);
    const seq = await h.lastSeq();
    expect((await act(mine.id, 'retract', 'alex')).statusCode).toBe(200);
    expect((await actions(seq))[0]).toMatchObject({ action: 'note.retracted' });
    expect(await on(target)).toMatchObject([{ body: '', retracted: true }]);
    const [row] = await t.sql`SELECT body_md FROM notes WHERE id = ${mine.id}`;
    expect(row!.body_md).toBe('Oops');
    expect((await act(mine.id, 'retract')).statusCode).toBe(409);
    const edit = await (await sam()).patch(`/api/v1/notes/${mine.id}`, { body: 'x' });
    expect(edit.statusCode).toBe(409);
  });

  it('stays in sight after its entry is corrected, and can still be answered', async () => {
    const original = await newEntry();
    const question = await added({ on: `entry:${original}`, kind: 'question', body: 'Right?' });
    const { entry } = await h.create<{ entry: { id: string } }>(
      `/api/v1/entries/${original}/correct`,
      { entryDate: '2026-11-10', accountId: everyday, kind: 'expense', amountCents: 200 },
    );
    expect((await on(`entry:${entry.id}`)).map((n) => n.body)).toEqual(['Right?']);
    const answer = await add({
      on: `entry:${entry.id}`,
      kind: 'comment',
      body: 'Fixed now',
      parentNoteId: question.id,
    });
    expect(answer.statusCode).toBe(201);
    expect((await on(`entry:${entry.id}`)).map((n) => n.body)).toEqual(['Right?', 'Fixed now']);
  });

  it('is never deleted, and cannot be moved or re-attributed', async () => {
    const note = await added({ on: `bill:${billId}`, kind: 'comment', body: 'stays' });
    await expect(t.sql`DELETE FROM notes`).rejects.toThrow(/permission denied/);
    await expect(t.superuser`DELETE FROM notes WHERE id = ${note.id}`).rejects.toThrow(
      /cannot be deleted/,
    );
    await expect(
      t.sql`UPDATE notes SET author_user_id = ${people.alex} WHERE id = ${note.id}`,
    ).rejects.toThrow(/permission denied/);
  });
});
