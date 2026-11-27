import type { MouseEvent, ReactNode } from 'react';
import type { User } from './screens.js';
import type { Health, Meta } from './status.js';
import { Button } from './ui.js';

export interface NavItem {
  label: string;
  /** Missing while the screen is not built yet. */
  path?: string;
}

export const NAV: NavItem[] = [
  { label: 'Home', path: '/' },
  { label: 'Bills', path: '/bills' },
  { label: 'Projects', path: '/projects' },
  { label: 'Money', path: '/money' },
  { label: 'Audit', path: '/audit' },
];

export function Shell(props: {
  meta: Meta | null;
  health: Health | null;
  user: User;
  path: string;
  navigate: (to: string) => void;
  onSignOut: () => void;
  /** Shown to everyone on every screen. */
  warning: string | null;
  children: ReactNode;
}) {
  const { meta, health, user, path, navigate } = props;
  // A single project is still under "Projects".
  const isOn = (to: string) => path === to || (to !== '/' && path.startsWith(`${to}/`));
  const link = (to: string) => ({
    href: to,
    onClick: (e: MouseEvent) => {
      e.preventDefault();
      navigate(to);
    },
    'aria-current': isOn(to) ? ('page' as const) : undefined,
  });
  const items = (className: (active: boolean) => string) =>
    NAV.map((item) =>
      item.path ? (
        <a key={item.label} {...link(item.path)} className={className(isOn(item.path))}>
          {item.label}
        </a>
      ) : (
        <span
          key={item.label}
          className={`${className(false)} text-slate-400`}
          aria-disabled
          title="Coming in a later slice"
        >
          {item.label}
        </span>
      ),
    );

  return (
    <div className="flex min-h-dvh flex-col pb-16 sm:pb-0">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/90 backdrop-blur dark:border-slate-800 dark:bg-slate-900/90">
        <div className="mx-auto flex max-w-5xl items-center gap-3 px-4 py-3">
          <img src="/icon.svg" alt="" className="h-8 w-8" />
          <span className="truncate font-semibold">{meta?.name ?? 'House Hold Audit'}</span>
          <nav className="ml-4 hidden gap-1 sm:flex" aria-label="Main">
            {items(
              (active) =>
                `rounded-md px-3 py-1.5 text-sm ${active ? 'bg-brand-50 font-medium text-brand-800 dark:bg-slate-800 dark:text-white' : ''}`,
            )}
          </nav>
          <span className="ml-auto" />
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
      </header>

      {props.warning && (
        <div role="alert" className="bg-red-700 px-4 py-2 text-center text-sm text-white">
          {props.warning}
        </div>
      )}

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-6">{props.children}</main>

      <footer className="hidden border-t border-slate-200 py-3 text-center text-xs text-slate-500 sm:block dark:border-slate-800">
        {meta ? `v${meta.version} · ${meta.currency} · ${meta.dateFormat} · ${meta.timezone}` : ' '}
        {health?.head &&
          ` · Chain #${health.head.seq.toLocaleString('en-AU')} · ${health.head.entry_hash.slice(0, 12)}…`}
      </footer>

      <nav
        className="fixed inset-x-0 bottom-0 grid grid-cols-5 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] sm:hidden dark:border-slate-800 dark:bg-slate-900"
        aria-label="Main"
      >
        {items(
          (active) =>
            `py-3 text-center text-xs ${active ? 'font-semibold text-brand-700 dark:text-white' : ''}`,
        )}
      </nav>
    </div>
  );
}
