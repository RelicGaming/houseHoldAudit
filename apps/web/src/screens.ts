export interface User {
  id: string;
  username: string;
  displayName: string;
  role: 'admin' | 'member';
}

export type Screen = 'loading' | 'setup' | 'sign-in' | 'home' | 'settings';

export function screenFor(state: {
  path: string;
  /** Null until the server has said. */
  setupRequired: boolean | null;
  /** Undefined until known; null when signed out. */
  user: User | null | undefined;
}): Screen {
  if (state.setupRequired === null) return 'loading';
  if (state.setupRequired) return 'setup';
  if (state.user === undefined) return 'loading';
  if (state.user === null) return 'sign-in';
  return state.path === '/settings' ? 'settings' : 'home';
}
