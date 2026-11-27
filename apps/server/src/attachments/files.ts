/** Files on disk, stored once under the SHA-256 of their content and never changed. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'heim', 'heis', 'mif1', 'msf1']);

/** The type according to the file's first bytes; null for anything not accepted. */
export function sniffMimeType(content: Buffer): string | null {
  const at = (start: number, text: string) =>
    content.subarray(start, start + text.length).equals(Buffer.from(text, 'latin1'));
  if (at(0, '%PDF-')) return 'application/pdf';
  if (at(0, '\xff\xd8\xff')) return 'image/jpeg';
  if (at(0, '\x89PNG\r\n\x1a\n')) return 'image/png';
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'image/webp';
  if (at(4, 'ftyp') && HEIC_BRANDS.has(content.toString('latin1', 8, 12))) return 'image/heic';
  return null;
}

/** Just the name: no folders, no control characters. */
export function cleanName(given: string): string {
  const last = given.split(/[/\\]/).at(-1) ?? '';
  // eslint-disable-next-line no-control-regex
  const plain = last.replace(/[\x00-\x1f\x7f]/g, '').trim();
  return plain === '' || /^\.+$/.test(plain) ? 'file' : plain.slice(0, 200);
}

export const sha256Of = (content: Buffer): string =>
  createHash('sha256').update(content).digest('hex');

export const storageKey = (sha256: string): string =>
  `${sha256.slice(0, 2)}/${sha256.slice(2, 4)}/${sha256}`;

/** Written to a temporary name first, so a half-written file is never taken for the real one. */
export async function storeFile(root: string, key: string, content: Buffer): Promise<void> {
  const path = join(root, key);
  await mkdir(dirname(path), { recursive: true });
  const partial = `${path}.${randomUUID()}.partial`;
  await writeFile(partial, content, { mode: 0o640 });
  await rename(partial, path);
}
