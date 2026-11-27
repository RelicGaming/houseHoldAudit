/** Your inbox: what happened that you may want to act on. */
import { formatDateTimeAU } from '@hha/shared';
import type { Inbox, Notification } from '../notifications-logic.js';
import { Button, Card, ErrorText } from '../ui.js';
import { useAction, useLoad, type Api } from '../use-load.js';

export function Notifications(props: {
  api: Api;
  timezone: string;
  navigate: (to: string) => void;
  /** Called after anything is marked read, for the bell. */
  onRead: () => void;
}) {
  const { api, timezone, navigate } = props;
  const { data, error, reload } = useLoad<Inbox>(api, '/api/v1/notifications');
  const action = useAction(() => {
    reload();
    props.onRead();
  });
  const open = (n: Notification) => {
    if (!n.read) action.act(() => api('POST', `/api/v1/notifications/${n.id}/read`));
    navigate(n.link);
  };

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">Notifications</h1>
      <ErrorText>{error ?? action.error}</ErrorText>
      {Boolean(data?.unread) && (
        <Button
          kind="quiet"
          onClick={() => action.act(() => api('POST', '/api/v1/notifications/read-all'))}
        >
          Mark all as read
        </Button>
      )}
      <Card title="Newest first">
        {data?.notifications.length === 0 && <p className="text-sm text-slate-500">Nothing yet.</p>}
        <ul className="divide-y divide-slate-200 dark:divide-slate-800">
          {data?.notifications.map((n) => (
            <li key={n.id}>
              <button
                type="button"
                className="w-full py-2 text-left text-sm"
                onClick={() => open(n)}
              >
                <span className={`block ${n.read ? '' : 'font-semibold'}`}>
                  {!n.read && <span className="sr-only">Unread: </span>}
                  {n.title}
                </span>
                {n.body && <span className="block">{n.body}</span>}
                <span className="block text-xs text-slate-500">
                  {formatDateTimeAU(n.createdAt, timezone)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
