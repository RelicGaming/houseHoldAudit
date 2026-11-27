import { describe, expect, it } from 'vitest';
import { balanceText, contributionsUrl, transferText } from '../src/contributions-logic.js';
import { screenFor } from '../src/screens.js';

const name = (id: string) => ({ a: 'Alex', s: 'Sam' })[id] ?? 'Someone';

describe('asking for a period', () => {
  it('sends only the dates that are set', () => {
    expect(contributionsUrl('', '')).toBe('/api/v1/contributions');
    expect(contributionsUrl('2026-07-01', '')).toBe('/api/v1/contributions?from=2026-07-01');
    expect(contributionsUrl('2026-07-01', '2027-06-30')).toBe(
      '/api/v1/contributions?from=2026-07-01&to=2027-06-30',
    );
  });
});

describe('saying who owes whom', () => {
  it('names a suggested payment', () => {
    expect(transferText({ fromUserId: 'a', toUserId: 's', amountCents: 10_050 }, name)).toBe(
      'Alex pays Sam $100.50',
    );
  });

  it.each([
    [0, 'Square'],
    [500, 'Is owed $5.00'],
    [-500, 'Owes $5.00'],
  ])('describes a balance of %i cents', (cents, text) => {
    expect(balanceText(cents)).toBe(text);
  });
});

describe('the contributions screen', () => {
  it('is at /contributions', () => {
    const user = { id: '1', username: 's', displayName: 'S', role: 'member' as const };
    const state = {
      path: '/contributions',
      setupRequired: false,
      user: { ...user, totpEnabled: false },
    };
    expect(screenFor(state)).toBe('contributions');
  });
});
