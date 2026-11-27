/** Admins: where notifications can be pushed. */
import { useState } from 'react';
import { CHANNEL_TYPES, channelBody, whoFor, type Channel } from '../channels-logic.js';
import { Button, Card, ErrorText, Field, Select } from '../ui.js';
import { useAction, useLoad, type Api } from '../use-load.js';
import { field, useSubmit } from '../use-submit.js';

interface Person {
  id: string;
  displayName: string;
}

function ChannelRow(props: { api: Api; channel: Channel; who: string; reload: () => void }) {
  const { api, channel, reload } = props;
  const { error, act } = useAction(reload);
  const [tested, setTested] = useState<string | null>(null);
  const url = `/api/v1/notification-channels/${channel.id}`;
  return (
    <li className="space-y-2 py-3 text-sm">
      <p>
        <span className="font-medium">{channel.name}</span>
        <span className="block text-xs text-slate-500">
          {CHANNEL_TYPES[channel.type]} · {channel.target} · {props.who}
          {channel.enabled ? '' : ' · switched off'}
        </span>
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          kind="quiet"
          onClick={() => {
            setTested('Sending…');
            api<{ ok: boolean; error: string | null }>('POST', `${url}/test`)
              .then((r) => setTested(r.ok ? 'Sent. Check the other end.' : `Failed: ${r.error}`))
              .catch((e: Error) => setTested(`Failed: ${e.message}`));
          }}
        >
          Send test
        </Button>
        <Button
          kind="quiet"
          onClick={() => act(() => api('PATCH', url, { enabled: !channel.enabled }))}
        >
          {channel.enabled ? 'Switch off' : 'Switch on'}
        </Button>
        <Button
          kind="quiet"
          onClick={() => {
            if (window.confirm(`Remove "${channel.name}"?`)) act(() => api('DELETE', url));
          }}
        >
          Remove
        </Button>
      </div>
      {tested && <p role="status">{tested}</p>}
      <ErrorText>{error}</ErrorText>
    </li>
  );
}

export function ChannelsAdmin({ api, people }: { api: Api; people: Person[] }) {
  const { data, error, reload } = useLoad<{ channels: Channel[] }>(
    api,
    '/api/v1/notification-channels',
  );
  const [type, setType] = useState('ntfy');
  const add = useSubmit(async (form) => {
    await api(
      'POST',
      '/api/v1/notification-channels',
      channelBody({
        type,
        name: field(form, 'name'),
        userId: field(form, 'userId'),
        serverUrl: field(form, 'serverUrl'),
        topic: field(form, 'topic'),
        token: field(form, 'token'),
        webhookId: field(form, 'webhookId'),
      }),
    );
    form.reset();
    reload();
  });

  return (
    <Card title="Notification channels">
      <ErrorText>{error}</ErrorText>
      {data?.channels.length === 0 && (
        <p className="text-sm text-slate-500">
          None yet. Notifications show in the app; add a channel to push them to phones.
        </p>
      )}
      <ul className="divide-y divide-slate-200 dark:divide-slate-800">
        {data?.channels.map((c) => (
          <ChannelRow
            key={c.id}
            api={api}
            channel={c}
            who={whoFor(c.userId, people)}
            reload={reload}
          />
        ))}
      </ul>
      <form onSubmit={add.onSubmit} className="mt-3 grid max-w-xl gap-3 sm:grid-cols-2">
        <Select label="Type" name="type" value={type} onChange={(e) => setType(e.target.value)}>
          {Object.entries(CHANNEL_TYPES).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
        <Select label="For" name="userId">
          <option value="">Everyone</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.displayName}
            </option>
          ))}
        </Select>
        <Field label="Name" name="name" required maxLength={100} />
        <Field
          label="Server address"
          name="serverUrl"
          type="url"
          required
          placeholder={type === 'ntfy' ? 'https://ntfy.sh' : 'http://homeassistant.local:8123'}
        />
        {type === 'ntfy' ? (
          <>
            <Field label="Topic" name="topic" required maxLength={64} autoComplete="off" />
            <Field label="Access token (if needed)" name="token" type="password" />
          </>
        ) : (
          <Field label="Webhook ID" name="webhookId" required maxLength={128} autoComplete="off" />
        )}
        <div className="sm:col-span-2">
          <p className="mb-2 text-xs text-slate-500">
            The topic, token and webhook ID are stored encrypted and not shown again.
          </p>
          <Button type="submit" disabled={add.busy}>
            Add channel
          </Button>
          <ErrorText>{add.error}</ErrorText>
        </div>
      </form>
    </Card>
  );
}
