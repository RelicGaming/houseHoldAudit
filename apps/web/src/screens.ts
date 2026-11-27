export interface User {
  id: string;
  username: string;
  displayName: string;
  role: 'admin' | 'member';
  totpEnabled: boolean;
}

export type Screen =
  | 'loading'
  | 'setup'
  | 'sign-in'
  | 'enrol'
  | 'home'
  | 'settings'
  | 'admin'
  | 'audit'
  | 'money'
  | 'mortgage'
  | 'bills'
  | 'contributions'
  | 'more'
  | 'add'
  | 'notifications'
  | 'projects'
  | 'listings';

export function screenFor(state: {
  path: string;
  /** Null until the server has said. */
  setupRequired: boolean | null;
  /** Undefined until known; null when signed out. */
  user: User | null | undefined;
  /** The household requires two-factor and this person has not set it up. */
  mustEnrol?: boolean;
}): Screen {
  if (state.setupRequired === null) return 'loading';
  if (state.setupRequired) return 'setup';
  if (state.user === undefined) return 'loading';
  if (state.user === null) return 'sign-in';
  if (state.mustEnrol) return 'enrol';
  if (state.path === '/settings') return 'settings';
  if (state.path === '/more') return 'more';
  if (state.path === '/listings' || state.path.startsWith('/listings/')) return 'listings';
  if (state.path === '/add') return 'add';
  if (state.path === '/notifications') return 'notifications';
  if (state.path === '/audit') return 'audit';
  if (state.path === '/money') return 'money';
  if (state.path === '/mortgage') return 'mortgage';
  if (state.path === '/bills') return 'bills';
  if (state.path === '/contributions') return 'contributions';
  if (state.path === '/projects' || state.path.startsWith('/projects/')) return 'projects';
  if (state.path === '/admin' && state.user.role === 'admin') return 'admin';
  return 'home';
}
