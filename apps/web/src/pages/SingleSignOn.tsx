/** Linking the account to a sign-in provider, in Settings. */
import { useCallback, useEffect, useState } from 'react';
import { formatDateTimeAU } from '@hha/shared';
import type { createApi } from '../api.js';
import { ssoNotice, SSO_LINK_PATH } from '../sso-logic.js';
import { Button, Card, ErrorText } from '../ui.js';

type Api = ReturnType<typeof createApi>;

interface Identity {
  id: string;
  provider: string;
  email: string;
  linkedAt: string;
}

export const linkStyle =
  'tap inline-block rounded-full border border-slate-300 px-4 py-2 text-center text-sm font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800';

export function SingleSignOn({ api, timezone }: { api: Api; timezone: string }) {
  const [provider, setProvider] = useState<{ enabled: boolean; name: string } | null>(null);
  const [identities, setIdentities] = useState<Identity[]>([]);
  const [error, setError] = useState<string | null>(null);
  // Read once when arriving back from the provider, then taken out of the address.
  const [arrived] = useState(() => {
    const search = window.location.search;
    if (search) window.history.replaceState(null, '', '/settings');
    return search;
  });

  const load = useCallback(async () => {
    setProvider(await api<{ enabled: boolean; name: string }>('GET', '/api/v1/auth/sso'));
    setIdentities(
      (await api<{ identities: Identity[] }>('GET', '/api/v1/auth/identities')).identities,
    );
  }, [api]);
  useEffect(() => {
    load().catch((e: Error) => setError(e.message));
  }, [load]);

  if (!provider || (!provider.enabled && identities.length === 0)) return null;
  const name = provider.name || 'your provider';
  const notice = ssoNotice(arrived, name);

  return (
    <Card title={`Sign in with ${name}`}>
      {notice.linked && (
        <p className="mb-2 text-sm text-good">Linked. You can now sign in with it.</p>
      )}
      <ErrorText>{notice.error}</ErrorText>
      {identities.length === 0 ? (
        <p className="mb-3 text-sm">
          Not linked. Link it to sign in with {name} instead of a password.
        </p>
      ) : (
        <ul className="mb-3 divide-y divide-slate-200 dark:divide-slate-800">
          {identities.map((i) => (
            <li key={i.id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <span>
                <span className="font-medium">{i.provider}</span>
                {i.email && <span className="block text-xs text-muted">{i.email}</span>}
                <span className="block text-xs text-muted">
                  Linked {formatDateTimeAU(new Date(i.linkedAt), timezone)}
                </span>
              </span>
              <Button
                kind="quiet"
                onClick={() => {
                  setError(null);
                  api('DELETE', `/api/v1/auth/identities/${i.id}`)
                    .then(load)
                    .catch((e: Error) => setError(e.message));
                }}
              >
                Unlink
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ErrorText>{error}</ErrorText>
      {provider.enabled && identities.length === 0 && (
        <a href={SSO_LINK_PATH} className={linkStyle}>
          Link {name}
        </a>
      )}
      <p className="mt-3 text-xs text-muted">
        Your password keeps working. A sign-in with {name} counts as two-factor: {name} asks for
        whatever checks it is set to.
      </p>
    </Card>
  );
}
