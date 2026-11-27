import { describe, expect, it } from 'vitest';
import { manualMoves, PROJECT_STATUSES } from '../src/projects.js';

describe('where a project can be moved by hand', () => {
  it.each([
    ['draft', ['archived']],
    ['open', []],
    ['approved', ['in_progress']],
    ['rejected', ['draft', 'archived']],
    ['in_progress', ['completed']],
    ['completed', ['archived']],
    ['archived', []],
  ] as const)('from %s to %j', (from, to) => {
    expect(manualMoves(from)).toEqual(to);
  });

  it('never offers opening, approving or rejecting: voting does those', () => {
    const offered = PROJECT_STATUSES.flatMap((status) => manualMoves(status));
    expect(offered).not.toContain('open');
    expect(offered).not.toContain('approved');
    expect(offered).not.toContain('rejected');
  });
});
