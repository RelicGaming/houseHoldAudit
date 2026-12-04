export const SESSION_COOKIE = 'hha_session';
/** What a sign-in with a provider remembers while the person is away at the provider. */
export const SSO_COOKIE = 'hha_sso';

export function readCookie(header: string | undefined, name: string): string | null {
  for (const part of header?.split(';') ?? []) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return value.join('=') || null;
  }
  return null;
}

/** Max-Age 0 removes the cookie. */
export function sessionCookie(
  value: string,
  { maxAgeSeconds, secure }: { maxAgeSeconds: number; secure: boolean },
): string {
  const parts = [
    `${SESSION_COOKIE}=${value}`,
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

/** Sent back only to the sign-in routes, and only on the provider's redirect (so, Lax). */
export function ssoCookie(
  value: string,
  { maxAgeSeconds, secure }: { maxAgeSeconds: number; secure: boolean },
): string {
  const parts = [
    `${SSO_COOKIE}=${value}`,
    'Path=/api/v1/auth/sso',
    `Max-Age=${maxAgeSeconds}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}
