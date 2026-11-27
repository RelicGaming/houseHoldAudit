import { describe, expect, it } from 'vitest';
import { lockoutMs } from '../src/auth/lockout.js';
import { passwordProblem } from '../src/auth/password.js';
import { createRateLimiter } from '../src/http/rate-limit.js';

describe('password rules', () => {
  it('accepts a long, unusual password', () => {
    expect(passwordProblem('correct horse battery staple')).toBeNull();
  });

  it('rejects fewer than 12 characters', () => {
    expect(passwordProblem('elevenchars')).toMatch(/at least 12/);
  });

  it('rejects more than 256 characters, so hashing cannot be abused', () => {
    expect(passwordProblem('ab'.repeat(129))).toMatch(/at most 256/);
  });

  it.each(['password1234', 'PassWord1234', '123456789012', 'qwertyuiop123'])(
    'rejects the common password %s',
    (password) => expect(passwordProblem(password)).toMatch(/too common/),
  );

  it('rejects one character repeated', () => {
    expect(passwordProblem('zzzzzzzzzzzzzz')).toMatch(/too common/);
  });
});

describe('lockout after repeated failures', () => {
  const minute = 60_000;

  it.each([
    [1, 0],
    [4, 0],
    [5, minute],
    [6, 2 * minute],
    [8, 8 * minute],
    [9, 15 * minute],
    [500, 15 * minute],
  ])('after %i failures pauses for %i ms', (failures, ms) => {
    expect(lockoutMs(failures)).toBe(ms);
  });
});

describe('rate limiter', () => {
  const limiterAt = (clock: { now: number }) =>
    createRateLimiter({ max: 3, windowMs: 60_000, now: () => clock.now });

  it('allows up to the maximum, then says how long to wait', () => {
    const clock = { now: 0 };
    const limiter = limiterAt(clock);
    expect([1, 2, 3].map(() => limiter.take('a'))).toEqual([0, 0, 0]);
    clock.now = 20_000;
    expect(limiter.take('a')).toBe(40);
  });

  it('counts each key on its own', () => {
    const limiter = limiterAt({ now: 0 });
    for (let i = 0; i < 4; i++) limiter.take('a');
    expect(limiter.take('b')).toBe(0);
  });

  it('allows again once the window has passed', () => {
    const clock = { now: 0 };
    const limiter = limiterAt(clock);
    for (let i = 0; i < 4; i++) limiter.take('a');
    clock.now = 60_000;
    expect(limiter.take('a')).toBe(0);
  });
});
