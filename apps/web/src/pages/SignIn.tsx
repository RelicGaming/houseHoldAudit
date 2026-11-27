import { api } from '../api.js';
import type { User } from '../screens.js';
import { Button, CentredPage, ErrorText, Field } from '../ui.js';
import { field, useSubmit } from '../use-submit.js';

export function SignIn({ name, onSignedIn }: { name: string; onSignedIn: (user: User) => void }) {
  const { error, busy, onSubmit } = useSubmit(async (form) => {
    const { user } = await api<{ user: User }>('POST', '/api/v1/auth/login', {
      username: field(form, 'username'),
      password: field(form, 'password'),
    });
    onSignedIn(user);
  });

  return (
    <CentredPage title={`Sign in to ${name}`}>
      <form onSubmit={onSubmit} className="space-y-3">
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
        <ErrorText>{error}</ErrorText>
        <Button type="submit" disabled={busy}>
          Sign in
        </Button>
      </form>
    </CentredPage>
  );
}
