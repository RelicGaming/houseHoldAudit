/** A project's checklist. */
import { useState } from 'react';
import { formatCents, formatDateAU } from '@hha/shared';
import { moved, progressText, taskRequest, type Task } from '../tasks-logic.js';
import { Button, Card, ErrorText, Field, Select } from '../ui.js';
import { useAction, useLoad } from '../use-load.js';
import { field, useSubmit } from '../use-submit.js';
import { Notes } from './Notes.js';
import type { ProjectContext } from './Projects.js';

export function Tasks(props: {
  context: ProjectContext;
  projectId: string;
  locked: boolean;
  onNotesChange: () => void;
}) {
  const { api, members } = props.context;
  const [talking, setTalking] = useState<string | null>(null);
  const url = `/api/v1/projects/${props.projectId}/tasks`;
  const { data, error, reload } = useLoad<{ tasks: Task[] }>(api, url);
  const action = useAction(reload);
  const tasks = data?.tasks ?? [];
  const ids = tasks.map((t) => t.id);
  const name = (id: string | null) => members.find((m) => m.id === id)?.displayName;
  const change = (id: string, body: object) =>
    action.act(() => api('PATCH', `/api/v1/tasks/${id}`, body));
  const move = (id: string, by: -1 | 1) => {
    const taskIds = moved(ids, id, by);
    if (taskIds) action.act(() => api('POST', `${url}/reorder`, { taskIds }));
  };
  const add = useSubmit(async (form) => {
    const request = taskRequest({
      title: field(form, 'title'),
      assigneeUserId: field(form, 'assigneeUserId'),
      dueDate: field(form, 'dueDate'),
      estimate: field(form, 'estimate'),
    });
    if (!request.body) throw new Error(request.problem);
    await api('POST', url, request.body);
    form.reset();
    reload();
  });

  return (
    <Card title="Tasks">
      <p className="text-xs text-slate-500">{progressText(tasks)}</p>
      <ErrorText>{error ?? action.error}</ErrorText>
      <ul className="divide-y divide-slate-200 dark:divide-slate-800">
        {tasks.map((task, i) => (
          <li key={task.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={task.done}
                disabled={props.locked}
                onChange={(e) => change(task.id, { done: e.target.checked })}
              />
              <span>
                <span className={task.done ? 'text-slate-400 line-through' : ''}>{task.title}</span>
                <span className="block text-xs text-slate-500">
                  {[
                    name(task.assigneeUserId),
                    task.dueDate && `by ${formatDateAU(task.dueDate)}`,
                    task.estimatedCostCents !== null && formatCents(task.estimatedCostCents),
                    task.done && `done by ${name(task.doneBy) ?? 'someone'}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
            </label>
            <button
              type="button"
              className="text-xs underline"
              onClick={() => setTalking(talking === task.id ? null : task.id)}
            >
              Notes
            </button>
            {!props.locked && (
              <span className="flex gap-1">
                <Button
                  kind="quiet"
                  aria-label={`Move "${task.title}" up`}
                  disabled={i === 0}
                  onClick={() => move(task.id, -1)}
                >
                  ↑
                </Button>
                <Button
                  kind="quiet"
                  aria-label={`Move "${task.title}" down`}
                  disabled={i === tasks.length - 1}
                  onClick={() => move(task.id, 1)}
                >
                  ↓
                </Button>
                <Button
                  kind="quiet"
                  onClick={() => {
                    const title = window.prompt('Task', task.title);
                    if (title) change(task.id, { title });
                  }}
                >
                  Rename
                </Button>
                <Button
                  kind="quiet"
                  onClick={() => {
                    if (window.confirm(`Remove "${task.title}"?`)) {
                      change(task.id, { removed: true });
                    }
                  }}
                >
                  Remove
                </Button>
              </span>
            )}
            {talking === task.id && (
              <div className="w-full">
                <Notes
                  context={props.context}
                  on={`task:${task.id}`}
                  onChange={props.onNotesChange}
                />
              </div>
            )}
          </li>
        ))}
      </ul>
      {!props.locked && (
        <form onSubmit={add.onSubmit} className="mt-3 grid max-w-2xl gap-3 sm:grid-cols-2">
          <Field label="New task" name="title" required maxLength={200} />
          <Select label="Who" name="assigneeUserId" defaultValue="">
            <option value="">Nobody yet</option>
            {members
              .filter((m) => m.active)
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.displayName}
                </option>
              ))}
          </Select>
          <Field label="Due (optional)" name="dueDate" type="date" />
          <Field label="Cost (optional)" name="estimate" inputMode="decimal" />
          <div className="sm:col-span-2">
            <ErrorText>{add.error}</ErrorText>
            <Button type="submit" disabled={add.busy}>
              Add task
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
