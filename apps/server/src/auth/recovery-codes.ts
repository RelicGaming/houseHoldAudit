/** Ten one-time codes for when the authenticator is lost. Only their hashes are stored. */
import { createHash, randomBytes } from 'node:crypto';
import { base32Encode } from './totp.js';

export function newRecoveryCodes(): string[] {
  return Array.from({ length: 10 }, () => {
    const text = base32Encode(randomBytes(8)).slice(0, 12).toLowerCase();
    return text.match(/.{4}/g)!.join('-');
  });
}

/** A fast hash is enough: the codes are 60 random bits, not something a person chose. */
export const hashRecoveryCode = (code: string) =>
  createHash('sha256').update(code.replace(/[\s-]/g, '').toLowerCase()).digest('hex');
