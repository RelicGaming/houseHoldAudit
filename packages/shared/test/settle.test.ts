import { describe, expect, it } from 'vitest';
import { settleUp } from '../src/settle.js';

const thirds = [
  { userId: 'a', weight: 1 },
  { userId: 'b', weight: 1 },
  { userId: 'c', weight: 1 },
];
const nets = (a: number, b: number, c: number) => [
  { userId: 'a', netCents: a },
  { userId: 'b', netCents: b },
  { userId: 'c', netCents: c },
];
const balances = (result: ReturnType<typeof settleUp>) =>
  Object.fromEntries(result.balances.map((b) => [b.userId, b.balanceCents]));

describe('settling up', () => {
  it('owes nothing when everyone put in what they should', () => {
    const result = settleUp(nets(500, 500, 500), thirds);
    expect(balances(result)).toEqual({ a: 0, b: 0, c: 0 });
    expect(result.transfers).toEqual([]);
  });

  it('pays back someone who covered a shared cost', () => {
    // b paid 300 for everyone: b is 200 up, the others 100 down.
    const result = settleUp(nets(-100, 200, -100), thirds);
    expect(result.transfers).toEqual([
      { fromUserId: 'a', toUserId: 'b', amountCents: 100 },
      { fromUserId: 'c', toUserId: 'b', amountCents: 100 },
    ]);
  });

  it('shares a surplus or shortfall of the joint pool by weight first', () => {
    // Only a put money in: each of the others should have put in as much.
    expect(balances(settleUp(nets(3_000, 0, 0), thirds))).toEqual({
      a: 2_000,
      b: -1_000,
      c: -1_000,
    });
  });

  it('uses unequal weights', () => {
    const weights = [
      { userId: 'a', weight: 5_000 },
      { userId: 'b', weight: 5_000 },
      { userId: 'c', weight: 0 },
    ];
    expect(balances(settleUp(nets(1_000, 0, 0), weights))).toEqual({ a: 500, b: -500, c: 0 });
  });

  it('keeps someone who no longer has a share to what they are themselves owed', () => {
    const result = settleUp(nets(0, 0, 900), thirds.slice(0, 2));
    expect(balances(result)).toEqual({ a: -450, b: -450, c: 900 });
  });

  it.each([100, -100, 1, -1, 99_999])(
    'always balances to nothing, whatever %i leaves over',
    (n) => {
      const result = settleUp(nets(n, 0, 0), thirds);
      expect(result.balances.reduce((sum, b) => sum + b.balanceCents, 0)).toBe(0);
      const moved = new Map(result.balances.map((b) => [b.userId, b.balanceCents]));
      for (const t of result.transfers) {
        moved.set(t.fromUserId, moved.get(t.fromUserId)! + t.amountCents);
        moved.set(t.toUserId, moved.get(t.toUserId)! - t.amountCents);
      }
      expect([...moved.values()]).toEqual([0, 0, 0]);
    },
  );

  it('settles in as few payments as the biggest-first rule gives', () => {
    const result = settleUp(nets(-300, -100, 400), thirds);
    expect(result.transfers).toEqual([
      { fromUserId: 'a', toUserId: 'c', amountCents: 300 },
      { fromUserId: 'b', toUserId: 'c', amountCents: 100 },
    ]);
  });

  it('leaves everyone as they are when nobody has a share', () => {
    expect(balances(settleUp(nets(10, -10, 0), []))).toEqual({ a: 10, b: -10, c: 0 });
  });
});
