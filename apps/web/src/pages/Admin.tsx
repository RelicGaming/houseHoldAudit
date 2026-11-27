import { useCallback, useEffect, useState } from 'react';
import type { createApi } from '../api.js';
import { bpsToPercent, percentToBps, sharesProblem } from '../forms.js';
import { Accounts, Categories } from './AccountsAdmin.js';
import { ChannelsAdmin } from './ChannelsAdmin.js';
import { Loans } from './LoansAdmin.js';
import { Button, Card, ErrorText, Field, selectStyle } from '../ui.js';
import { field, useSubmit } from '../use-submit.js';

type Api = ReturnType<typeof createApi>;

interface Person {
  id: string;
  username: string;
  displayName: string;
  role: 'admin' | 'member';
  status: 'active' | 'disabled';
  totpEnabled: boolean;
}

interface HouseholdSettings {
  name: string;
  voteRule: 'unanimous' | 'majority';
  revoteEnabled: boolean;
  revoteChangeBps: number;
  defaultSplitMode: 'equal' | 'custom';
  defaultSplitBps: Record<string, number> | null;
  requireTotp: boolean;
}

/** A password the admin passes on once; it is not shown again. */
interface Issued {
  username: string;
  password: string;
}

function People(props: { api: Api; myId: string; people: Person[]; reload: () => void }) {
  const { api, myId, people, reload } = props;
  const [issued, setIssued] = useState<Issued | null>(null);
  const [error, setError] = useState<string | null>(null);
  const act = (action: () => Promise<unknown>) => {
    setError(null);
    action()
      .then(reload)
      .catch((e: Error) => setError(e.message));
  };
  const add = useSubmit(async (form) => {
    const username = field(form, 'username');
    const res = await api<{ temporaryPassword: string }>('POST', '/api/v1/users', {
      username,
      displayName: field(form, 'displayName'),
      role: field(form, 'role'),
    });
    setIssued({ username, password: res.temporaryPassword });
    form.reset();
    reload();
  });
  const reset = (p: Person) =>
    act(async () => {
      if (!window.confirm(`Reset ${p.displayName}'s password? They will be signed out.`)) return;
      const res = await api<{ temporaryPassword: string }>(
        'POST',
        `/api/v1/users/${p.id}/reset-password`,
      );
      setIssued({ username: p.username, password: res.temporaryPassword });
    });

  return (
    <Card title="People">
      {issued && (
        <div role="status" className="mb-3 rounded-md border border-amber-400 p-3 text-sm">
          One-time password for <strong>{issued.username}</strong>:{' '}
          <code className="font-mono text-base">{issued.password}</code>
          <p className="text-xs text-slate-500">
            Pass it on now; it is not shown again. They can change it in Settings.
          </p>
          <Button kind="quiet" onClick={() => setIssued(null)}>
            Done
          </Button>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
      <ul className="divide-y divide-slate-200 dark:divide-slate-800">
        {people.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <span>
              <span className="font-medium">{p.displayName}</span>
              <span className="block text-xs text-slate-500">
                {p.username} · {p.role}
                {p.status === 'disabled' ? ' · disabled' : ''}
                {p.totpEnabled ? ' · two-factor on' : ''}
              </span>
            </span>
            {p.id !== myId && (
              <span className="flex flex-wrap gap-2">
                <Button
                  kind="quiet"
                  onClick={() =>
                    act(() =>
                      api('PATCH', `/api/v1/users/${p.id}`, {
                        role: p.role === 'admin' ? 'member' : 'admin',
                      }),
                    )
                  }
                >
                  Make {p.role === 'admin' ? 'member' : 'admin'}
                </Button>
                <Button kind="quiet" onClick={() => reset(p)}>
                  Reset password
                </Button>
                {p.totpEnabled && (
                  <Button
                    kind="quiet"
                    onClick={() => {
                      const question = `Turn off ${p.displayName}'s two-factor? Check it is really them asking. They will be signed out.`;
                      if (window.confirm(question))
                        act(() => api('POST', `/api/v1/users/${p.id}/reset-totp`));
                    }}
                  >
                    Reset two-factor
                  </Button>
                )}
                <Button
                  kind="quiet"
                  onClick={() =>
                    act(() =>
                      api(
                        'POST',
                        `/api/v1/users/${p.id}/${p.status === 'active' ? 'disable' : 'enable'}`,
                      ),
                    )
                  }
                >
                  {p.status === 'active' ? 'Disable' : 'Enable'}
                </Button>
              </span>
            )}
          </li>
        ))}
      </ul>
      <form onSubmit={add.onSubmit} className="mt-4 grid gap-3 sm:grid-cols-4 sm:items-end">
        <Field label="Name" name="displayName" required maxLength={100} />
        <Field label="Username" name="username" required autoCapitalize="none" />
        <label className="block text-sm">
          <span className="mb-1 block font-medium">Role</span>
          <select name="role" className={`w-full ${selectStyle}`}>
            <option value="member">Member</option>
            <option value="admin">Admin</option>
          </select>
        </label>
        <Button type="submit" disabled={add.busy}>
          Add person
        </Button>
      </form>
      <ErrorText>{add.error}</ErrorText>
    </Card>
  );
}

function Household(props: {
  api: Api;
  initial: HouseholdSettings;
  people: Person[];
  reload: () => void;
}) {
  const { api, initial, people, reload } = props;
  const [mode, setMode] = useState(initial.defaultSplitMode);
  const [saved, setSaved] = useState(false);
  const active = people.filter((p) => p.status === 'active');

  const { error, busy, onSubmit } = useSubmit(async (form) => {
    setSaved(false);
    const threshold = percentToBps(field(form, 'threshold'));
    if (!threshold) throw new Error('The re-vote threshold needs a percentage above 0.');
    const patch: Partial<HouseholdSettings> = {
      name: field(form, 'name'),
      voteRule: field(form, 'voteRule') as HouseholdSettings['voteRule'],
      revoteEnabled: new FormData(form).has('revoteEnabled'),
      revoteChangeBps: threshold,
      requireTotp: new FormData(form).has('requireTotp'),
    };
    const shares = active.map((p) => percentToBps(field(form, `share-${p.id}`)));
    const changedShares =
      mode !== initial.defaultSplitMode ||
      (mode === 'custom' &&
        active.some((p, i) => shares[i] !== (initial.defaultSplitBps?.[p.id] ?? 0)));
    if (changedShares) {
      patch.defaultSplitMode = mode;
      if (mode === 'custom') {
        const problem = sharesProblem(shares);
        if (problem) throw new Error(problem);
        patch.defaultSplitBps = Object.fromEntries(active.map((p, i) => [p.id, shares[i]!]));
      }
    }
    await api('PATCH', '/api/v1/household', patch);
    setSaved(true);
    reload();
  });

  return (
    <Card title="Household">
      <form onSubmit={onSubmit} className="max-w-md space-y-3">
        <Field label="Household name" name="name" defaultValue={initial.name} required />
        <label className="block text-sm">
          <span className="mb-1 block font-medium">Voting on projects</span>
          <select name="voteRule" defaultValue={initial.voteRule} className={selectStyle}>
            <option value="unanimous">Everyone must agree</option>
            <option value="majority">Majority decides</option>
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="revoteEnabled" defaultChecked={initial.revoteEnabled} />
          Vote again when a cost estimate changes
        </label>
        <Field
          label="Re-vote when the estimate changes by (%)"
          name="threshold"
          inputMode="decimal"
          defaultValue={bpsToPercent(initial.revoteChangeBps)}
        />
        <label className="block text-sm">
          <span className="mb-1 block font-medium">Splitting costs</span>
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as HouseholdSettings['defaultSplitMode'])}
            className={selectStyle}
          >
            <option value="equal">Equally</option>
            <option value="custom">Custom shares</option>
          </select>
        </label>
        {mode === 'custom' &&
          active.map((p) => (
            <Field
              key={p.id}
              label={`${p.displayName} (%)`}
              name={`share-${p.id}`}
              inputMode="decimal"
              defaultValue={bpsToPercent(initial.defaultSplitBps?.[p.id] ?? 0)}
            />
          ))}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="requireTotp" defaultChecked={initial.requireTotp} />
          Require two-factor sign-in for everyone
        </label>
        <ErrorText>{error}</ErrorText>
        {saved && <p className="text-sm text-emerald-700">Saved.</p>}
        <Button type="submit" disabled={busy}>
          Save household settings
        </Button>
      </form>
    </Card>
  );
}

export function Admin({ api, myId, timezone }: { api: Api; myId: string; timezone: string }) {
  const [people, setPeople] = useState<Person[]>([]);
  const [settings, setSettings] = useState<HouseholdSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [accountsVersion, setAccountsVersion] = useState(0);
  const accountsChanged = useCallback(() => setAccountsVersion((v) => v + 1), []);

  const load = useCallback(() => {
    Promise.all([
      api<{ users: Person[] }>('GET', '/api/v1/users'),
      api<{ household: HouseholdSettings }>('GET', '/api/v1/household'),
    ])
      .then(([u, h]) => {
        setPeople(u.users);
        setSettings(h.household);
      })
      .catch((e: Error) => setError(e.message));
  }, [api]);
  useEffect(load, [load]);

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">Admin</h1>
      <ErrorText>{error}</ErrorText>
      <People api={api} myId={myId} people={people} reload={load} />
      {settings && <Household api={api} initial={settings} people={people} reload={load} />}
      <p className="text-xs text-slate-500">
        Dates and nightly jobs follow the timezone <strong>{timezone}</strong>. It is set with{' '}
        <code>TZ</code> in the server’s <code>.env</code> file; restart the app after changing it.
      </p>
      <Accounts api={api} people={people} onChange={accountsChanged} />
      <Loans api={api} version={accountsVersion} />
      <Categories api={api} />
      <ChannelsAdmin api={api} people={people} />
    </div>
  );
}
