/** One project: what it is, where it is up to, and what can happen next. */
import { useState } from 'react';
import { formatCents, formatDateAU, manualMoves } from '@hha/shared';
import { noteStatus, pinnedSummary, type Note } from '../notes-logic.js';
import { moveLabel, STATUS_LABELS, type Project } from '../projects-logic.js';
import { Button, Card, ErrorText } from '../ui.js';
import { useAction, useLoad } from '../use-load.js';
import { Notes } from './Notes.js';
import { ProjectForm } from './ProjectForm.js';
import { RecordHistory } from './RecordHistory.js';
import { Spending } from './Spending.js';
import type { ProjectContext } from './Projects.js';
import { Tasks } from './Tasks.js';
import { Voting } from './Voting.js';

export function ProjectDetail({ context, id }: { context: ProjectContext; id: string }) {
  const { api, members, categories, navigate } = context;
  const url = `/api/v1/projects/${id}`;
  const { data, error, reload } = useLoad<{ project: Project }>(api, url);
  const action = useAction(reload);
  const [editing, setEditing] = useState(false);
  const [tab, setTab] = useState<'overview' | 'history'>('overview');
  // Counts changes to notes, so the pins are fetched again.
  const [noted, setNoted] = useState(0);
  const notesChanged = () => setNoted((n) => n + 1);
  const pins = useLoad<{ notes: Note[] }>(api, `${url}/open-notes?v=${noted}`);
  const project = data?.project;
  if (!project) return <ErrorText>{error}</ErrorText>;

  const owner = members.find((m) => m.id === project.ownerUserId)?.displayName ?? 'Someone';
  const category = categories.find((c) => c.id === project.categoryId)?.name;

  return (
    <div className="space-y-4">
      <a
        href="/projects"
        className="tap text-sm underline"
        onClick={(e) => {
          e.preventDefault();
          navigate('/projects');
        }}
      >
        All projects
      </a>
      <h1 className="text-2xl font-semibold tracking-tight">{project.title}</h1>
      <p className="text-sm text-slate-500">
        {STATUS_LABELS[project.status]} · driven by {owner}
        {category && ` · ${category}`}
        {project.priority !== 'normal' && ` · ${project.priority} priority`}
        {project.targetStart && ` · from ${formatDateAU(project.targetStart)}`}
        {project.targetEnd && ` · by ${formatDateAU(project.targetEnd)}`}
      </p>
      <ErrorText>{error ?? action.error ?? pins.error}</ErrorText>

      <div className="flex gap-1" role="tablist">
        {(['overview', 'history'] as const).map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            aria-selected={tab === name}
            onClick={() => setTab(name)}
            className={`rounded-md px-3 py-1.5 text-sm ${tab === name ? 'bg-brand-50 font-medium text-brand-800 dark:bg-slate-800 dark:text-white' : ''}`}
          >
            {name === 'overview' ? 'Overview' : 'History'}
          </button>
        ))}
      </div>

      {tab === 'history' ? (
        <RecordHistory api={api} type="project" id={id} timezone={context.timezone} />
      ) : (
        <>
          {pinnedSummary(pins.data?.notes ?? []) && (
            <Card title={pinnedSummary(pins.data!.notes)!}>
              <ul className="space-y-1 text-sm">
                {pins.data!.notes.map((n) => (
                  <li key={n.id}>
                    <span className="font-medium">{noteStatus(n)}</span>
                    {n.taskId && <span className="text-slate-500"> (on a task)</span>}: {n.body}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card title="Scope and cost">
            {editing ? (
              <ProjectForm
                categories={categories}
                members={members}
                meId={context.me.id}
                initial={project}
                submitLabel="Save"
                onCancel={() => setEditing(false)}
                onSubmit={async (body) => {
                  await api('PATCH', url, body);
                  setEditing(false);
                  reload();
                }}
              />
            ) : (
              <div className="space-y-2 text-sm">
                <p className="whitespace-pre-wrap">
                  {project.description || 'No scope written yet.'}
                </p>
                <p>
                  Estimate:{' '}
                  {project.estimatedCostCents === null
                    ? 'not known'
                    : formatCents(project.estimatedCostCents)}
                </p>
                {project.status !== 'archived' && (
                  <Button kind="quiet" onClick={() => setEditing(true)}>
                    Edit
                  </Button>
                )}
              </div>
            )}
          </Card>

          <Spending context={context} project={project} />

          <Voting context={context} project={project} onChange={reload} />

          <Tasks
            context={context}
            projectId={id}
            locked={project.status === 'archived'}
            onNotesChange={notesChanged}
          />

          <Card title="Discussion">
            <Notes context={context} on={`project:${id}`} onChange={notesChanged} />
          </Card>

          {manualMoves(project.status).length > 0 && (
            <div className="flex flex-wrap gap-2">
              {manualMoves(project.status).map((to) => (
                <Button
                  key={to}
                  kind="quiet"
                  onClick={() => {
                    if (to !== 'archived' || window.confirm('Archive this project?')) {
                      action.act(() => api('POST', `${url}/status`, { to }));
                    }
                  }}
                >
                  {moveLabel(to)}
                </Button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
