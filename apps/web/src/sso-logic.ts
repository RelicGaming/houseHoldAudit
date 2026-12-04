/** Signing in with a provider (Authentik, Authelia, Google ...): what the screens say. */

export const SSO_START_PATH = '/api/v1/auth/sso/start';
export const SSO_LINK_PATH = '/api/v1/auth/sso/link';

const ERRORS: Record<string, (name: string) => string> = {
  not_linked: (name) =>
    `That ${name} login is not linked to anyone here. Sign in with your password, then link it in Settings.`,
  disabled: (name) => `You signed in at ${name}, but your account here has been turned off.`,
  expired: (name) => `The sign-in with ${name} took too long or did not start here. Try again.`,
  failed: (name) => `Signing in with ${name} did not work. Try again, or use your password.`,
  unreachable: (name) => `Could not reach ${name} just now. Try again in a moment.`,
  busy: (name) => `Too many sign-in attempts. Wait a minute, then try ${name} again.`,
  already_linked: (name) =>
    `That ${name} login is already linked to an account, or you have one linked already. Unlink it first.`,
};

/** What the provider's redirect back to the app (the query in the address) was about. */
export function ssoNotice(search: string, name: string): { error: string | null; linked: boolean } {
  const params = new URLSearchParams(search);
  const code = params.get('sso_error') ?? '';
  return {
    error: Object.hasOwn(ERRORS, code) ? ERRORS[code]!(name) : null,
    linked: params.get('sso') === 'linked',
  };
}
