import { describe, expect, it } from 'vitest';
import { kindsFor, pinnedSummary } from '../src/notes-logic.js';

describe('which kinds of note can go where', () => {
  it.each(['project:1', 'task:1'])('offers all four on %s', (on) => {
    expect(Object.keys(kindsFor(on))).toEqual([
      'comment',
      'question',
      'condition',
      'change_request',
    ]);
  });

  it.each(['entry:1', 'bill:1'])('offers comments and questions on %s', (on) => {
    expect(Object.keys(kindsFor(on))).toEqual(['comment', 'question']);
  });
});

describe('summing up what is pinned', () => {
  const note = (kind: string) => ({ kind: kind as 'question' });

  it('counts each kind that is open', () => {
    const list = [note('question'), note('change_request'), note('question')];
    expect(pinnedSummary(list)).toBe('2 questions · 1 change request open');
  });

  it('is nothing when nothing is open', () => {
    expect(pinnedSummary([])).toBeNull();
  });
});
