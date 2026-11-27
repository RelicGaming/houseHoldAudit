export interface User {
  id: string;
  username: string;
  displayName: string;
  role: 'admin' | 'member';
  totpEnabled: boolean;
}

export type Screen = 'loading' | 'setup' | 'sign-in' | 'enrol' | 'home' | 'settings';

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
  return state.path === '/settings' ? 'settings' : 'home';
}
