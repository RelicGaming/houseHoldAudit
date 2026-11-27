/** Where the navigation goes, kept apart from the markup. */
import type { Screen } from './screens.js';

export const APP_NAME = 'Rooftree';

export interface NavItem {
  label: string;
  path: string;
}

const SHARED: NavItem[] = [
  { label: 'Home', path: '/' },
  { label: 'Bills', path: '/bills' },
  { label: 'Projects', path: '/projects' },
  { label: 'Money', path: '/money' },
];

export const TOP_NAV: NavItem[] = [...SHARED, { label: 'Audit', path: '/audit' }];
export const PHONE_TABS: NavItem[] = [...SHARED, { label: 'More', path: '/more' }];

/** Screens that belong to a tab without being under its path. */
const ALSO: Record<string, string[]> = {
  '/money': ['/mortgage', '/contributions'],
  '/more': ['/audit', '/settings', '/admin'],
};

export function isOn(tab: string, path: string): boolean {
  if (path === tab) return true;
  if (tab !== '/' && path.startsWith(`${tab}/`)) return true;
  return ALSO[tab]?.includes(path) ?? false;
}

export const moreLinks = (role: 'admin' | 'member'): NavItem[] => [
  { label: 'Audit log', path: '/audit' },
  { label: 'Settings', path: '/settings' },
  ...(role === 'admin' ? [{ label: 'Admin', path: '/admin' }] : []),
];

export const noteProjects = <T extends { status: string }>(projects: T[]): T[] =>
  projects.filter((p) => p.status !== 'archived');

const TITLES: Partial<Record<Screen, string>> = {
  setup: 'Set up',
  'sign-in': 'Sign in',
  enrol: 'Set up two-factor sign-in',
  home: 'Home',
  settings: 'Settings',
  admin: 'Admin',
  audit: 'Audit log',
  money: 'Money',
  mortgage: 'Mortgage',
  bills: 'Bills',
  contributions: 'Contributions',
  projects: 'Projects',
  more: 'More',
  add: 'Quick add',
  notifications: 'Notifications',
};

/** What the browser tab (and a screen reader) calls the current screen. */
export const titleFor = (screen: Screen, household: string): string =>
  TITLES[screen] ? `${TITLES[screen]} · ${household}` : household;
