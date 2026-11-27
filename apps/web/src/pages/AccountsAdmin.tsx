/** The Admin screen's cards for accounts and categories. */
import { useCallback, useEffect, useState } from 'react';
import { formatCents, formatDateAU, todayIn } from '@hha/shared';
import {
  accountLabel,
  accountRequest,
  ACCOUNT_TYPE_LABELS,
  type Account,
  type Category,
} from '../accounts-logic.js';
import type { createApi } from '../api.js';
import { Button, Card, ErrorText, Field, Select } from '../ui.js';
import { field, useSubmit } from '../use-submit.js';

type Api = ReturnType<typeof createApi>;

/** Loads a list and lets an action reload it, showing whatever goes wrong. */
function useList<T>(api: Api, url: string, key: string, onChange?: () => void) {
  const [items, setItems] = useState<T[]>([]);
  /** Whether the server has answered, so an empty list is not claimed too soon. */
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api<Record<string, T[]>>('GET', url)
      .then((res) => {
        setItems(res[key] ?? []);
        setLoaded(true);
      })
      .catch((e: Error) => setError(e.message));
  }, [api, url, key]);
  useEffect(load, [load]);
  const act = (action: () => Promise<unknown>) => {
    setError(null);
    action()
      .then(() => {
        load();
        onChange?.();
      })
      .catch((e: Error) => setError(e.message));
  };
  return { items, loaded, error, load, act };
}

export function Accounts(props: {
  api: Api;
  people: { id: string; displayName: string }[];
  onChange: () => void;
}) {
  const { api, people, onChange } = props;
  const list = useList<Account>(api, '/api/v1/accounts', 'accounts', onChange);
  const add = useSubmit(async (form) => {
    const request = accountRequest({
      name: field(form, 'name'),
      type: field(form, 'type'),
      ownerUserId: field(form, 'ownerUserId'),
      institution: field(form, 'institution'),
      last4: field(form, 'last4'),
      openingBalance: field(form, 'openingBalance'),
      openingDate: field(form, 'openingDate'),
    });
    if (!request.body) throw new Error(request.problem);
    await api('POST', '/api/v1/accounts', request.body);
    form.reset();
    list.load();
    onChange();
  });
  const owner = (id: string | null) => people.find((p) => p.id === id)?.displayName ?? 'Joint';

  return (
    <Card title="Accounts">
      <ErrorText>{list.error}</ErrorText>
      {list.loaded && list.items.length === 0 && (
        <p className="text-sm text-muted">No accounts yet. Add the household’s accounts below.</p>
      )}
      <ul className="divide-y divide-slate-200 dark:divide-slate-800">
        {list.items.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <span className={a.archived ? 'text-muted' : ''}>
              <span className="font-medium">{accountLabel(a)}</span>
              <span className="block text-xs text-muted">
                {ACCOUNT_TYPE_LABELS[a.type]} · {owner(a.ownerUserId)}
                {a.tracksBalance &&
                  ` · opened at ${formatCents(a.openingBalanceCents)} on ${formatDateAU(a.openingDate)}`}
                {a.archived ? ' · archived' : ''}
              </span>
            </span>
            <span className="flex gap-2">
              <Button
                kind="quiet"
                onClick={() => {
                  const name = window.prompt('New name', a.name);
                  if (name) list.act(() => api('PATCH', `/api/v1/accounts/${a.id}`, { name }));
                }}
              >
                Rename
              </Button>
              <Button
                kind="quiet"
                onClick={() =>
                  list.act(() =>
                    api('PATCH', `/api/v1/accounts/${a.id}`, { archived: !a.archived }),
                  )
                }
              >
                {a.archived ? 'Restore' : 'Archive'}
              </Button>
            </span>
          </li>
        ))}
      </ul>

      <form onSubmit={add.onSubmit} className="mt-4 grid max-w-2xl gap-3 sm:grid-cols-2">
        <Field label="Account name" name="name" required maxLength={100} />
        <Select label="Type" name="type" defaultValue="transaction">
          {Object.entries(ACCOUNT_TYPE_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
        <Select label="Whose it is" name="ownerUserId" defaultValue="">
          <option value="">Joint</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.displayName}
            </option>
          ))}
        </Select>
        <Field label="Bank or lender (optional)" name="institution" maxLength={100} />
        <Field label="Last four digits (optional)" name="last4" inputMode="numeric" maxLength={4} />
        <Field label="Opening balance" name="openingBalance" inputMode="decimal" />
        <Field
          label="Opening balance date"
          name="openingDate"
          type="date"
          defaultValue={todayIn()}
          required
        />
        <p className="text-xs text-muted sm:col-span-2">
          For a home loan, the balance is what is owed, as a positive amount. For a credit card,
          what is owed is negative.
        </p>
        <div className="sm:col-span-2">
          <ErrorText>{add.error}</ErrorText>
          <Button type="submit" disabled={add.busy}>
            Add account
          </Button>
        </div>
      </form>
    </Card>
  );
}

export function Categories({ api }: { api: Api }) {
  const list = useList<Category>(api, '/api/v1/categories', 'categories');
  const add = useSubmit(async (form) => {
    await api('POST', '/api/v1/categories', {
      name: field(form, 'name'),
      appliesTo: field(form, 'appliesTo'),
    });
    form.reset();
    list.load();
  });

  return (
    <Card title="Categories">
      <ErrorText>{list.error}</ErrorText>
      {(['money', 'project'] as const).map((use) => (
        <div key={use} className="mb-3">
          <h3 className="text-sm font-medium">{use === 'money' ? 'Money' : 'Projects'}</h3>
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {list.items
              .filter((c) => c.appliesTo === use)
              .map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-2 py-1 text-sm">
                  <span className={c.archived ? 'text-muted' : ''}>
                    {c.name}
                    {c.archived ? ' · archived' : ''}
                  </span>
                  <Button
                    kind="quiet"
                    onClick={() =>
                      list.act(() =>
                        api('PATCH', `/api/v1/categories/${c.id}`, { archived: !c.archived }),
                      )
                    }
                  >
                    {c.archived ? 'Restore' : 'Archive'}
                  </Button>
                </li>
              ))}
          </ul>
        </div>
      ))}
      <form onSubmit={add.onSubmit} className="flex flex-wrap items-end gap-3">
        <Field label="New category" name="name" required maxLength={100} />
        <Select label="Used for" name="appliesTo" defaultValue="money">
          <option value="money">Money</option>
          <option value="project">Projects</option>
        </Select>
        <Button type="submit" disabled={add.busy}>
          Add category
        </Button>
      </form>
      <ErrorText>{add.error}</ErrorText>
    </Card>
  );
}
