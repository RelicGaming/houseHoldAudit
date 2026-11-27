import type { MouseEvent, ReactNode } from 'react';
import { formatCents, formatDateAU, formatDateTimeAU } from '@hha/shared';
import { billLine, chainLine, moneyRows, voteLine, type Dashboard } from '../dashboard-logic.js';
import type { Health } from '../status.js';
import { Card, ErrorText } from '../ui.js';
import { useLoad, type Api } from '../use-load.js';

const muted = 'text-sm text-slate-500';

export function Home(props: {
  api: Api;
  name: string;
  timezone: string;
  health: Health | null;
  /** Why the server cannot be reached, if it cannot. */
  error: string | null;
  navigate: (to: string) => void;
}) {
  const { api, health, timezone, navigate } = props;
  const { data, error } = useLoad<Dashboard>(api, '/api/v1/dashboard');
  const link = (to: string, children: ReactNode) => (
    <a
      href={to}
      className="font-medium underline-offset-2 hover:underline"
      onClick={(e: MouseEvent) => {
        e.preventDefault();
        navigate(to);
      }}
    >
      {children}
    </a>
  );

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Welcome home, {props.name}</h1>
        {data && (
          <p className="mt-1 text-slate-600 dark:text-slate-400">
            Today is {formatDateAU(data.today)}.
          </p>
        )}
      </div>
      <ErrorText>{props.error ? `Can't reach the server: ${props.error}` : error}</ErrorText>
      {!data && !error && <p className={muted}>Loading…</p>}
      {data && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Card title="Waiting for your vote">
            {data.votes.length === 0 && <p className={muted}>Nothing to vote on.</p>}
            <ul className="space-y-2 text-sm">
              {data.votes.map((v) => (
                <li key={v.projectId}>
                  {link(`/projects/${v.projectId}`, v.title)}
                  <p className="text-xs text-slate-500">{voteLine(v, timezone)}</p>
                </li>
              ))}
            </ul>
          </Card>
          <Card title="Bills in the next 14 days">
            {data.bills.length === 0 && <p className={muted}>Nothing due.</p>}
            <ul className="space-y-2 text-sm">
              {data.bills.map((b) => (
                <li key={b.instanceId}>
                  {link('/bills', b.name)}
                  <p
                    className={`text-xs ${b.overdue ? 'font-medium text-red-700 dark:text-red-400' : 'text-slate-500'}`}
                  >
                    {billLine(b)}
                  </p>
                </li>
              ))}
            </ul>
          </Card>
          <Card title="Money">
            {moneyRows(data.money).length === 0 && <p className={muted}>No joint accounts yet.</p>}
            <dl className="space-y-1 text-sm">
              {moneyRows(data.money).map(([label, amount]) => (
                <div key={label} className="flex justify-between gap-3">
                  <dt>{label}</dt>
                  <dd className="tabular-nums">{amount}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-3 text-sm">{link('/money', 'Open the ledger')}</p>
          </Card>
          <Card title="Who owes whom">
            {data.transfers.length === 0 && <p className={muted}>Everyone is square.</p>}
            <ul className="space-y-1 text-sm">
              {data.transfers.map((t) => (
                <li key={`${t.fromName}-${t.toName}`}>
                  {t.fromName} pays {t.toName} {formatCents(t.amountCents)}
                </li>
              ))}
            </ul>
            <p className="mt-3 text-sm">{link('/contributions', 'See contributions')}</p>
          </Card>
          <Card title="Recent activity">
            <ul className="space-y-2 text-sm">
              {data.activity.map((a) => (
                <li key={a.seq}>
                  {a.summary}
                  <p className="text-xs text-slate-500">
                    {formatDateTimeAU(a.occurredAt, timezone)} · {a.actorUsername}
                  </p>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-sm">{link('/audit', 'See the whole audit log')}</p>
          </Card>
          <Card title="Audit log">
            <p
              className={`text-sm ${data.chain.ok === false ? 'font-medium text-red-700 dark:text-red-400' : ''}`}
            >
              {chainLine(data.chain, timezone)}
            </p>
            {health?.head && (
              <p className="mt-2 break-all font-mono text-xs text-slate-500">
                #{health.head.seq.toLocaleString('en-AU')} {health.head.entry_hash}
              </p>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
