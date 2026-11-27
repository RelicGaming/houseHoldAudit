import { describe, expect, it } from 'vitest';
import { notesLabel } from '../src/notes-logic.js';

describe('the Notes button on a row', () => {
  it.each([
    [{ total: 0, open: 0 }, 'Notes'],
    [{ total: 2, open: 0 }, 'Notes (2)'],
    [{ total: 3, open: 1 }, 'Notes (3, 1 open)'],
    [undefined, 'Notes'],
  ])('reads %o as "%s"', (counts, label) => {
    expect(notesLabel(counts)).toBe(label);
  });
});
