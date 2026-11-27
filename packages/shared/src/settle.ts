/**
 * Who owes whom. Each person's net is what they paid and put in, less their share of costs.
 * What the household as a whole has over (or under) is first shared out by weight, so that
 * balances add to zero; those below zero then pay those above it.
 */

export interface Net {
  userId: string;
  netCents: number;
}

export interface Transfer {
  fromUserId: string;
  toUserId: string;
  amountCents: number;
}

/** `total` divided by weight, in whole cents that add up to it exactly. */
function divide(total: number, weights: readonly { userId: string; weight: number }[]) {
  const sum = weights.reduce((all, w) => all + w.weight, 0);
  const shares = new Map<string, number>();
  if (sum <= 0) return shares;
  const size = BigInt(Math.abs(total));
  const sign = total < 0 ? -1 : 1;
  const parts = weights.map((w, i) => {
    const exact = size * BigInt(w.weight);
    return { i, userId: w.userId, cents: exact / BigInt(sum), rest: exact % BigInt(sum) };
  });
  let spare = size - parts.reduce((all, p) => all + p.cents, 0n);
  // Spare cents go to the largest remainders, ties to the earliest in the list.
  for (const part of [...parts].sort((a, b) => Number(b.rest - a.rest) || a.i - b.i)) {
    if (spare === 0n) break;
    part.cents += 1n;
    spare -= 1n;
  }
  for (const part of parts) shares.set(part.userId, sign * Number(part.cents));
  return shares;
}

export function settleUp(
  nets: readonly Net[],
  weights: readonly { userId: string; weight: number }[],
): { balances: { userId: string; balanceCents: number }[]; transfers: Transfer[] } {
  const pool = nets.reduce((all, n) => all + n.netCents, 0);
  const fair = divide(pool, weights);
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
