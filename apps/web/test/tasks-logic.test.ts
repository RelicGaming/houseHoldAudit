import { describe, expect, it } from 'vitest';
import { moved, progressText, taskRequest } from '../src/tasks-logic.js';

const typed = { title: ' Buy bracket ', assigneeUserId: '', dueDate: '', estimate: '' };

describe('what the task form sends', () => {
  it('turns blanks into nothing', () => {
    expect(taskRequest(typed).body).toEqual({
      title: 'Buy bracket',
      assigneeUserId: null,
      dueDate: null,
      estimatedCostCents: null,
    });
  });

  it('takes money, a date and a person', () => {
    const body = taskRequest({
      ...typed,
      estimate: '89.95',
      dueDate: '2027-01-05',
      assigneeUserId: 'sam',
    }).body;
    expect(body).toMatchObject({
      estimatedCostCents: 8_995,
      dueDate: '2027-01-05',
      assigneeUserId: 'sam',
    });
  });

  it('says what is wrong', () => {
    expect(taskRequest({ ...typed, title: ' ' }).problem).toMatch(/what/i);
    expect(taskRequest({ ...typed, estimate: 'lots' }).problem).toMatch(/cost/i);
  });
});

describe('moving a task', () => {
  const ids = ['a', 'b', 'c'];

  it('swaps it with its neighbour', () => {
    expect(moved(ids, 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(moved(ids, 'b', 1)).toEqual(['a', 'c', 'b']);
  });

  it('stays put at either end', () => {
    expect(moved(ids, 'a', -1)).toBeNull();
    expect(moved(ids, 'c', 1)).toBeNull();
  });
});

describe('how far along the list is', () => {
  it('counts what is done and adds up the costs known', () => {
    const tasks = [
      { done: true, estimatedCostCents: 1_000 },
      { done: false, estimatedCostCents: null },
      { done: false, estimatedCostCents: 250 },
    ];
    expect(progressText(tasks)).toBe('1 of 3 done · $12.50 across the tasks');
    expect(progressText([{ done: false, estimatedCostCents: null }])).toBe('0 of 1 done');
    expect(progressText([])).toBe('No tasks yet.');
  });
});
