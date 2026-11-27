/** Movements on the loan and offset accounts. */
import { useCallback, useEffect, useState } from 'react';
import { formatCents, formatDateAU, todayIn } from '@hha/shared';
import { accountLabel } from '../accounts-logic.js';
import { entryMark, positiveCents } from '../money-logic.js';
import {
  accountsFor,
  movementRequest,
  repaymentRequest,
  MOVEMENT_KINDS,
  MOVEMENT_LABELS,
  type Movement,
} from '../mortgage-logic.js';
import { Button, Card, ErrorText, Field, Select } from '../ui.js';
import { useAction, type Api } from '../use-load.js';
import { field, useSubmit } from '../use-submit.js';
import type { Choices } from './EntryForm.js';
import { useChoices } from './Money.js';
import { MortgageSummary } from './MortgageSummary.js';
import { RecordHistory } from './RecordHistory.js';

const options = (accounts: Choices['accounts']) =>
  accounts.map((a) => (
    <option key={a.id} value={a.id}>
      {accountLabel(a)}
    </option>
  ));

function MovementForm(props: { api: Api; choices: Choices; onDone: () => void }) {
  const [kind, setKind] = useState('offset_deposit');
  const { accounts, members } = props.choices;
  const { error, busy, onSubmit } = useSubmit(async (form) => {
    const request = movementRequest({
      entryDate: field(form, 'entryDate'),
      kind,
      accountId: field(form, 'accountId'),
      amount: field(form, 'amount'),
      paidBy: field(form, 'paidBy'),
      description: field(form, 'description'),
      intoAccountId: field(form, 'intoAccountId'),
    });
    if (!request.body) throw new Error(request.problem);
    await props.api('POST', '/api/v1/mortgage-offset-entries', request.body);
    form.reset();
    props.onDone();
  });
  return (
    <form onSubmit={onSubmit} className="grid max-w-2xl gap-3 sm:grid-cols-2">
      <Select label="What happened" value={kind} onChange={(e) => setKind(e.target.value)}>
        {Object.entries(MOVEMENT_KINDS).map(([value, { label }]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </Select>
      <Select label="Account" name="accountId">
        {options(accountsFor(kind, accounts))}
      </Select>
      <Field label="Date" name="entryDate" type="date" defaultValue={todayIn()} required />
      <Field label="Amount" name="amount" inputMode="decimal" required />
      {kind === 'offset_deposit' && (
        <Select label="Put in by" name="paidBy" defaultValue="">
          <option value="">The household (not one person)</option>
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.displayName}
            </option>
          ))}
        </Select>
      )}
      {kind === 'redraw' && (
        <Select label="Into" name="intoAccountId" defaultValue="">
          <option value="">Somewhere else</option>
          {options(accountsFor('offset_deposit', accounts))}
        </Select>
      )}
      <Field label="Description" name="description" maxLength={1000} />
      <div className="space-y-2 sm:col-span-2">
        <ErrorText>{error}</ErrorText>
        <Button type="submit" disabled={busy}>
          Record
        </Button>
      </div>
    </form>
  );
}

function RepaymentForm(props: { api: Api; choices: Choices; onDone: () => void }) {
  const { accounts, members } = props.choices;
  const of = (type: string) => accounts.filter((a) => a.type === type && !a.archived);
  const { error, busy, onSubmit } = useSubmit(async (form) => {
    const request = repaymentRequest({
      entryDate: field(form, 'entryDate'),
      loanAccountId: field(form, 'loanAccountId'),
      from: field(form, 'from'),
      amount: field(form, 'amount'),
      principal: field(form, 'principal'),
      interest: field(form, 'interest'),
      extra: field(form, 'extra') === 'on',
      description: field(form, 'description'),
    });
    if (!request.body) throw new Error(request.problem);
    await props.api('POST', '/api/v1/mortgage/repayments', request.body);
    form.reset();
    props.onDone();
  });
  return (
    <form onSubmit={onSubmit} className="grid max-w-2xl gap-3 sm:grid-cols-2">
      <Select label="Loan" name="loanAccountId">
        {options(of('loan'))}
      </Select>
      <Select label="Paid from" name="from">
        {options(of('offset'))}
        {members.map((m) => (
          <option key={m.id} value={`person:${m.id}`}>
            {m.displayName}’s own money
          </option>
        ))}
        <option value="">Somewhere else</option>
      </Select>
      <Field label="Date" name="entryDate" type="date" defaultValue={todayIn()} required />
      <Field label="Amount" name="amount" inputMode="decimal" required />
      <Field label="Of which principal (optional)" name="principal" inputMode="decimal" />
      <Field label="Of which interest (optional)" name="interest" inputMode="decimal" />
      <Field label="Description" name="description" maxLength={1000} />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="extra" /> An extra repayment
      </label>
      <div className="space-y-2 sm:col-span-2">
        <ErrorText>{error}</ErrorText>
        <Button type="submit" disabled={busy}>
          Record repayment
        </Button>
      </div>
    </form>
  );
}

function Row(props: {
  api: Api;
  row: Movement;
  choices: Choices;
  timezone: string;
  reload: () => void;
}) {
  const { api, row, choices } = props;
  const [history, setHistory] = useState(false);
  const { error, act } = useAction(props.reload);
  const account = choices.accounts.find((a) => a.id === row.accountId);
  const person = choices.members.find((m) => m.id === row.paidByUserId)?.displayName;
  const mark = entryMark(row);
  const settled = row.kind === 'reversal' || row.reversedByEntryId !== null;
  const url = `/api/v1/mortgage-offset-entries/${row.id}`;

  const correct = () => {
    const amount = window.prompt('The right amount', (Math.abs(row.amountCents) / 100).toFixed(2));
    if (amount === null) return;
    const date = window.prompt('The right date (YYYY-MM-DD)', row.entryDate);
    if (date === null) return;
    act(async () => {
      const amountCents = positiveCents(amount);
      if (amountCents === null) throw new Error('Not an amount.');
      const unchanged = amountCents === Math.abs(row.amountCents);
      await api('POST', `${url}/correct`, {
        entryDate: date,
        amountCents,
        description: row.description,
        paidByUserId: row.paidByUserId,
        // The statement's split only still holds when the amount does.
        ...(unchanged && {
          principalCents: row.principalCents,
          interestCents: row.interestCents,
        }),
      });
    });
  };

  return (
    <li className="space-y-2 py-3 text-sm">
      <div className="flex justify-between gap-3">
        <span className={settled ? 'text-slate-400' : ''}>
          <span className="font-medium">{MOVEMENT_LABELS[row.kind]}</span>
          {mark && row.kind !== 'reversal' && (
            <span className="ml-2 rounded border px-1 text-xs">{mark}</span>
          )}
          <span className="block text-xs text-slate-500">
            {formatDateAU(row.entryDate)}
            {account && ` · ${accountLabel(account)}`}
            {person && ` · by ${person}`}
            {row.principalCents !== null &&
              ` · principal ${formatCents(row.principalCents)}, interest ${formatCents(row.interestCents ?? 0)}`}
            {row.financialEntryId && ' · from an expense'}
          </span>
          {row.description && <span className="block text-xs">{row.description}</span>}
        </span>
        <span className="tabular-nums">{formatCents(row.amountCents)}</span>
      </div>
      <div className="flex flex-wrap gap-2">
        {!settled && !row.financialEntryId && (
          <>
            <Button kind="quiet" onClick={correct}>
              Correct
            </Button>
            <Button
              kind="quiet"
              onClick={() => {
                const reason = window.prompt('Reverse this. Why? (optional)', '');
                if (reason !== null) act(() => api('POST', `${url}/reverse`, { reason }));
              }}
            >
              Reverse
            </Button>
          </>
        )}
        <Button kind="quiet" onClick={() => setHistory(!history)}>
          History
        </Button>
      </div>
      <ErrorText>{error}</ErrorText>
      {history && (
        <RecordHistory api={api} type="mortgage_entry" id={row.id} timezone={props.timezone} />
      )}
    </li>
  );
}

export function Mortgage({ api, timezone }: { api: Api; timezone: string }) {
  const choices = useChoices(api);
  const [rows, setRows] = useState<Movement[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    (after: string | null = null) => {
      api<{ entries: Movement[]; nextCursor: string | null }>(
        'GET',
        `/api/v1/mortgage-offset-entries${after ? `?cursor=${after}` : ''}`,
      )
        .then((page) => {
          setRows((shown) => (after ? [...shown, ...page.entries] : page.entries));
          setCursor(page.nextCursor);
          setError(null);
        })
        .catch((e: Error) => setError(e.message));
    },
    [api],
  );
  useEffect(() => load(), [load]);
  const reload = () => load();
  const ready = choices.accounts.some((a) => a.type === 'loan' || a.type === 'offset');

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">Mortgage & offset</h1>
      {ready && (
        <MortgageSummary
          api={api}
          accounts={choices.accounts}
          version={`${rows.length}-${rows[0]?.id ?? ''}`}
        />
      )}
      {!ready ? (
        <p className="text-sm">
          An admin needs to add the loan and offset accounts on the Admin page first.
        </p>
      ) : (
        <>
          <Card title="Repayment">
            <RepaymentForm api={api} choices={choices} onDone={reload} />
          </Card>
          <Card title="Other movements">
            <MovementForm api={api} choices={choices} onDone={reload} />
            <p className="mt-2 text-xs text-slate-500">
              Bills and expenses paid from the offset are added on the Expenses tab; their
              withdrawals appear here by themselves.
            </p>
          </Card>
        </>
      )}
      <Card title="Movements">
        <ErrorText>{error}</ErrorText>
        {rows.length === 0 && <p className="text-sm text-slate-500">Nothing yet.</p>}
        <ul className="divide-y divide-slate-200 dark:divide-slate-800">
          {rows.map((row) => (
            <Row
              key={row.id}
              api={api}
              row={row}
              choices={choices}
              timezone={timezone}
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
