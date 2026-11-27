/** What has been spent on a project, from the ledger, against what was estimated. */
import { formatCents, formatDateAU } from '@hha/shared';
import { entryMark, KIND_LABELS, type Entry } from '../money-logic.js';
import { costText, type Project } from '../projects-logic.js';
import { Card, ErrorText } from '../ui.js';
import { useLoad } from '../use-load.js';
import type { ProjectContext } from './Projects.js';

export function Spending({ context, project }: { context: ProjectContext; project: Project }) {
  const { data, error } = useLoad<{ entries: Entry[] }>(
    context.api,
    `/api/v1/entries?projectId=${project.id}&limit=200`,
  );
  return (
    <Card title="Actual cost">
      <p className="text-sm font-medium">
        {costText(project.actualCostCents, project.estimatedCostCents)}
      </p>
      <ErrorText>{error}</ErrorText>
      <ul className="mt-2 text-sm">
        {data?.entries.map((e) => (
          <li
            key={e.id}
            className={`flex justify-between gap-3 ${e.reversedByEntryId || e.kind === 'reversal' ? 'text-slate-400' : ''}`}
          >
            <span>
              {formatDateAU(e.entryDate)} · {e.payee || KIND_LABELS[e.kind]}
              {entryMark(e) && ` (${entryMark(e)!.toLowerCase()})`}
            </span>
            <span className="tabular-nums">{formatCents(e.amountCents)}</span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-slate-500">
        Mark an expense as being for this project on the Money page.
      </p>
    </Card>
  );
}
