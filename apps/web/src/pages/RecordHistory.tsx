/** Everything the audit log says about one record. */
import { formatDateTimeAU } from '@hha/shared';
import { useLoad, type Api } from '../use-load.js';
import { ErrorText } from '../ui.js';

interface HistoryEvent {
  seq: number;
  occurredAt: string;
  summary: string;
}

export function RecordHistory(props: { api: Api; type: string; id: string; timezone: string }) {
  const { data, error } = useLoad<{ events: HistoryEvent[] }>(
    props.api,
    `/api/v1/history/${props.type}/${props.id}`,
  );
  return (
    <div className="rounded-md bg-slate-100 p-3 text-xs dark:bg-slate-800">
      <ErrorText>{error}</ErrorText>
      <ul className="space-y-1">
        {data?.events.map((e) => (
          <li key={e.seq}>
            {formatDateTimeAU(e.occurredAt, props.timezone)} · {e.summary}{' '}
            <span className="text-slate-500">#{e.seq}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
