import { describe, expect, it } from 'vitest';
import { noteActions, noteStatus, threadNotes } from '../src/notes-logic.js';

const note = {
  id: '1',
  parentNoteId: null as string | null,
  authorUserId: 'sam',
  kind: 'question' as const,
  resolution: 'open' as const,
  retracted: false,
};

describe('arranging notes into threads', () => {
  it('puts replies under what they answer, in order', () => {
    const list = [
      { ...note, id: '1' },
      { ...note, id: '2' },
      { ...note, id: '3', parentNoteId: '1' },
      { ...note, id: '4', parentNoteId: '1' },
    ];
    expect(threadNotes(list).map((t) => [t.note.id, t.replies.map((r) => r.id)])).toEqual([
      ['1', ['3', '4']],
      ['2', []],
    ]);
  });
});

describe('saying where a note stands', () => {
  it.each([
    [{ ...note }, 'Question · open'],
    [{ ...note, resolution: 'resolved' as const }, 'Question · resolved'],
    [{ ...note, resolution: 'wont_do' as const }, 'Question · won’t do'],
    [{ ...note, kind: 'comment' as const, resolution: null }, 'Comment'],
    [{ ...note, retracted: true }, 'Taken back'],
  ])('describes %o', (given, text) => {
    expect(noteStatus(given)).toBe(text);
  });
});

describe('what someone can do with a note', () => {
  const author = { id: 'sam', role: 'member' as const };
  const other = { id: 'alex', role: 'member' as const };
  const admin = { id: 'alex', role: 'admin' as const };

  it('lets the author edit and take it back, and anyone resolve', () => {
    expect(noteActions(note, author)).toEqual(['resolve', 'edit', 'retract']);
    expect(noteActions(note, other)).toEqual(['resolve']);
    expect(noteActions(note, admin)).toEqual(['resolve', 'retract']);
  });

  it('offers reopening a closed question and nothing on a retracted note', () => {
    expect(noteActions({ ...note, resolution: 'resolved' }, other)).toEqual(['reopen']);
    expect(noteActions({ ...note, retracted: true }, author)).toEqual([]);
  });
});
