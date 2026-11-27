/** The three things worth doing from anywhere: record money, leave a note, cast a vote. */
import type { Dashboard } from '../dashboard-logic.js';
import { AppLink } from '../link.js';
import { noteProjects } from '../nav.js';
import { kindsFor } from '../notes-logic.js';
import { Button, Card, ErrorText, Field, Select } from '../ui.js';
import { useLoad, type Api } from '../use-load.js';
import { field, useSubmit } from '../use-submit.js';

export function QuickAdd({ api, navigate }: { api: Api; navigate: (to: string) => void }) {
  const projects = useLoad<{ projects: { id: string; title: string; status: string }[] }>(
    api,
    '/api/v1/projects',
  );
  const home = useLoad<Dashboard>(api, '/api/v1/dashboard');
  const choices = noteProjects(projects.data?.projects ?? []);
  const note = useSubmit(async (form) => {
    const projectId = field(form, 'projectId');
    await api('POST', '/api/v1/notes', {
      on: `project:${projectId}`,
      kind: field(form, 'kind'),
      body: field(form, 'body'),
      parentNoteId: null,
    });
    navigate(`/projects/${projectId}`);
  });

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">Quick add</h1>
      <ErrorText>{projects.error ?? home.error}</ErrorText>
      <Card title="Money">
        <AppLink to="/money" navigate={navigate}>
          Add an expense or income
        </AppLink>
      </Card>
      <Card title="Note on a project">
        {projects.data && choices.length === 0 ? (
          <p className="text-sm text-slate-500">There is no project to put a note on yet.</p>
        ) : (
          <form onSubmit={note.onSubmit} className="space-y-3">
            <Select label="Project" name="projectId" required>
              {choices.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </Select>
            <Select label="Kind" name="kind">
              {Object.entries(kindsFor('project:')).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
            <Field label="Note" name="body" required maxLength={5000} />
            <Button type="submit" disabled={note.busy || choices.length === 0}>
              Add note
            </Button>
            <ErrorText>{note.error}</ErrorText>
          </form>
        )}
      </Card>
      <Card title="Vote">
        {home.data?.votes.length === 0 && (
          <p className="text-sm text-slate-500">Nothing is waiting for your vote.</p>
        )}
        <ul className="text-sm">
          {home.data?.votes.map((v) => (
            <li key={v.projectId}>
              <AppLink to={`/projects/${v.projectId}`} navigate={navigate} className="block py-3">
                Vote on “{v.title}”
              </AppLink>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
