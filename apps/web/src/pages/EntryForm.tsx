/** The form for a new entry, or for the right version of one being corrected. */
import { useState } from 'react';
import { todayIn } from '@hha/shared';
import { accountLabel, type Account, type Category } from '../accounts-logic.js';
import { entryRequest, type Entry, type Member } from '../money-logic.js';
import { Button, ErrorText, Field, Select } from '../ui.js';
import { field, useSubmit } from '../use-submit.js';

export interface Choices {
  accounts: Account[];
  categories: Category[];
  members: Member[];
  /** Projects an expense can be for. */
  projects: { id: string; title: string; status: string }[];
}

const amountText = (cents: number) => (Math.abs(cents) / 100).toFixed(2);

export function EntryForm(props: {
  choices: Choices;
  initial?: Entry;
  submitLabel: string;
  onSubmit: (body: Record<string, unknown>) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const { choices, initial } = props;
  const [kind, setKind] = useState(
    initial?.kind === 'income' || initial?.kind === 'refund' ? initial.kind : 'expense',
  );
  const [custom, setCustom] = useState(false);
  const accounts = choices.accounts.filter(
    (a) => a.id === initial?.accountId || (!a.archived && a.type !== 'loan'),
  );
  const people = choices.members.filter(
    (m) => m.active || initial?.splits.some((s) => s.userId === m.id),
  );
  const projects = choices.projects.filter(
    (p) => p.status !== 'archived' || p.id === initial?.projectId,
  );
  const categories = choices.categories.filter(
    (c) => c.appliesTo === 'money' && (!c.archived || c.id === initial?.categoryId),
  );

  const { error, busy, onSubmit } = useSubmit(async (form) => {
    const request = entryRequest({
      entryDate: field(form, 'entryDate'),
      accountId: field(form, 'accountId'),
      kind,
      amount: field(form, 'amount'),
      payee: field(form, 'payee'),
      description: field(form, 'description'),
      categoryId: field(form, 'categoryId'),
      paidBy: field(form, 'paidBy'),
      ...(projects.length > 0 && { projectId: field(form, 'projectId') }),
      shares: custom
        ? Object.fromEntries(people.map((m) => [m.id, field(form, `share-${m.id}`)]))
        : null,
    });
    if (!request.body) throw new Error(request.problem);
    await props.onSubmit(request.body);
    if (!initial) form.reset();
  });

  return (
    <form onSubmit={onSubmit} className="grid max-w-2xl gap-3 sm:grid-cols-2">
      <Select label="Kind" value={kind} onChange={(e) => setKind(e.target.value)}>
        <option value="expense">Money out (expense)</option>
        <option value="refund">Money back (refund)</option>
        <option value="income">Money in (income or contribution)</option>
      </Select>
      <Field
        label="Date"
        name="entryDate"
        type="date"
        defaultValue={initial?.entryDate ?? todayIn()}
        required
      />
      <Field
        label="Amount"
        name="amount"
        inputMode="decimal"
        defaultValue={initial && amountText(initial.amountCents)}
        required
      />
      <Select label="Account" name="accountId" defaultValue={initial?.accountId} required>
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>
            {accountLabel(a)}
          </option>
        ))}
      </Select>
      <Field label="Payee" name="payee" defaultValue={initial?.payee} maxLength={200} />
      <Select label="Category" name="categoryId" defaultValue={initial?.categoryId ?? ''}>
        <option value="">None</option>
        {categories.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </Select>
      <Field
        label="Description"
        name="description"
        defaultValue={initial?.description}
        maxLength={1000}
      />
      <Select
        label="Who paid"
        name="paidBy"
        defaultValue={initial ? (initial.paidByUserId ?? 'joint') : ''}
      >
        <option value="">The account’s usual payer</option>
        <option value="joint">The joint pool</option>
        {people.map((m) => (
          <option key={m.id} value={m.id}>
            {m.displayName}
          </option>
        ))}
      </Select>
      {projects.length > 0 && (
        <Select label="For a project" name="projectId" defaultValue={initial?.projectId ?? ''}>
          <option value="">No</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </Select>
      )}
      {kind !== 'income' && (
        <fieldset className="space-y-2 sm:col-span-2">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={custom} onChange={(e) => setCustom(e.target.checked)} />
            Choose each person’s share (otherwise{' '}
            {initial?.splits.length
              ? 'shared the way it was before'
              : 'the household’s usual split'}
            )
          </label>
          {custom && (
            <div className="grid gap-2 sm:grid-cols-3">
              {people.map((m) => {
                const share = initial?.splits.find((s) => s.userId === m.id)?.shareCents;
                return (
                  <Field
                    key={m.id}
                    label={`${m.displayName} ($)`}
                    name={`share-${m.id}`}
                    inputMode="decimal"
                    defaultValue={share === undefined ? '' : amountText(share)}
                  />
                );
              })}
            </div>
          )}
        </fieldset>
      )}
      <div className="space-y-2 sm:col-span-2">
        <ErrorText>{error}</ErrorText>
        <div className="flex gap-2">
          <Button type="submit" disabled={busy}>
            {props.submitLabel}
          </Button>
          {props.onCancel && (
            <Button kind="quiet" onClick={props.onCancel}>
              Cancel
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}
