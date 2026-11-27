/** Who has paid and put in what, and the payments that would even it out. */
import { useState } from 'react';
import { formatCents } from '@hha/shared';
import {
  balanceText,
  contributionsUrl,
  transferText,
  type Contributions,
} from '../contributions-logic.js';
import type { Member } from '../money-logic.js';
import { Button, Card, ErrorText, Field } from '../ui.js';
import { useLoad, type Api } from '../use-load.js';
import { field } from '../use-submit.js';

export function ContributionsPage({ api }: { api: Api }) {
  const [url, setUrl] = useState(contributionsUrl('', ''));
  const report = useLoad<Contributions>(api, url);
  const members = useLoad<{ members: Member[] }>(api, '/api/v1/members');
  const name = (id: string) =>
    members.data?.members.find((m) => m.id === id)?.displayName ?? 'Someone';

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">Contributions</h1>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          setUrl(contributionsUrl(field(form, 'from'), field(form, 'to')));
        }}
      >
        <Field label="From" name="from" type="date" />
        <Field label="To" name="to" type="date" />
        <Button type="submit" kind="quiet">
          Show
        </Button>
      </form>
      <ErrorText>{report.error ?? members.error}</ErrorText>
      <Card title="To settle up">
        {report.data?.transfers.length === 0 && <p className="text-sm">Everyone is square.</p>}
        <ul className="text-sm">
          {report.data?.transfers.map((t) => (
            <li key={`${t.fromUserId}-${t.toUserId}`}>{transferText(t, name)}</li>
          ))}
        </ul>
      </Card>
      <Card title="By person">
        <ul className="divide-y divide-slate-200 dark:divide-slate-800">
          {report.data?.members.map((m) => (
            <li key={m.userId} className="py-3 text-sm">
              <div className="flex justify-between gap-3">
                <span className="font-medium">{name(m.userId)}</span>
                <span className="tabular-nums">{balanceText(m.balanceCents)}</span>
              </div>
              <p className="text-xs text-slate-500">
                Paid for costs {formatCents(m.paidCents)} · Put in {formatCents(m.putInCents)} ·
                Share of costs {formatCents(m.shareCents)}
              </p>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-slate-500">
          What the joint money has over or under is first shared the way the household splits
          things, so a person is only behind if they have put in less than their part.
        </p>
      </Card>
    </div>
  );
}
