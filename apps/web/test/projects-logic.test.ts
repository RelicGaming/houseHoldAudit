import { describe, expect, it } from 'vitest';
import {
  groupProjects,
  moveLabel,
  projectIdFrom,
  projectRequest,
  STATUS_LABELS,
} from '../src/projects-logic.js';
import { screenFor } from '../src/screens.js';

const typed = {
  title: ' Lounge TV ',
  categoryId: '',
  description: ' Wall mount it ',
  estimate: '$1,800',
  targetStart: '',
  targetEnd: '2027-02-01',
  priority: 'high',
  ownerUserId: 'sam',
};

describe('what the project form sends', () => {
  it('turns blanks into nothing and money into cents', () => {
    expect(projectRequest(typed).body).toEqual({
      title: 'Lounge TV',
      categoryId: null,
      description: 'Wall mount it',
      estimatedCostCents: 180_000,
      targetStart: null,
      targetEnd: '2027-02-01',
      priority: 'high',
      ownerUserId: 'sam',
    });
  });

  it('takes no estimate as unknown, not zero', () => {
    expect(projectRequest({ ...typed, estimate: ' ' }).body).toMatchObject({
      estimatedCostCents: null,
    });
  });

  it.each([
    [{ title: '  ' }, /name/i],
    [{ estimate: 'cheap' }, /estimate/i],
    [{ estimate: '-5' }, /estimate/i],
    [{ targetStart: '2027-03-01' }, /before/i],
  ])('says what is wrong with %o', (over, problem) => {
    expect(projectRequest({ ...typed, ...over }).problem).toMatch(problem);
  });
});

describe('the board', () => {
  it('lists what is waiting on people first and leaves out empty groups', () => {
    const list = [
      { id: '1', status: 'draft' as const },
      { id: '2', status: 'open' as const },
      { id: '3', status: 'archived' as const },
      { id: '4', status: 'in_progress' as const },
    ];
    expect(groupProjects(list).map((g) => [g.title, g.projects.map((p) => p.id)])).toEqual([
      ['Open for vote', ['2']],
      ['Under way', ['4']],
      ['Draft', ['1']],
      ['Archived', ['3']],
    ]);
  });

  it('has words for every status and move', () => {
    expect(Object.keys(STATUS_LABELS)).toHaveLength(7);
    expect(moveLabel('in_progress')).toBe('Start work');
    expect(moveLabel('completed')).toBe('Mark completed');
    expect(moveLabel('archived')).toBe('Archive');
    expect(moveLabel('draft')).toBe('Revise');
  });
});

describe('the project screens', () => {
  const user = { id: '1', username: 's', displayName: 'S', role: 'member' as const };
  const state = (path: string) => ({
    path,
    setupRequired: false,
    user: { ...user, totpEnabled: false },
  });

  it('are at /projects and /projects/:id', () => {
    expect(screenFor(state('/projects'))).toBe('projects');
    expect(screenFor(state('/projects/abc'))).toBe('projects');
    expect(screenFor(state('/projectsx'))).toBe('home');
  });

  it('read which project from the address', () => {
    expect(projectIdFrom('/projects/abc')).toBe('abc');
    expect(projectIdFrom('/projects')).toBeNull();
    expect(projectIdFrom('/projects/')).toBeNull();
  });
});
