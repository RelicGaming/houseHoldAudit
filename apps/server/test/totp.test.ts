import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashRecoveryCode, newRecoveryCodes } from '../src/auth/recovery-codes.js';
import { base32Decode, base32Encode, otpauthUri, totpCode, verifyTotp } from '../src/auth/totp.js';
import { createSecretBox } from '../src/crypto/secret-box.js';

const secret = Buffer.from('12345678901234567890');
const at = (seconds: number) => new Date(seconds * 1000);

describe('time-based one-time codes', () => {
  // RFC 6238 appendix B (SHA-1), shortened to six digits.
  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ])('matches the published code at %i seconds', (seconds, code) => {
    expect(totpCode(secret, at(seconds))).toBe(code);
  });

  it('accepts the code from one step either side, for clocks that drift', () => {
    const now = at(1234567890);
    for (const offset of [-30, 0, 30]) {
      expect(verifyTotp(secret, totpCode(secret, at(1234567890 + offset)), now)).not.toBeNull();
    }
    expect(verifyTotp(secret, totpCode(secret, at(1234567890 + 90)), now)).toBeNull();
  });

  it('never accepts a code from a step already used', () => {
    const now = at(1234567890);
    const code = totpCode(secret, now);
    const step = verifyTotp(secret, code, now)!;
    expect(verifyTotp(secret, code, now, step)).toBeNull();
  });

  it('ignores spaces and rejects anything that is not six digits', () => {
    const now = at(59);
    expect(verifyTotp(secret, '287 082', now)).not.toBeNull();
    expect(verifyTotp(secret, '28708', now)).toBeNull();
    expect(verifyTotp(secret, 'abcdef', now)).toBeNull();
  });

  it('writes secrets in the base32 that authenticator apps expect', () => {
    expect(base32Encode(secret)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode('gezd gnbv gy3t qojq gezd gnbv gy3t qojq')).toEqual(secret);
  });

  it('builds the link an authenticator app opens', () => {
    expect(otpauthUri({ secret, username: 'sam', issuer: 'Our place' })).toBe(
      'otpauth://totp/Our%20place:sam?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Our+place',
    );
  });
});

describe('stored secrets', () => {
  const key = randomBytes(32).toString('base64');

  it('come back only with the same key', () => {
    const sealed = createSecretBox(key).seal(secret);
    expect(sealed.includes(secret)).toBe(false);
    expect(createSecretBox(key).open(sealed)).toEqual(secret);
    expect(() => createSecretBox(randomBytes(32).toString('base64')).open(sealed)).toThrow();
  });

  it('are sealed differently every time', () => {
    const box = createSecretBox(key);
    expect(box.seal(secret)).not.toEqual(box.seal(secret));
  });

  it('refuse a key of the wrong length', () => {
    expect(() => createSecretBox('c2hvcnQ=')).toThrow(/32 bytes/);
  });
});

describe('recovery codes', () => {
  it('are ten different codes, easy to copy', () => {
    const codes = newRecoveryCodes();
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) expect(code).toMatch(/^[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}$/);
  });

  it('match however they are typed', () => {
    expect(hashRecoveryCode(' ABCD-efgh ijkl ')).toBe(hashRecoveryCode('abcdefghijkl'));
    expect(hashRecoveryCode('abcdefghijkl')).not.toContain('abcdefghijkl');
  });
});
