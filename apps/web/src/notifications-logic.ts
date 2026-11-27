/** What the bell and inbox work out, kept apart from the markup. */
export interface Notification {
  id: string;
  title: string;
  body: string;
  link: string;
  createdAt: string;
  read: boolean;
}

export interface Inbox {
  unread: number;
  notifications: Notification[];
}

export function badge(unread: number): string | null {
  if (unread === 0) return null;
  return unread > 9 ? '9+' : String(unread);
}

export const bellLabel = (unread: number): string =>
  unread === 0 ? 'Notifications' : `Notifications, ${unread} unread`;
