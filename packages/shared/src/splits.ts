import { assertCents } from './money.js';

export interface Share {
  userId: string;
  shareCents: number;
}

/**
 * Split an amount equally (decision D3: equal thirds by default). Leftover cents go to the
 * people earliest in the list, so the shares always add up exactly: $100.00 → 33.34 / 33.33 / 33.33.
 */
export function splitEqually(totalCents: number, userIds: readonly string[]): Share[] {
  assertCents(totalCents, 'total');
  if (userIds.length === 0) throw new RangeError('Need at least one person to split between');
  if (new Set(userIds).size !== userIds.length) throw new RangeError('Duplicate person in split');
  const sign = totalCents < 0 ? -1 : 1;
  const abs = Math.abs(totalCents);
  const base = Math.floor(abs / userIds.length);
  let remainder = abs - base * userIds.length;
  return userIds.map((userId) => {
    const extra = remainder > 0 ? 1 : 0;
    remainder -= extra;
    return { userId, shareCents: sign * (base + extra) };
  });
}

/**
 * Split by basis-point weights (a custom override). Weights must add to 10 000.
 * Rounding leftovers go to the largest remainders, ties to the earliest in the list.
 */
export function splitByBps(
  totalCents: number,
  weights: readonly { userId: string; bps: number }[],
): Share[] {
  assertCents(totalCents, 'total');
  const sum = weights.reduce((acc, w) => acc + w.bps, 0);
  if (weights.some((w) => !Number.isInteger(w.bps) || w.bps < 0) || sum !== 10_000) {
    throw new RangeError('Split weights must be whole basis points adding up to 10000');
  }
  const sign = totalCents < 0 ? -1 : 1;
  const abs = Math.abs(totalCents);
  const raw = weights.map((w, i) => {
    const exact = abs * w.bps;
    return { i, userId: w.userId, floor: Math.floor(exact / 10_000), rem: exact % 10_000 };
  });
  let leftover = abs - raw.reduce((acc, r) => acc + r.floor, 0);
  const order = [...raw].sort((a, b) => b.rem - a.rem || a.i - b.i);
  const extra = new Map<number, number>();
  for (const r of order) {
    if (leftover <= 0) break;
    extra.set(r.i, 1);
    leftover -= 1;
  }
  return raw.map((r) => ({
    userId: r.userId,
    shareCents: sign * (r.floor + (extra.get(r.i) ?? 0)),
  }));
}
