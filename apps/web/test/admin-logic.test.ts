import { describe, expect, it } from 'vitest';
import { bpsToPercent, percentToBps, sharesProblem } from '../src/forms.js';
import { screenFor } from '../src/screens.js';

describe('percentages', () => {
  it.each([
    ['10', 1000],
    ['33.33', 3333],
    [' 0.5 ', 50],
  ])('reads %s %% as %i basis points', (typed, bps) => {
    expect(percentToBps(typed)).toBe(bps);
  });

  it.each(['', 'ten', '-1', '12.345'])('does not accept "%s"', (typed) => {
    expect(percentToBps(typed)).toBeNull();
  });

  it('shows basis points as a percentage', () => {
    expect(bpsToPercent(3333)).toBe('33.33');
    expect(bpsToPercent(1000)).toBe('10');
  });

  it('asks for custom shares to add up to 100 %', () => {
    expect(sharesProblem([5000, 4999])).toMatch(/99\.99/);
    expect(sharesProblem([5000, null])).toMatch(/number/);
    expect(sharesProblem([5000, 5000])).toBeNull();
  });
});

describe('the admin screen', () => {
  const user = {
    id: '1',
    username: 'alex',
    displayName: 'Alex',
    role: 'admin' as const,
    totpEnabled: false,
  };
  const at = (role: 'admin' | 'member') =>
    screenFor({ path: '/admin', setupRequired: false, user: { ...user, role } });

  it('is only for admins', () => {
    expect(at('admin')).toBe('admin');
    expect(at('member')).toBe('home');
  });
});
