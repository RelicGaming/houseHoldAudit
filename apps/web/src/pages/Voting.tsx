/** The vote on a project: opening it, casting, the tally, and what was said before. */
import { useState } from 'react';
import { formatDateTimeAU, type Choice } from '@hha/shared';
import type { Project } from '../projects-logic.js';
import { Button, Card, ErrorText, Field, selectStyle } from '../ui.js';
import { useAction, useLoad } from '../use-load.js';
import { field, useSubmit } from '../use-submit.js';
import {
  canDrive,
  CHOICE_LABELS,
  reasonAfterChoosing,
  tallyText,
  voteRequest,
  type VotePanelData,
} from '../voting-logic.js';
import type { ProjectContext } from './Projects.js';

function CastVote(props: {
  mine: VotePanelData['votes'][number] | undefined;
  onCast: (body: Record<string, string>) => Promise<unknown>;
}) {
  const { mine } = props;
  const [choice, setChoice] = useState(mine?.choice ?? 'approve');
  const [reason, setReason] = useState(mine?.rationale ?? '');
  const { error, busy, onSubmit } = useSubmit(async () => {
    const request = voteRequest(choice, reason);
    if (!request.body) throw new Error(request.problem);
    await props.onCast(request.body);
  });
  return (
    <form onSubmit={onSubmit} className="max-w-md space-y-2">
      <fieldset className="space-y-1 text-sm">
        <legend className="font-medium">{mine ? 'Change your vote' : 'Your vote'}</legend>
        {Object.entries(CHOICE_LABELS).map(([value, label]) => (
          <label key={value} className="flex items-center gap-2">
            <input
              type="radio"
              name="choice"
              value={value}
              checked={choice === value}
              onChange={() => {
                setChoice(value);
                setReason(reasonAfterChoosing(value, reason, mine));
              }}
            />
            {label}
          </label>
        ))}
      </fieldset>
      <label className="block text-sm">
        <span className="mb-1 block font-medium">Reason or conditions</span>
        <textarea
          rows={2}
          maxLength={2000}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className={`w-full ${selectStyle}`}
        />
      </label>
      <ErrorText>{error}</ErrorText>
      <Button type="submit" disabled={busy}>
        Save vote
      </Button>
    </form>
  );
}

export function Voting(props: { context: ProjectContext; project: Project; onChange: () => void }) {
  const { context, project, onChange } = props;
  const { api, me, members, timezone } = context;
  const url = `/api/v1/projects/${project.id}`;
  // Asked for again whenever the project moves.
  const panel = useLoad<VotePanelData>(
    api,
    `${url}/votes?v=${project.status}-${project.votingRound}`,
  );
  const reload = () => {
    panel.reload();
    onChange();
  };
  const action = useAction(reload);
  const open = project.status === 'open';
  const name = (id: string) => members.find((m) => m.id === id)?.displayName ?? 'Someone';
  const current = panel.data?.votes.filter((v) => !v.stale) ?? [];
  const stale = panel.data?.votes.filter((v) => v.stale) ?? [];
  const mine = current.find((v) => v.userId === me.id);

  const start = useSubmit(async (form) => {
    await api('POST', `${url}/open-vote`, { closesOn: field(form, 'closesOn') || null });
    reload();
  });
  const line = (v: VotePanelData['votes'][number]) => (
    <li key={`${v.round}-${v.userId}`}>
      <span className="font-medium">{name(v.userId)}</span>: {CHOICE_LABELS[v.choice as Choice]}
      {v.rationale && <span className="block text-xs">{v.rationale}</span>}
    </li>
  );

  if (project.status === 'draft' && !canDrive(project, me) && stale.length === 0) return null;
  return (
    <Card title="Vote">
      <ErrorText>{panel.error ?? action.error}</ErrorText>
      {open && panel.data && (
        <p className="text-sm font-medium">
          {tallyText(panel.data)}
          {project.voteClosesAt && (
            <span className="block text-xs text-slate-500">
              Closes {formatDateTimeAU(project.voteClosesAt, timezone)}
            </span>
          )}
        </p>
      )}
      {project.votingRound > 0 && <ul className="my-2 space-y-1 text-sm">{current.map(line)}</ul>}

      {open && panel.data?.eligible.includes(me.id) && (
        <CastVote
          // A new form once the saved vote changes, so it starts from that.
          key={`${project.votingRound}-${mine?.choice}-${mine?.rationale}`}
          mine={mine}
          onCast={async (body) => {
            await api('PUT', `${url}/votes/me`, body);
            reload();
          }}
        />
      )}

      {open && canDrive(project, me) && (
        <p className="mt-3">
          <Button
            kind="quiet"
            onClick={() => {
              if (window.confirm('Withdraw it? That counts as not approved.')) {
                action.act(() => api('POST', `${url}/withdraw`));
              }
            }}
          >
            Withdraw from the vote
          </Button>
        </p>
      )}

      {project.status === 'draft' && canDrive(project, me) && (
        <form onSubmit={start.onSubmit} className="flex flex-wrap items-end gap-3">
          <Field label="Closes on (optional)" name="closesOn" type="date" />
          <Button type="submit" disabled={start.busy}>
            Open for vote
          </Button>
          <ErrorText>{start.error}</ErrorText>
        </form>
      )}

      {stale.length > 0 && (
        <details className="mt-3 text-sm text-slate-500">
          <summary>Earlier rounds (no longer count)</summary>
          <ul className="mt-1 space-y-1">{stale.map(line)}</ul>
        </details>
      )}
    </Card>
  );
}
