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

/** Six digits are an authenticator code; anything else is taken as a recovery code. */
export function codeAnswer(typed: string): { code: string } | { recoveryCode: string } {
  const digits = typed.replace(/\s/g, '');
  return /^\d{6}$/.test(digits) ? { code: digits } : { recoveryCode: typed.trim() };
}

export const groupSecret = (secret: string): string => secret.match(/.{1,4}/g)?.join(' ') ?? '';

/** A percentage with up to two decimals, as basis points. Null when it is not one. */
export function percentToBps(typed: string): number | null {
  const text = typed.trim();
  return /^\d{1,4}(\.\d{1,2})?$/.test(text) ? Math.round(Number(text) * 100) : null;
}

export const bpsToPercent = (bps: number): string => String(bps / 100);

export function sharesProblem(shares: (number | null)[]): string | null {
  if (shares.some((s) => s === null)) return 'Each share needs a number.';
  const total = shares.reduce<number>((sum, s) => sum + (s ?? 0), 0);
  return total === 10_000 ? null : `The shares add up to ${bpsToPercent(total)} %, not 100 %.`;
}
