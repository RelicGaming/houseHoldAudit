import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react';
import { APP_NAME, isOn, PHONE_TABS, TOP_NAV, type NavItem } from './nav.js';
import { badge, bellLabel } from './notifications-logic.js';
import type { User } from './screens.js';
import type { Health, Meta } from './status.js';
import { Button } from './ui.js';

export function Shell(props: {
  meta: Meta | null;
  health: Health | null;
  user: User;
  path: string;
  navigate: (to: string) => void;
  onSignOut: () => void;
  /** Shown to everyone on every screen. */
  warning: string | null;
  /** Notifications not yet read. */
  unread: number;
  children: ReactNode;
}) {
  const { meta, health, user, path, navigate } = props;
  const link = (to: string, current = isOn(to, path)) => ({
    href: to,
    onClick: (e: MouseEvent) => {
      e.preventDefault();
      navigate(to);
    },
    'aria-current': current ? ('page' as const) : undefined,
  });
  const items = (list: NavItem[], className: (active: boolean) => string) =>
    list.map((item) => (
      <a key={item.label} {...link(item.path)} className={className(isOn(item.path, path))}>
        {item.label}
      </a>
    ));

  // A new screen starts at its content, so keyboard and screen reader users are not left on
  // the link they followed.
  const main = useRef<HTMLElement>(null);
  const shown = useRef(path);
  useEffect(() => {
    if (shown.current === path) return;
    shown.current = path;
    main.current?.focus();
  }, [path]);

  return (
    <div className="flex min-h-dvh flex-col pb-36 sm:pb-0">
      <a
        href="#main"
        className="bg-brand-700 sr-only z-20 rounded-md px-3 py-2 text-white focus:not-sr-only focus:absolute focus:top-2 focus:left-2"
        onClick={(e) => {
          e.preventDefault();
          main.current?.focus();
        }}
      >
        Skip to content
      </a>
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/90 backdrop-blur dark:border-slate-800 dark:bg-slate-900/90">
        <div className="mx-auto flex max-w-5xl items-center gap-3 px-4 py-3">
          <img src="/icon.svg" alt="" className="h-8 w-8" />
          <span className="font-display truncate text-lg">{meta?.name ?? APP_NAME}</span>
          <nav className="ml-4 hidden gap-1 sm:flex" aria-label="Main">
            {items(
              TOP_NAV,
              (active) =>
                `rounded-md px-3 py-1.5 text-sm ${active ? 'bg-brand-50 font-medium text-brand-800 dark:bg-slate-800 dark:text-white' : ''}`,
            )}
          </nav>
          <a
            {...link('/notifications')}
            aria-label={bellLabel(props.unread)}
            className="tap relative ml-auto justify-center rounded-md px-2 sm:inline-flex sm:items-center"
          >
            <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true">
              <path
                d="M6 16v-5a6 6 0 1 1 12 0v5l2 2H4Zm4 4a2 2 0 0 0 4 0"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            {badge(props.unread) && (
              <span className="absolute -top-0.5 right-0 min-w-5 rounded-full bg-red-700 px-1 text-center text-xs font-semibold text-white">
                {badge(props.unread)}
              </span>
            )}
          </a>
          <div className="hidden items-center gap-3 sm:flex">
            {user.role === 'admin' && (
              <a {...link('/admin')} className="text-sm underline-offset-2 hover:underline">
                Admin
              </a>
            )}
            <a {...link('/settings')} className="text-sm underline-offset-2 hover:underline">
              {user.displayName}
            </a>
            <Button kind="quiet" onClick={props.onSignOut}>
              Sign out
            </Button>
          </div>
        </div>
      </header>

      {props.warning && (
        <div role="alert" className="bg-red-700 px-4 py-2 text-center text-sm text-white">
          {props.warning}
        </div>
      )}

      <main
        id="main"
        ref={main}
        tabIndex={-1}
        className="mx-auto w-full max-w-5xl flex-1 px-4 py-6 focus:outline-none"
      >
        {props.children}
      </main>

      <footer className="hidden border-t border-slate-200 py-3 text-center text-xs text-muted sm:block dark:border-slate-800">
        {meta ? `v${meta.version} · ${meta.currency} · ${meta.dateFormat} · ${meta.timezone}` : ' '}
        {health?.head &&
          ` · Chain #${health.head.seq.toLocaleString('en-AU')} · ${health.head.entry_hash.slice(0, 12)}…`}
      </footer>

      <nav
        className="fixed inset-x-0 bottom-0 grid grid-cols-5 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] sm:hidden dark:border-slate-800 dark:bg-slate-900"
        aria-label="Main"
      >
        {path !== '/add' && (
          <a
            {...link('/add')}
            aria-label="Quick add"
            className="bg-brand-700 fixed right-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-10 flex h-14 w-14 items-center justify-center rounded-full text-3xl leading-none text-white shadow-lg sm:hidden"
          >
            +
          </a>
        )}
        {items(
          PHONE_TABS,
          (active) =>
            `py-3 text-center text-xs ${active ? 'font-semibold text-brand-700 dark:text-white' : ''}`,
        )}
      </nav>
    </div>
  );
}
