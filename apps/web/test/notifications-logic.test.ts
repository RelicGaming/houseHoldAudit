import { describe, expect, it } from 'vitest';
import { badge, bellLabel } from '../src/notifications-logic.js';
import { screenFor } from '../src/screens.js';

describe('the bell', () => {
  it.each([
    [0, null],
    [3, '3'],
    [9, '9'],
    [10, '9+'],
  ])('shows %i unread as %s', (unread, shown) => {
    expect(badge(unread)).toBe(shown);
  });

  it('says how many are unread to someone who cannot see the number', () => {
    expect(bellLabel(0)).toBe('Notifications');
    expect(bellLabel(1)).toBe('Notifications, 1 unread');
    expect(bellLabel(12)).toBe('Notifications, 12 unread');
  });

  it('leads to the inbox', () => {
    const user = { id: '1', username: 's', displayName: 'S', role: 'member' as const };
    const state = { path: '/notifications', setupRequired: false };
    expect(screenFor({ ...state, user: { ...user, totpEnabled: false } })).toBe('notifications');
  });
});
