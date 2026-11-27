import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError, type Method } from './api.js';
import { Home } from './pages/Home.js';
import { Settings } from './pages/Settings.js';
import { Setup } from './pages/Setup.js';
import { SignIn } from './pages/SignIn.js';
import { screenFor, type User } from './screens.js';
import { Shell } from './Shell.js';
import { useServerStatus } from './status.js';
import { CentredPage, ErrorText } from './ui.js';
import { usePath } from './use-path.js';

export function App() {
  const [path, navigate] = usePath();
  const [setupRequired, setSetupRequired] = useState<boolean | null>(null);
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [startError, setStartError] = useState<string | null>(null);
  const { meta, health, error, checkedAt } = useServerStatus(user?.id);

  const loadUser = useCallback(async () => {
    try {
      setUser((await api<{ user: User }>('GET', '/api/v1/auth/me')).user);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 401) throw e;
      setUser(null);
    }
  }, []);

  useEffect(() => {
    api<{ required: boolean }>('GET', '/api/v1/setup/status')
      .then(({ required }) => {
        setSetupRequired(required);
        return required ? undefined : loadUser();
      })
      .catch((e: Error) => setStartError(e.message));
  }, [loadUser]);

  /** Like `api`, but a session that has ended puts you back on the sign-in screen. */
  const signedInApi = useMemo(
    () =>
      async <T,>(method: Method, url: string, body?: object): Promise<T> => {
        try {
          return await api<T>(method, url, body);
        } catch (e) {
          if (e instanceof ApiError && e.code === 'not_signed_in') setUser(null);
          throw e;
        }
      },
    [],
  );

  const signedIn = (next: User) => {
    setSetupRequired(false);
    setUser(next);
    // Drops the setup token from the address bar.
    if (window.location.pathname === '/setup') navigate('/');
  };
  const signOut = () => {
    api('POST', '/api/v1/auth/logout')
      .catch(() => {})
      .finally(() => {
        setUser(null);
        navigate('/');
      });
  };

  const screen = screenFor({ path, setupRequired, user });
  const timezone = meta?.timezone ?? 'Australia/Brisbane';

  if (screen === 'loading') {
    return (
      <CentredPage title="House Hold Audit">
        <p className="text-sm text-slate-500">Loading…</p>
        <ErrorText>{startError}</ErrorText>
      </CentredPage>
    );
  }
  if (screen === 'setup') return <Setup onDone={signedIn} />;
  if (screen === 'sign-in' || !user)
    return <SignIn name={meta?.name ?? 'House Hold Audit'} onSignedIn={signedIn} />;

  return (
    <Shell
      meta={meta}
      health={health}
      user={user}
      path={path}
      navigate={navigate}
      onSignOut={signOut}
    >
      {screen === 'settings' ? (
        <Settings api={signedInApi} timezone={timezone} />
      ) : (
        <Home
          name={user.displayName}
          timezone={timezone}
          health={health}
          error={error}
          checkedAt={checkedAt}
        />
      )}
    </Shell>
  );
}
