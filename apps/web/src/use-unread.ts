import { useEffect, useState } from 'react';
import type { Inbox } from './notifications-logic.js';
import type { Api } from './use-load.js';

/** How many notifications are unread, asked again when `refresh` changes and every minute. */
export function useUnread(api: Api, signedIn: boolean, refresh: string): number {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    if (!signedIn) return;
    const load = () =>
      api<Inbox>('GET', '/api/v1/notifications')
        .then((inbox) => setUnread(inbox.unread))
        .catch(() => {});
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => clearInterval(timer);
  }, [api, signedIn, refresh]);
  return signedIn ? unread : 0;
}
