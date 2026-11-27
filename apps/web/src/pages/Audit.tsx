import { useCallback, useEffect, useState } from 'react';
import { formatDateTimeAU } from '@hha/shared';
import type { createApi } from '../api.js';
import { auditQuery, changeRows, type AuditFilters } from '../audit-view.js';
import { Button, Card, ErrorText, Field } from '../ui.js';
import { field, useSubmit } from '../use-submit.js';

type Api = ReturnType<typeof createApi>;

interface Entry {
  seq: number;
  occurredAt: string;
  actor: { username: string };
  entity: { type: string; id: string };
  action: string;
  summary: string;
  diff: { before: Record<string, unknown> | null; after: Record<string, unknown> | null };
  entryHash: string;
}

interface Page {
  events: Entry[];
  nextCursor: number | null;
}

interface Verification {
  ok: boolean;
  checked: number;
  problems: { seq: number; message: string }[];
}

const linkStyle =
  'tap rounded-md border border-slate-300 px-3 py-2 text-sm font-medium dark:border-slate-700';

function Row(props: { entry: Entry; timezone: string; onHistory: (e: Entry) => void }) {
  const { entry, timezone } = props;
  const rows = changeRows(entry.diff);
  return (
    <li className="py-2 text-sm">
      <details>
        <summary className="cursor-pointer">
          <span className="font-medium">{entry.summary}</span>
          <span className="block text-xs text-slate-500">
            #{entry.seq} · {formatDateTimeAU(entry.occurredAt, timezone, true)} ·{' '}
            {entry.actor.username} · {entry.action}
          </span>
        </summary>
        <div className="mt-2 space-y-2 pl-4">
          {rows.length > 0 && (
            <div className="overflow-x-auto">
              <table className="text-left text-xs">
                <thead>
                  <tr className="text-slate-500">
                    <th className="pr-4 font-medium">Field</th>
                    <th className="pr-4 font-medium">Before</th>
                    <th className="font-medium">After</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.field}>
                      <td className="pr-4 font-mono">{r.field}</td>
                      <td className="pr-4 break-all">{r.before}</td>
                      <td className="break-all">{r.after}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="font-mono text-xs break-all text-slate-500">{entry.entryHash}</p>
          <Button kind="quiet" onClick={() => props.onHistory(entry)}>
            History of this record
          </Button>
        </div>
      </details>
    </li>
  );
}

export function Audit(props: { api: Api; timezone: string; onVerified: () => void }) {
  const { api, timezone, onVerified } = props;
  const [filters, setFilters] = useState<AuditFilters>({});
  const [record, setRecord] = useState<Entry | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [result, setResult] = useState<Verification | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    (before?: number) => {
      const url = record
        ? `/api/v1/history/${record.entity.type}/${encodeURIComponent(record.entity.id)}${auditQuery({}, before)}`
        : `/api/v1/audit${auditQuery(filters, before)}`;
      setError(null);
      api<Page>('GET', url)
        .then((page) => {
          setEntries((old) => (before ? [...old, ...page.events] : page.events));
          setCursor(page.nextCursor);
        })
        .catch((e: Error) => setError(e.message));
    },
    [api, filters, record],
  );
  useEffect(() => load(), [load]);

  const filter = useSubmit(async (form) => {
    setRecord(null);
    setFilters({
      from: field(form, 'from'),
      to: field(form, 'to'),
      actor: field(form, 'actor'),
      action: field(form, 'action'),
    });
  });
  const verify = () => {
    setChecking(true);
    setResult(null);
    api<Verification>('GET', '/api/v1/audit/verify')
      .then((r) => {
        setResult(r);
        load();
        onVerified();
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setChecking(false));
  };

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">Audit log</h1>

      <Card>
        <div className="flex flex-wrap gap-2">
          <Button onClick={verify} disabled={checking}>
            {checking ? 'Checking…' : 'Verify now'}
          </Button>
          <a
            className={linkStyle}
            href={`/api/v1/audit/export.json${auditQuery(filters)}`}
            download
          >
            Download JSON
          </a>
          <a className={linkStyle} href={`/api/v1/audit/export.csv${auditQuery(filters)}`} download>
            Download CSV
          </a>
          <a className={linkStyle} href="/api/v1/audit/verifier.html" download>
            Offline verifier
          </a>
        </div>
        <p className="mt-2 text-xs text-slate-500">
          Keep a download now and then. A copy you hold is what shows if history is ever rewritten.
          Downloads use the filters below; only an unfiltered one can prove nothing is missing.
        </p>
        {result && (
          <div
            role="status"
            className={`mt-3 rounded-md border p-3 text-sm ${result.ok ? 'border-emerald-500' : 'border-red-500'}`}
          >
            {result.ok
              ? `All ${result.checked.toLocaleString('en-AU')} entries check out.`
              : 'The log does not check out. Keep your earlier downloads and look into it.'}
            <ul>
              {result.problems.slice(0, 10).map((p, i) => (
                <li key={i}>
                  Entry #{p.seq}: {p.message}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>

      <Card title="Filter">
        <form onSubmit={filter.onSubmit} className="grid gap-3 sm:grid-cols-5 sm:items-end">
          <Field label="From" name="from" type="date" />
          <Field label="To" name="to" type="date" />
          <Field label="Person (username)" name="actor" autoCapitalize="none" />
          <Field label="Action" name="action" placeholder="auth.login" autoCapitalize="none" />
          <Button type="submit">Apply</Button>
        </form>
      </Card>

      <Card title={record ? `History of ${record.entity.type}` : 'Entries'}>
        {record && (
          <Button kind="quiet" onClick={() => setRecord(null)}>
            Back to all entries
          </Button>
        )}
        <ErrorText>{error}</ErrorText>
        <ul className="divide-y divide-slate-200 dark:divide-slate-800">
          {entries.map((e) => (
            <Row key={e.seq} entry={e} timezone={timezone} onHistory={setRecord} />
          ))}
        </ul>
        {entries.length === 0 && !error && <p className="text-sm text-slate-500">Nothing here.</p>}
        {cursor && (
          <Button kind="quiet" onClick={() => load(cursor)}>
            Older entries
          </Button>
        )}
      </Card>
    </div>
  );
}
