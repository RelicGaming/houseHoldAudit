import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { codeAnswer } from '../forms.js';
import type { User } from '../screens.js';
import { ssoNotice, SSO_START_PATH } from '../sso-logic.js';
import { Button, CentredPage, ErrorText, Field } from '../ui.js';
import { field, useSubmit } from '../use-submit.js';
import { linkStyle } from './SingleSignOn.js';

export function SignIn({ name, onSignedIn }: { name: string; onSignedIn: (user: User) => void }) {
  const [needsCode, setNeedsCode] = useState(false);
  const [provider, setProvider] = useState<{ enabled: boolean; name: string } | null>(null);
  // What the provider's redirect back was about, read once and then taken out of the address.
  const [arrived] = useState(() => {
    const search = window.location.search;
    if (search) window.history.replaceState(null, '', window.location.pathname);
    return search;
  });
  useEffect(() => {
    api<{ enabled: boolean; name: string }>('GET', '/api/v1/auth/sso')
      .then(setProvider)
      .catch(() => setProvider(null));
  }, []);
  const password = useSubmit(async (form) => {
    const res = await api<{ user?: User; mfaRequired?: boolean }>('POST', '/api/v1/auth/login', {
      username: field(form, 'username'),
      password: field(form, 'password'),
    });
    if (res.user) onSignedIn(res.user);
    else setNeedsCode(true);
  });
  const code = useSubmit(async (form) => {
    const { user } = await api<{ user: User }>(
      'POST',
      '/api/v1/auth/login/totp',
      codeAnswer(field(form, 'code')),
    );
    onSignedIn(user);
  });

  if (needsCode) {
    return (
      <CentredPage title="Enter your code">
        <form onSubmit={code.onSubmit} className="space-y-3">
          <Field
            key="code"
            label="Code from your authenticator app, or a recovery code"
            name="code"
            required
            autoFocus
            autoComplete="one-time-code"
            autoCapitalize="none"
          />
          <ErrorText>{code.error}</ErrorText>
          <Button type="submit" disabled={code.busy}>
            Continue
          </Button>
        </form>
        <Button kind="quiet" onClick={() => setNeedsCode(false)}>
          Start again
        </Button>
      </CentredPage>
    );
  }

  return (
    <CentredPage title={`Sign in to ${name}`}>
      <form onSubmit={password.onSubmit} className="space-y-3">
        <Field
          label="Username"
          name="username"
          required
          autoComplete="username"
          autoCapitalize="none"
        />
        <Field
          label="Password"
          name="password"
          type="password"
          required
          autoComplete="current-password"
        />
        <ErrorText>{password.error ?? ssoNotice(arrived, provider?.name ?? '').error}</ErrorText>
        <Button type="submit" disabled={password.busy}>
          Sign in
        </Button>
      </form>
      {provider?.enabled && (
        <a href={SSO_START_PATH} className={`${linkStyle} mt-3 w-full`}>
          Sign in with {provider.name}
        </a>
      )}
    </CentredPage>
  );
}
