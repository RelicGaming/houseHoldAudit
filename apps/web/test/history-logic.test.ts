import { describe, expect, it } from 'vitest';
import { historyUrl, joinHistory } from '../src/history-logic.js';

describe('asking for a record’s history', () => {
  it('asks for the newest first, then for what is older', () => {
    expect(historyUrl('project', 'abc', null)).toBe('/api/v1/history/project/abc');
    expect(historyUrl('project', 'abc', 40)).toBe('/api/v1/history/project/abc?before=40');
  });
});

describe('adding an older page', () => {
  const e = (seq: number) => ({ seq });

  it('puts it after what is shown, without repeating anything', () => {
    expect(joinHistory([e(9), e(7)], [e(7), e(3)])).toEqual([e(9), e(7), e(3)]);
  });
});
