import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError, type Method } from './api.js';
import { chainWarning } from './audit-view.js';
import { Admin } from './pages/Admin.js';
import { Audit } from './pages/Audit.js';
import { Bills } from './pages/Bills.js';
import { ContributionsPage } from './pages/Contributions.js';
import { Home } from './pages/Home.js';
import { Money } from './pages/Money.js';
import { Listings } from './pages/Listings.js';
import { More } from './pages/More.js';
import { Notifications } from './pages/Notifications.js';
import { QuickAdd } from './pages/QuickAdd.js';
import { MoneyTabs } from './pages/MoneyTabs.js';
import { Mortgage } from './pages/Mortgage.js';
import { Settings } from './pages/Settings.js';
import { Projects } from './pages/Projects.js';
import { Setup } from './pages/Setup.js';
import { SignIn } from './pages/SignIn.js';
import { TwoFactor } from './pages/TwoFactor.js';
import { APP_NAME, titleFor } from './nav.js';
import { screenFor, type User } from './screens.js';
import { Shell } from './Shell.js';
import { useChainStatus, useServerStatus } from './status.js';
import { Button, CentredPage, ErrorText } from './ui.js';
import { usePath } from './use-path.js';
import { useUnread } from './use-unread.js';

export function App() {
  const [path, navigate] = usePath();
  const [setupRequired, setSetupRequired] = useState<boolean | null>(null);
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [startError, setStartError] = useState<string | null>(null);
  const [mustEnrol, setMustEnrol] = useState(false);
  /** Counts manual checks, so the banner updates straight after one. */
  const [verified, setVerified] = useState(0);
  /** Counts notifications marked read, so the bell updates straight after. */
  const [read, setRead] = useState(0);
  const { meta, health, error } = useServerStatus(user?.id);

  const loadUser = useCallback(async () => {
    try {
      const me = await api<{ user: User; totpEnrolmentRequired: boolean }>(
        'GET',
        '/api/v1/auth/me',
      );
      setMustEnrol(me.totpEnrolmentRequired);
      setUser(me.user);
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
    // Also learns whether two-factor has to be set up before anything else.
    void loadUser();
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

  const screen = screenFor({ path, setupRequired, user, mustEnrol });
  useEffect(() => {
    document.title = titleFor(screen, meta?.name ?? APP_NAME);
  }, [screen, meta?.name]);
  const chain = useChainStatus(Boolean(user) && !mustEnrol, `${path}:${verified}`);
  const timezone = meta?.timezone ?? 'Australia/Brisbane';
  const unread = useUnread(signedInApi, Boolean(user) && !mustEnrol, `${path}:${read}`);

  if (screen === 'loading') {
    return (
      <CentredPage title={APP_NAME}>
        <p className="text-sm text-muted">Loading…</p>
        <ErrorText>{startError}</ErrorText>
      </CentredPage>
    );
  }
  if (screen === 'setup') return <Setup onDone={signedIn} />;
  if (screen === 'sign-in' || !user)
    return <SignIn name={meta?.name ?? APP_NAME} onSignedIn={signedIn} />;
  if (screen === 'enrol') {
    return (
      <CentredPage title="Set up two-factor sign-in">
        <p className="text-sm">This household requires it before you can go on.</p>
        <TwoFactor api={signedInApi} enabled={false} onChange={() => void loadUser()} />
        <Button kind="quiet" onClick={signOut}>
          Sign out
        </Button>
      </CentredPage>
    );
  }

  return (
    <Shell
      meta={meta}
      health={health}
      user={user}
      path={path}
      navigate={navigate}
      onSignOut={signOut}
      warning={chainWarning(chain)}
      unread={unread}
    >
      {screen === 'audit' ? (
        <Audit api={signedInApi} timezone={timezone} onVerified={() => setVerified((n) => n + 1)} />
      ) : screen === 'money' || screen === 'mortgage' || screen === 'contributions' ? (
        <div className="space-y-4">
          <MoneyTabs path={path} navigate={navigate} />
          {screen === 'money' ? (
            <Money api={signedInApi} timezone={timezone} me={user} />
          ) : screen === 'contributions' ? (
            <ContributionsPage api={signedInApi} />
          ) : (
            <Mortgage api={signedInApi} timezone={timezone} />
          )}
        </div>
      ) : screen === 'projects' ? (
        <Projects api={signedInApi} me={user} path={path} navigate={navigate} timezone={timezone} />
      ) : screen === 'bills' ? (
        <Bills api={signedInApi} timezone={timezone} me={user} />
      ) : screen === 'admin' ? (
        <Admin api={signedInApi} myId={user.id} timezone={timezone} />
      ) : screen === 'listings' ? (
        <Listings api={signedInApi} path={path} navigate={navigate} timezone={timezone} />
      ) : screen === 'more' ? (
        <More user={user} meta={meta} navigate={navigate} onSignOut={signOut} />
      ) : screen === 'notifications' ? (
        <Notifications
          api={signedInApi}
          timezone={timezone}
          navigate={navigate}
          onRead={() => setRead((n) => n + 1)}
        />
      ) : screen === 'add' ? (
        <QuickAdd api={signedInApi} navigate={navigate} />
      ) : screen === 'settings' ? (
        <Settings
          api={signedInApi}
          timezone={timezone}
          totpEnabled={user.totpEnabled}
          onChange={() => void loadUser()}
        />
      ) : (
        <Home
          api={signedInApi}
          name={user.displayName}
          timezone={timezone}
          health={health}
          error={error}
          navigate={navigate}
        />
      )}
    </Shell>
  );
}
