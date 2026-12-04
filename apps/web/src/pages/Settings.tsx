import { useCallback, useEffect, useState } from 'react';
import { formatDateTimeAU } from '@hha/shared';
import type { createApi } from '../api.js';
import { describeDevice } from '../devices.js';
import { newPasswordProblem } from '../forms.js';
import { Button, Card, ErrorText, Field } from '../ui.js';
import { field, useSubmit } from '../use-submit.js';
import { NotificationPrefs } from './NotificationPrefs.js';
import { SingleSignOn } from './SingleSignOn.js';
import { TwoFactor } from './TwoFactor.js';

type Api = ReturnType<typeof createApi>;

interface Device {
  id: string;
  lastSeenAt: string;
  ip: string | null;
  userAgent: string | null;
  current: boolean;
}

function Password({ api }: { api: Api }) {
  const [done, setDone] = useState(false);
  const { error, busy, onSubmit } = useSubmit(async (form) => {
    setDone(false);
    const newPassword = field(form, 'newPassword');
    const problem = newPasswordProblem(newPassword, field(form, 'again'));
    if (problem) throw new Error(problem);
    await api('POST', '/api/v1/auth/password', {
      currentPassword: field(form, 'currentPassword'),
      newPassword,
    });
    form.reset();
    setDone(true);
  });
  return (
    <Card title="Change password">
      <form onSubmit={onSubmit} className="max-w-sm space-y-3">
        <Field
          label="Current password"
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          required
        />
        <Field
          label="New password"
          name="newPassword"
          type="password"
          autoComplete="new-password"
          required
        />
        <Field
          label="New password again"
          name="again"
          type="password"
          autoComplete="new-password"
          required
        />
        <ErrorText>{error}</ErrorText>
        {done && <p className="text-sm text-good">Changed. Your other devices were signed out.</p>}
        <Button type="submit" disabled={busy}>
          Change password
        </Button>
      </form>
    </Card>
  );
}

function Devices({ api, timezone }: { api: Api; timezone: string }) {
  const [devices, setDevices] = useState<Device[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const { sessions } = await api<{ sessions: Device[] }>('GET', '/api/v1/auth/sessions');
    setDevices(sessions);
  }, [api]);
  const act = (action: () => Promise<unknown>) => {
    setError(null);
    action()
      .then(load)
      .catch((e: Error) => setError(e.message));
  };
  useEffect(() => {
    load().catch((e: Error) => setError(e.message));
  }, [load]);

  return (
    <Card title="My devices">
      <ul className="divide-y divide-slate-200 dark:divide-slate-800">
        {devices.map((d) => (
          <li key={d.id} className="flex items-center justify-between gap-3 py-2 text-sm">
            <span>
              <span className="font-medium">{describeDevice(d.userAgent ?? '')}</span>
              {d.current && <span className="ml-2 text-xs text-good">this device</span>}
              <span className="block text-xs text-muted">
                Last used {formatDateTimeAU(new Date(d.lastSeenAt), timezone)}
                {d.ip ? ` · ${d.ip}` : ''}
              </span>
            </span>
            {!d.current && (
              <Button
                kind="quiet"
                onClick={() => act(() => api('DELETE', `/api/v1/auth/sessions/${d.id}`))}
              >
                Sign out
              </Button>
            )}
          </li>
        ))}
      </ul>
      <ErrorText>{error}</ErrorText>
      {devices.length > 1 && (
        <Button kind="quiet" onClick={() => act(() => api('DELETE', '/api/v1/auth/sessions'))}>
          Sign out all other devices
        </Button>
      )}
    </Card>
  );
}

export function Settings(props: {
  api: Api;
  timezone: string;
  totpEnabled: boolean;
  onChange: () => void;
}) {
  const { api, timezone } = props;
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
      <TwoFactor api={api} enabled={props.totpEnabled} onChange={props.onChange} />
      <Password api={api} />
      <SingleSignOn api={api} timezone={timezone} />
      <Devices api={api} timezone={timezone} />
      <NotificationPrefs api={api} />
    </div>
  );
}
