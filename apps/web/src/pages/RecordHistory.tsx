/** Everything the audit log says about one record. */
import { useCallback, useEffect, useState } from 'react';
import { formatDateTimeAU } from '@hha/shared';
import { historyUrl, joinHistory } from '../history-logic.js';
import { Button, ErrorText } from '../ui.js';
import type { Api } from '../use-load.js';

interface HistoryEvent {
  seq: number;
  occurredAt: string;
  summary: string;
}

export function RecordHistory(props: { api: Api; type: string; id: string; timezone: string }) {
  const { api, type, id } = props;
  const [events, setEvents] = useState<HistoryEvent[]>([]);
  const [older, setOlder] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    (before: number | null) => {
      api<{ events: HistoryEvent[]; nextCursor: number | null }>(
        'GET',
        historyUrl(type, id, before),
      )
        .then((page) => {
          setEvents((shown) => (before === null ? page.events : joinHistory(shown, page.events)));
          setOlder(page.nextCursor);
          setError(null);
        })
        .catch((e: Error) => setError(e.message));
    },
    [api, type, id],
  );
  useEffect(() => load(null), [load]);

  return (
    <div className="rounded-md bg-slate-100 p-3 text-xs dark:bg-slate-800">
      <ErrorText>{error}</ErrorText>
      <ul className="space-y-1">
        {events.map((e) => (
          <li key={e.seq}>
            {formatDateTimeAU(e.occurredAt, props.timezone)} · {e.summary}{' '}
            <span className="text-slate-500">#{e.seq}</span>
          </li>
        ))}
      </ul>
      {older !== null && (
        <Button kind="quiet" onClick={() => load(older)}>
          Show older
        </Button>
      )}
    </div>
  );
}
