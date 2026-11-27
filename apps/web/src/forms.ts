/** Checks made in the browser before sending a form. The server checks everything again. */
export const MIN_PASSWORD_LENGTH = 12;

export function setupTokenFromHash(hash: string): string | null {
  return new URLSearchParams(hash.replace(/^#/, '')).get('token') || null;
}

export function newPasswordProblem(password: string, again: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH)
    return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (password !== again) return 'The two passwords do not match.';
  return null;
}
