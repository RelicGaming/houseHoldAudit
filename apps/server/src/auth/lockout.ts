const FREE_ATTEMPTS = 4;
const MAX_MINUTES = 15;

/** How long sign-in pauses after this many failures in a row: 1, 2, 4, 8, then 15 minutes. */
export function lockoutMs(failures: number): number {
  if (failures <= FREE_ATTEMPTS) return 0;
  return Math.min(2 ** (failures - FREE_ATTEMPTS - 1), MAX_MINUTES) * 60_000;
}
