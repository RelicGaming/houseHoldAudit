/**
 * Who owes whom. Each person's net is what they paid and put in, less their share of costs.
 * What the household as a whole has over (or under) is first shared out by weight, so that
 * balances add to zero; those below zero then pay those above it.
 */

import { divideByWeight } from './splits.js';

export interface Net {
  userId: string;
  netCents: number;
}

export interface Transfer {
  fromUserId: string;
  toUserId: string;
  amountCents: number;
}

export function settleUp(
  nets: readonly Net[],
  weights: readonly { userId: string; weight: number }[],
): { balances: { userId: string; balanceCents: number }[]; transfers: Transfer[] } {
  const pool = nets.reduce((all, n) => all + n.netCents, 0);
  const fair = divideByWeight(pool, weights);
  const balances = nets.map(({ userId, netCents }) => ({
    userId,
    balanceCents: netCents - (fair.get(userId) ?? 0),
  }));

  const biggestFirst = (list: { userId: string; left: number }[]) =>
    list.sort((a, b) => b.left - a.left);
  const owing = biggestFirst(
    balances.map((b) => ({ userId: b.userId, left: -b.balanceCents })).filter((b) => b.left > 0),
  );
  const owed = biggestFirst(
    balances.map((b) => ({ userId: b.userId, left: b.balanceCents })).filter((b) => b.left > 0),
  );
  const transfers: Transfer[] = [];
  let i = 0;
  let j = 0;
  while (i < owing.length && j < owed.length) {
    const amountCents = Math.min(owing[i]!.left, owed[j]!.left);
    transfers.push({ fromUserId: owing[i]!.userId, toUserId: owed[j]!.userId, amountCents });
    owing[i]!.left -= amountCents;
    owed[j]!.left -= amountCents;
    if (owing[i]!.left === 0) i += 1;
    if (owed[j]!.left === 0) j += 1;
  }
  return { balances, transfers };
}
