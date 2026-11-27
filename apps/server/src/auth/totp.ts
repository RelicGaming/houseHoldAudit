/** Time-based one-time codes (RFC 6238): SHA-1, six digits, thirty seconds, as apps expect. */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const STEP_SECONDS = 30;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export const newTotpSecret = () => randomBytes(20);

export function base32Encode(bytes: Buffer): string {
  let bits = '';
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0');
  let out = '';
  for (let i = 0; i < bits.length; i += 5) {
    out += ALPHABET[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  }
  return out;
}

export function base32Decode(text: string): Buffer {
  let bits = '';
  for (const char of text.replace(/\s/g, '').toUpperCase()) {
    const value = ALPHABET.indexOf(char);
    if (value < 0) throw new Error('not base32');
    bits += value.toString(2).padStart(5, '0');
  }
  const bytes = bits.match(/.{8}/g) ?? [];
  return Buffer.from(bytes.map((b) => parseInt(b, 2)));
}

function codeForStep(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const value = (mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(value).padStart(6, '0');
}

const stepAt = (time: Date) => Math.floor(time.getTime() / 1000 / STEP_SECONDS);

export const totpCode = (secret: Buffer, time = new Date()) => codeForStep(secret, stepAt(time));

/**
 * The time step the code belongs to, or null if it is wrong. Steps up to `usedStep` are
 * refused, so a code that was seen over someone's shoulder cannot be used again.
 */
export function verifyTotp(
  secret: Buffer,
  code: string,
  time = new Date(),
  usedStep: number | null = null,
): number | null {
  const given = Buffer.from(code.replace(/\s/g, ''));
  if (given.length !== 6) return null;
  const now = stepAt(time);
  for (const step of [now, now - 1, now + 1]) {
    if (usedStep !== null && step <= usedStep) continue;
    if (timingSafeEqual(given, Buffer.from(codeForStep(secret, step)))) return step;
  }
  return null;
}

export function otpauthUri(input: { secret: Buffer; username: string; issuer: string }): string {
  const label = `${encodeURIComponent(input.issuer)}:${encodeURIComponent(input.username)}`;
  const query = new URLSearchParams({
    secret: base32Encode(input.secret),
    issuer: input.issuer,
  });
  return `otpauth://totp/${label}?${query}`;
}
