import { describe, expect, it } from 'vitest';
import { codeAnswer, groupSecret } from '../src/forms.js';
import { screenFor } from '../src/screens.js';

describe('what was typed at the second sign-in step', () => {
  it.each(['123456', ' 123 456 '])('treats "%s" as a code', (typed) => {
    expect(codeAnswer(typed)).toEqual({ code: '123456' });
  });

  it('treats anything else as a recovery code', () => {
    expect(codeAnswer(' abcd-efgh-ijkl ')).toEqual({ recoveryCode: 'abcd-efgh-ijkl' });
  });
});

describe('showing a secret to type in', () => {
  it('splits it into groups of four', () => {
    expect(groupSecret('GEZDGNBVGY3TQ')).toBe('GEZD GNBV GY3T Q');
  });
});

describe('when two-factor must be set up first', () => {
  const user = {
    id: '1',
    username: 'sam',
    displayName: 'Sam',
    role: 'member' as const,
    totpEnabled: false,
  };

  it.each(['/', '/settings', '/audit'])('shows only the set-up screen at %s', (path) => {
    expect(screenFor({ path, setupRequired: false, user, mustEnrol: true })).toBe('enrol');
  });
});
