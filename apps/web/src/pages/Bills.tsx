/** What is due, what is late, and the recurring bills behind them. */
import { useState } from 'react';
import { formatCents, formatDateAU, todayIn } from '@hha/shared';
import { accountLabel } from '../accounts-logic.js';
import {
  billRequest,
  dueState,
  FREQUENCY_LABELS,
  groupInstances,
  type Bill,
  type BillInstance,
} from '../bills-logic.js';
import { positiveCents } from '../money-logic.js';
import type { User } from '../screens.js';
import { Button, Card, ErrorText, Field, Select } from '../ui.js';
import { useAction, useLoad, type Api } from '../use-load.js';
import { field, useSubmit } from '../use-submit.js';
import type { Choices } from './EntryForm.js';
import { useChoices } from './Money.js';
import { notesLabel } from '../notes-logic.js';
import { Notes } from './Notes.js';
import { RecordHistory } from './RecordHistory.js';

const payable = (choices: Choices) =>
  choices.accounts.filter((a) => !a.archived && a.type !== 'loan');

function PayForm(props: {
  api: Api;
  instance: BillInstance;
  bill: Bill | undefined;
  choices: Choices;
  onDone: () => void;
}) {
  const { instance, bill } = props;
  const left = instance.amountDueCents - instance.paidCents;
  const { error, busy, onSubmit } = useSubmit(async (form) => {
    const amountCents = positiveCents(field(form, 'amount'));
    if (amountCents === null) throw new Error('Give an amount of more than $0.00.');
    const paidBy = field(form, 'paidBy');
    await props.api('POST', `/api/v1/bill-instances/${instance.id}/pay`, {
      entryDate: field(form, 'entryDate'),
      accountId: field(form, 'accountId'),
      amountCents,
      description: field(form, 'description'),
      ...(paidBy && { paidByUserId: paidBy }),
      projectId: field(form, 'projectId') || null,
    });
    props.onDone();
  });
  return (
    <form onSubmit={onSubmit} className="grid max-w-2xl gap-3 sm:grid-cols-2">
      <Field
        label="Amount"
        name="amount"
        inputMode="decimal"
        defaultValue={(Math.max(left, 0) / 100).toFixed(2)}
        required
      />
      <Field label="Paid on" name="entryDate" type="date" defaultValue={todayIn()} required />
      <Select label="From" name="accountId" defaultValue={bill?.defaultAccountId ?? undefined}>
        {payable(props.choices).map((a) => (
          <option key={a.id} value={a.id}>
            {accountLabel(a)}
          </option>
        ))}
      </Select>
      <Select label="Who paid" name="paidBy" defaultValue="">
        <option value="">The account’s usual payer</option>
        {props.choices.members.map((m) => (
          <option key={m.id} value={m.id}>
            {m.displayName}
          </option>
        ))}
      </Select>
      <Field label="Description" name="description" maxLength={1000} />
      {props.choices.projects.length > 0 && (
        <Select label="For a project" name="projectId" defaultValue="">
          <option value="">No</option>
          {props.choices.projects
            .filter((p) => p.status !== 'archived')
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
        </Select>
      )}
      <div className="space-y-2 sm:col-span-2">
        <ErrorText>{error}</ErrorText>
        <Button type="submit" disabled={busy}>
          Record payment
        </Button>
      </div>
    </form>
  );
}

function Due(props: {
  api: Api;
  instance: BillInstance;
  bill: Bill | undefined;
  choices: Choices;
  timezone: string;
  me: User;
  reload: () => void;
}) {
  const { api, instance, reload } = props;
  const [open, setOpen] = useState<'pay' | 'history' | 'notes' | null>(null);
  const { error, act } = useAction(reload);
  const url = `/api/v1/bill-instances/${instance.id}`;
  const toggle = (panel: 'pay' | 'history' | 'notes') => setOpen(open === panel ? null : panel);

  return (
    <li className="space-y-2 py-3 text-sm">
      <div className="flex justify-between gap-3">
        <span>
          <span className="font-medium">{instance.name}</span>
          <span className="block text-xs text-slate-500">
            Due {formatDateAU(instance.dueDate)} ·{' '}
            <span className={instance.overdue ? 'font-semibold text-red-700' : ''}>
              {dueState(instance)}
            </span>
            {instance.skipReason && ` · ${instance.skipReason}`}
          </span>
        </span>
        <span className="tabular-nums">{formatCents(instance.amountDueCents)}</span>
      </div>
      <div className="flex flex-wrap gap-2">
        {instance.status !== 'paid' && (
          <>
            <Button onClick={() => toggle('pay')}>Pay</Button>
            <Button
              kind="quiet"
              onClick={() => {
                const typed = window.prompt(
                  'Amount due this time',
                  (instance.amountDueCents / 100).toFixed(2),
                );
                if (typed === null) return;
                act(async () => {
                  const amountDueCents = positiveCents(typed);
                  if (amountDueCents === null) throw new Error('Not an amount.');
                  await api('PATCH', url, { amountDueCents });
                });
              }}
            >
              Change amount
            </Button>
          </>
        )}
        {instance.status === 'upcoming' && (
          <Button
            kind="quiet"
            onClick={() => {
              const reason = window.prompt('Why is this one being skipped?', '');
              if (reason) act(() => api('POST', `${url}/skip`, { reason }));
            }}
          >
            Skip
          </Button>
        )}
        <Button kind="quiet" onClick={() => toggle('notes')}>
          Bill {notesLabel(props.bill?.notes).toLowerCase()}
        </Button>
        <Button kind="quiet" onClick={() => toggle('history')}>
          History
        </Button>
      </div>
      <ErrorText>{error}</ErrorText>
      {open === 'pay' && (
        <PayForm
          api={api}
          instance={instance}
          bill={props.bill}
          choices={props.choices}
          onDone={() => {
            setOpen(null);
            reload();
          }}
        />
      )}
      {open === 'notes' && (
        <Notes
          context={{
            api,
            me: props.me,
            members: props.choices.members,
            timezone: props.timezone,
          }}
          on={`bill:${instance.billId}`}
          onChange={reload}
        />
      )}
      {open === 'history' && (
        <RecordHistory api={api} type="bill_instance" id={instance.id} timezone={props.timezone} />
      )}
    </li>
  );
}

function BillForm(props: { api: Api; choices: Choices; onDone: () => void }) {
  const [splitMode, setSplitMode] = useState('household_default');
  const { choices } = props;
  const people = choices.members.filter((m) => m.active);
  const { error, busy, onSubmit } = useSubmit(async (form) => {
    const request = billRequest({
      name: field(form, 'name'),
      payee: field(form, 'payee'),
      categoryId: field(form, 'categoryId'),
      defaultAccountId: field(form, 'defaultAccountId'),
      frequency: field(form, 'frequency'),
      anchorDate: field(form, 'anchorDate'),
      amount: field(form, 'amount'),
      splitMode,
      shares: Object.fromEntries(people.map((m) => [m.id, field(form, `share-${m.id}`)])),
      remindDaysBefore: field(form, 'remindDaysBefore'),
    });
    if (!request.body) throw new Error(request.problem);
    await props.api('POST', '/api/v1/bills', request.body);
    form.reset();
    setSplitMode('household_default');
    props.onDone();
  });
  return (
    <form onSubmit={onSubmit} className="grid max-w-2xl gap-3 sm:grid-cols-2">
      <Field label="Bill name" name="name" required maxLength={100} />
      <Field label="Payee" name="payee" maxLength={200} />
      <Field label="Usual amount" name="amount" inputMode="decimal" required />
      <Select label="How often" name="frequency" defaultValue="quarterly">
        {Object.entries(FREQUENCY_LABELS).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </Select>
      <Field label="First due date" name="anchorDate" type="date" required />
      <Field label="Remind this many days before" name="remindDaysBefore" defaultValue="7" />
      <Select label="Usually paid from" name="defaultAccountId" defaultValue="">
        <option value="">Choose when paying</option>
        {payable(choices).map((a) => (
          <option key={a.id} value={a.id}>
            {accountLabel(a)}
          </option>
        ))}
      </Select>
      <Select label="Category" name="categoryId" defaultValue="">
        <option value="">None</option>
        {choices.categories
          .filter((c) => c.appliesTo === 'money' && !c.archived)
          .map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
      </Select>
      <Select label="Split" value={splitMode} onChange={(e) => setSplitMode(e.target.value)}>
        <option value="household_default">The household’s usual split</option>
        <option value="equal">Equally</option>
        <option value="custom">Custom shares</option>
      </Select>
      {splitMode === 'custom' &&
        people.map((m) => (
          <Field
            key={m.id}
            label={`${m.displayName} (%)`}
            name={`share-${m.id}`}
            inputMode="decimal"
          />
        ))}
      <div className="space-y-2 sm:col-span-2">
        <ErrorText>{error}</ErrorText>
        <Button type="submit" disabled={busy}>
          Add bill
        </Button>
      </div>
    </form>
  );
}

export function Bills({ api, timezone, me }: { api: Api; timezone: string; me: User }) {
  const choices = useChoices(api);
  const bills = useLoad<{ bills: Bill[] }>(api, '/api/v1/bills');
  const due = useLoad<{ instances: BillInstance[] }>(api, '/api/v1/bill-instances');
  const reload = () => {
    bills.reload();
    due.reload();
  };
  const { error, act } = useAction(reload);
  const groups = groupInstances(due.data?.instances ?? []);
  const list = (title: string, instances: BillInstance[], empty: string) => (
    <Card title={title}>
      {instances.length === 0 && <p className="text-sm text-slate-500">{empty}</p>}
      <ul className="divide-y divide-slate-200 dark:divide-slate-800">
        {instances.map((i) => (
          <Due
            key={i.id}
            api={api}
            instance={i}
            bill={bills.data?.bills.find((b) => b.id === i.billId)}
            choices={choices}
            timezone={timezone}
            me={me}
            reload={reload}
          />
        ))}
      </ul>
    </Card>
  );

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">Bills</h1>
      <ErrorText>{bills.error ?? due.error ?? error}</ErrorText>
      {groups.overdue.length > 0 && list('Overdue', groups.overdue, '')}
      {list('Coming up', groups.upcoming, 'Nothing coming up.')}
      {list('Paid and skipped', groups.settled.slice(0, 20), 'Nothing yet.')}
      <Card title="Recurring bills">
        <ul className="mb-4 divide-y divide-slate-200 dark:divide-slate-800">
          {bills.data?.bills.map((b) => (
            <li key={b.id} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
              <span className={b.active ? '' : 'text-slate-400'}>
                <span className="font-medium">{b.name}</span>
                <span className="block text-xs text-slate-500">
                  {formatCents(b.expectedAmountCents)} · {FREQUENCY_LABELS[b.frequency]} from{' '}
                  {formatDateAU(b.anchorDate)}
                  {b.active ? '' : ' · switched off'}
                </span>
              </span>
              <span className="flex gap-2">
                <Button
                  kind="quiet"
                  onClick={() => {
                    const typed = window.prompt(
                      'New usual amount',
                      (b.expectedAmountCents / 100).toFixed(2),
                    );
                    if (typed === null) return;
                    act(async () => {
                      const expectedAmountCents = positiveCents(typed);
                      if (expectedAmountCents === null) throw new Error('Not an amount.');
                      await api('PATCH', `/api/v1/bills/${b.id}`, { expectedAmountCents });
                    });
                  }}
                >
                  Change amount
                </Button>
                <Button
                  kind="quiet"
                  onClick={() =>
                    act(() => api('PATCH', `/api/v1/bills/${b.id}`, { active: !b.active }))
                  }
                >
                  {b.active ? 'Switch off' : 'Switch on'}
                </Button>
              </span>
            </li>
          ))}
        </ul>
        <BillForm api={api} choices={choices} onDone={reload} />
      </Card>
    </div>
  );
}
