/** The board of projects, and the page for one of them. */
import { formatCents, formatDateAU } from '@hha/shared';
import type { Category } from '../accounts-logic.js';
import type { Member } from '../money-logic.js';
import { groupProjects, projectIdFrom, type Project } from '../projects-logic.js';
import type { User } from '../screens.js';
import { Card, ErrorText } from '../ui.js';
import { useLoad, type Api } from '../use-load.js';
import { ProjectDetail } from './ProjectDetail.js';
import { ProjectForm } from './ProjectForm.js';

export interface ProjectContext {
  api: Api;
  me: User;
  members: Member[];
  categories: Category[];
  timezone: string;
  navigate: (to: string) => void;
}

function Board({ context }: { context: ProjectContext }) {
  const { api, navigate } = context;
  const list = useLoad<{ projects: Project[] }>(api, '/api/v1/projects');
  const name = (id: string) => context.members.find((m) => m.id === id)?.displayName ?? 'Someone';

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">Projects</h1>
      <ErrorText>{list.error}</ErrorText>
      {list.data?.projects.length === 0 && <p className="text-sm">No projects yet.</p>}
      {groupProjects(list.data?.projects ?? []).map((group) => (
        <Card key={group.status} title={group.title}>
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {group.projects.map((p) => (
              <li key={p.id} className="py-2 text-sm">
                <a
                  href={`/projects/${p.id}`}
                  className="flex min-h-11 items-center justify-between gap-3 sm:min-h-0"
                  onClick={(e) => {
                    e.preventDefault();
                    navigate(`/projects/${p.id}`);
                  }}
                >
                  <span>
                    <span className="font-medium underline">{p.title}</span>
                    <span className="block text-xs text-slate-500">
                      {name(p.ownerUserId)}
                      {p.priority !== 'normal' && ` · ${p.priority} priority`}
                      {p.targetEnd && ` · by ${formatDateAU(p.targetEnd)}`}
                    </span>
                  </span>
                  {p.estimatedCostCents !== null && (
                    <span className="tabular-nums">{formatCents(p.estimatedCostCents)}</span>
                  )}
                </a>
              </li>
            ))}
          </ul>
        </Card>
      ))}
      <Card title="New project">
        <ProjectForm
          categories={context.categories}
          members={context.members}
          meId={context.me.id}
          submitLabel="Add project"
          onSubmit={async (body) => {
            const res = await api<{ project: Project }>('POST', '/api/v1/projects', body);
            navigate(`/projects/${res.project.id}`);
          }}
        />
      </Card>
    </div>
  );
}

export function Projects(props: {
  api: Api;
  me: User;
  path: string;
  navigate: (to: string) => void;
  timezone: string;
}) {
  const members = useLoad<{ members: Member[] }>(props.api, '/api/v1/members');
  const categories = useLoad<{ categories: Category[] }>(props.api, '/api/v1/categories');
  // The forms take their defaults from these, so wait for them.
  if (!members.data || !categories.data) {
    return <ErrorText>{members.error ?? categories.error}</ErrorText>;
  }
  const context: ProjectContext = {
    api: props.api,
    me: props.me,
    members: members.data.members,
    categories: categories.data.categories,
    timezone: props.timezone,
    navigate: props.navigate,
  };
  const id = projectIdFrom(props.path);
  return id ? <ProjectDetail key={id} context={context} id={id} /> : <Board context={context} />;
}
