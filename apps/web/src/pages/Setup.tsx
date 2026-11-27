import { api } from '../api.js';
import { newPasswordProblem, setupTokenFromHash } from '../forms.js';
import type { User } from '../screens.js';
import { Button, CentredPage, ErrorText, Field } from '../ui.js';
import { field, useSubmit } from '../use-submit.js';

export function Setup({ onDone }: { onDone: (user: User) => void }) {
  const token = setupTokenFromHash(window.location.hash);
  const { error, busy, onSubmit } = useSubmit(async (form) => {
    const username = field(form, 'username');
    const password = field(form, 'password');
    const problem = newPasswordProblem(password, field(form, 'again'));
    if (problem) throw new Error(problem);
    await api('POST', '/api/v1/setup', {
      token,
      householdName: field(form, 'householdName'),
      displayName: field(form, 'displayName'),
      username,
      password,
    });
    const { user } = await api<{ user: User }>('POST', '/api/v1/auth/login', {
      username,
      password,
    });
    onDone(user);
  });

  if (!token) {
    return (
      <CentredPage title="Set up your household">
        <p className="text-sm">
          Open the one-time setup link from the server log, for example with{' '}
          <code className="font-mono">docker compose logs app</code>.
        </p>
      </CentredPage>
    );
  }
  return (
    <CentredPage title="Set up your household">
      <form onSubmit={onSubmit} className="space-y-3">
        <Field label="Household name" name="householdName" required maxLength={100} />
        <Field label="Your name" name="displayName" required maxLength={100} autoComplete="name" />
        <Field
          label="Username"
          name="username"
          required
          pattern="[A-Za-z0-9._\-]{2,32}"
          title="2 to 32 letters, numbers, dots, dashes or underscores"
          autoComplete="username"
          autoCapitalize="none"
        />
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
        />
        <Field
          label="Password again"
          name="again"
          type="password"
          autoComplete="new-password"
          required
        />
        <ErrorText>{error}</ErrorText>
        <Button type="submit" disabled={busy}>
          Create admin account
        </Button>
      </form>
    </CentredPage>
  );
}
