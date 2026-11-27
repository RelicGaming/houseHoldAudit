/** The ledger of bills, expenses and income. Nothing here is ever deleted. */
import { useCallback, useEffect, useState } from 'react';
import { formatCents, formatDateAU } from '@hha/shared';
import { accountLabel, type Account, type Category } from '../accounts-logic.js';
import { upload } from '../api.js';
import {
  entriesUrl,
  entryMark,
  fileSize,
  KIND_LABELS,
  type Entry,
  type Member,
} from '../money-logic.js';
import type { User } from '../screens.js';
import { Button, Card, ErrorText, Field, Select, selectStyle } from '../ui.js';
import { useAction, useLoad, type Api } from '../use-load.js';
import { field } from '../use-submit.js';
import { EntryForm, type Choices } from './EntryForm.js';
import { notesLabel } from '../notes-logic.js';
import { Notes } from './Notes.js';
import { RecordHistory } from './RecordHistory.js';

export function useChoices(api: Api): Choices {
  const accounts = useLoad<{ accounts: Account[] }>(api, '/api/v1/accounts');
  const categories = useLoad<{ categories: Category[] }>(api, '/api/v1/categories');
  const members = useLoad<{ members: Member[] }>(api, '/api/v1/members');
  const projects = useLoad<{ projects: Choices['projects'] }>(api, '/api/v1/projects');
  return {
    projects: projects.data?.projects ?? [],
    accounts: accounts.data?.accounts ?? [],
    categories: categories.data?.categories ?? [],
    members: members.data?.members ?? [],
  };
}

function Receipts(props: {
  api: Api;
  entry: Entry;
  act: (action: () => Promise<unknown>) => void;
}) {
  const { api, entry, act } = props;
  const attach = (file: File) =>
    act(async () => {
      const { attachment } = await upload(file.name, file);
      await api('POST', `/api/v1/attachments/${attachment.id}/links`, { entryId: entry.id });
    });
  return (
    <div className="text-xs">
      <ul>
        {entry.attachments.map((file) => (
          <li key={file.linkId} className="flex items-center gap-2">
            <a href={`/api/v1/attachments/${file.id}`} download className="underline">
              {file.name}
            </a>
            <span className="text-slate-500">{fileSize(file.sizeBytes)}</span>
            <button
              type="button"
              className="underline"
              onClick={() => {
                if (window.confirm(`Remove "${file.name}" from this entry?`)) {
                  act(() => api('DELETE', `/api/v1/attachments/${file.id}/links/${file.linkId}`));
                }
              }}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
      <label className="cursor-pointer underline">
        Attach a receipt
        <input
          type="file"
          className="sr-only"
          accept="application/pdf,image/jpeg,image/png,image/webp,image/heic"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) attach(file);
            e.target.value = '';
          }}
        />
      </label>
    </div>
  );
}

function Row(props: {
  api: Api;
  entry: Entry;
  choices: Choices;
  timezone: string;
  me: User;
  reload: () => void;
}) {
  const { api, entry, choices, reload } = props;
  const [open, setOpen] = useState<'correct' | 'history' | 'notes' | null>(null);
  const { error, act } = useAction(reload);
  const toggle = (panel: 'correct' | 'history' | 'notes') => setOpen(open === panel ? null : panel);
  const mark = entryMark(entry);
  const settled = entry.kind === 'reversal' || entry.reversedByEntryId !== null;
  const name = (id: string) => choices.members.find((m) => m.id === id)?.displayName ?? 'Someone';
  const account = choices.accounts.find((a) => a.id === entry.accountId);
  const category = choices.categories.find((c) => c.id === entry.categoryId)?.name;

  return (
    <li className="space-y-2 py-3 text-sm">
      <div className="flex justify-between gap-3">
        <span className={settled ? 'text-slate-400' : ''}>
          <span className="font-medium">{entry.payee || KIND_LABELS[entry.kind]}</span>
          {mark && <span className="ml-2 rounded border px-1 text-xs">{mark}</span>}
          <span className="block text-xs text-slate-500">
            {formatDateAU(entry.entryDate)} · {KIND_LABELS[entry.kind]}
            {account && ` · ${accountLabel(account)}`}
            {category && ` · ${category}`}
            {entry.paidByUserId && ` · paid by ${name(entry.paidByUserId)}`}
          </span>
          {entry.description && <span className="block text-xs">{entry.description}</span>}
          {entry.projectId && (
            <span className="block text-xs text-slate-500">
              Project: {choices.projects.find((p) => p.id === entry.projectId)?.title ?? '…'}
            </span>
          )}
          {entry.splits.length > 0 && (
            <span className="block text-xs text-slate-500">
              {entry.splits
                .map((s) => `${name(s.userId)} ${formatCents(s.shareCents)}`)
                .join(' · ')}
            </span>
          )}
        </span>
        <span className={`tabular-nums ${entry.amountCents > 0 ? 'text-emerald-700' : ''}`}>
          {formatCents(entry.amountCents)}
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          kind="quiet"
          onClick={() => {
            const description = window.prompt('Description', entry.description);
            if (description !== null) {
              act(() => api('PATCH', `/api/v1/entries/${entry.id}`, { description }));
            }
          }}
        >
          Edit description
        </Button>
        {!settled && (
          <>
            <Button kind="quiet" onClick={() => toggle('correct')}>
              Correct
            </Button>
            <Button
              kind="quiet"
              onClick={() => {
                const reason = window.prompt('Reverse this entry. Why? (optional)', '');
                if (reason !== null) {
                  act(() => api('POST', `/api/v1/entries/${entry.id}/reverse`, { reason }));
                }
              }}
            >
              Reverse
            </Button>
          </>
        )}
        {entry.kind !== 'reversal' && choices.projects.length > 0 && (
          <select
            aria-label="Project"
            className={selectStyle}
            value={entry.projectId ?? ''}
            onChange={(e) => {
              const projectId = e.target.value || null;
              act(() => api('PATCH', `/api/v1/entries/${entry.id}`, { projectId }));
            }}
          >
            <option value="">No project</option>
            {choices.projects
              .filter((p) => p.status !== 'archived' || p.id === entry.projectId)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
          </select>
        )}
        <Button kind="quiet" onClick={() => toggle('notes')}>
          {notesLabel(entry.notes)}
        </Button>
        <Button kind="quiet" onClick={() => toggle('history')}>
          History
        </Button>
      </div>
      <ErrorText>{error}</ErrorText>
      <Receipts api={api} entry={entry} act={act} />
      {open === 'correct' && (
        <EntryForm
          choices={choices}
          initial={entry}
          submitLabel="Save correction"
          onCancel={() => setOpen(null)}
          onSubmit={async (body) => {
            await api('POST', `/api/v1/entries/${entry.id}/correct`, body);
            setOpen(null);
            reload();
          }}
        />
      )}
      {open === 'notes' && (
        <Notes
          context={{ api, me: props.me, members: choices.members, timezone: props.timezone }}
          on={`entry:${entry.id}`}
          onChange={reload}
        />
      )}
      {open === 'history' && (
        <RecordHistory api={api} type="entry" id={entry.id} timezone={props.timezone} />
      )}
    </li>
  );
}

export function Money({ api, timezone, me }: { api: Api; timezone: string; me: User }) {
  const choices = useChoices(api);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [entries, setEntries] = useState<Entry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    (after: string | null = null) => {
      api<{ entries: Entry[]; nextCursor: string | null }>('GET', entriesUrl(filters, after))
        .then((page) => {
          setEntries((shown) => (after ? [...shown, ...page.entries] : page.entries));
          setCursor(page.nextCursor);
          setError(null);
        })
        .catch((e: Error) => setError(e.message));
    },
    [api, filters],
  );
  useEffect(() => load(), [load]);
  const reload = () => load();

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">Money</h1>
      <Card title="Add">
        {choices.accounts.length === 0 ? (
          <p className="text-sm">An admin needs to add an account on the Admin page first.</p>
        ) : (
          <EntryForm
            choices={choices}
            submitLabel="Add entry"
            onSubmit={async (body) => {
              await api('POST', '/api/v1/entries', body);
              reload();
            }}
          />
        )}
      </Card>
      <Card title="Entries">
        <form
          className="mb-3 grid gap-2 sm:grid-cols-5"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            setFilters(
              Object.fromEntries(
                ['q', 'accountId', 'categoryId', 'from', 'to'].map((k) => [k, field(form, k)]),
              ),
            );
          }}
        >
          <Field label="Search" name="q" maxLength={100} />
          <Select label="Account" name="accountId">
            <option value="">All</option>
            {choices.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {accountLabel(a)}
              </option>
            ))}
          </Select>
          <Select label="Category" name="categoryId">
            <option value="">All</option>
            {choices.categories
              .filter((c) => c.appliesTo === 'money')
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </Select>
          <Field label="From" name="from" type="date" />
          <Field label="To" name="to" type="date" />
          <div className="sm:col-span-5">
            <Button type="submit" kind="quiet">
              Filter
            </Button>
          </div>
        </form>
        <ErrorText>{error}</ErrorText>
        {entries.length === 0 && <p className="text-sm text-slate-500">Nothing to show.</p>}
        <ul className="divide-y divide-slate-200 dark:divide-slate-800">
          {entries.map((e) => (
            <Row
              key={e.id}
              api={api}
              entry={e}
              choices={choices}
              timezone={timezone}
              me={me}
              reload={reload}
            />
          ))}
        </ul>
        {cursor && (
          <Button kind="quiet" onClick={() => load(cursor)}>
            Show older
          </Button>
        )}
      </Card>
    </div>
  );
}
