/** What the checklist works out, kept apart from the markup. */
import { formatCents, parseMoneyInput } from '@hha/shared';

export interface Task {
  id: string;
  title: string;
  details: string;
  assigneeUserId: string | null;
  dueDate: string | null;
  estimatedCostCents: number | null;
  done: boolean;
  doneBy: string | null;
}

export interface TaskForm {
  title: string;
  assigneeUserId: string;
  dueDate: string;
  estimate: string;
}

export function taskRequest(typed: TaskForm): {
  body?: Record<string, unknown>;
  problem?: string;
} {
  const title = typed.title.trim();
  if (!title) return { problem: 'Say what needs doing.' };
  let estimatedCostCents: number | null = null;
  if (typed.estimate.trim()) {
    estimatedCostCents = parseMoneyInput(typed.estimate);
    if (estimatedCostCents === null || estimatedCostCents < 0) {
      return { problem: 'The cost is not an amount of money.' };
    }
  }
  return {
    body: {
      title,
      assigneeUserId: typed.assigneeUserId || null,
      dueDate: typed.dueDate || null,
      estimatedCostCents,
    },
  };
}

/** The order with one task moved up (-1) or down (1); null when it cannot go further. */
export function moved(ids: string[], id: string, by: -1 | 1): string[] | null {
  const from = ids.indexOf(id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= ids.length) return null;
  const next = [...ids];
  [next[from], next[to]] = [next[to]!, next[from]!];
  return next;
}

export function progressText(tasks: Pick<Task, 'done' | 'estimatedCostCents'>[]): string {
  if (tasks.length === 0) return 'No tasks yet.';
  const done = tasks.filter((t) => t.done).length;
  const cost = tasks.reduce((sum, t) => sum + (t.estimatedCostCents ?? 0), 0);
  const costs = cost > 0 ? ` · ${formatCents(cost)} across the tasks` : '';
  return `${done} of ${tasks.length} done${costs}`;
}
