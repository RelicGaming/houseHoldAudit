import { describe, expect, it } from 'vitest';
import { cleanName, sniffMimeType } from '../src/attachments/files.js';

const bytes = (...parts: (string | number[])[]) =>
  Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p) : Buffer.from(p))));

describe('what a file really is', () => {
  it.each([
    ['application/pdf', bytes('%PDF-1.7\n')],
    ['image/jpeg', bytes([0xff, 0xd8, 0xff, 0xe0])],
    ['image/png', bytes([0x89], 'PNG', [0x0d, 0x0a, 0x1a, 0x0a])],
    ['image/webp', bytes('RIFF', [1, 2, 3, 4], 'WEBPVP8 ')],
    ['image/heic', bytes([0, 0, 0, 24], 'ftypheic')],
  ])('is %s', (mime, content) => {
    expect(sniffMimeType(content)).toBe(mime);
  });

  it.each([
    ['a web page', bytes('<!doctype html><script>')],
    ['an SVG', bytes('<svg xmlns="http://www.w3.org/2000/svg">')],
    ['a video in an MP4 box', bytes([0, 0, 0, 24], 'ftypisom')],
    ['nothing', bytes('')],
  ])('refuses %s', (_label, content) => {
    expect(sniffMimeType(content)).toBeNull();
  });
});

describe('a file name from a browser', () => {
  it.each([
    ['../../etc/passwd', 'passwd'],
    ['C:\\scans\\rates.pdf', 'rates.pdf'],
    ['tab\there\n.png', 'tabhere.png'],
    ['   ', 'file'],
    ['..', 'file'],
  ])('keeps only a plain name from %j', (given, kept) => {
    expect(cleanName(given)).toBe(kept);
  });

  it('cuts a very long one', () => {
    expect(cleanName(`${'a'.repeat(300)}.pdf`).length).toBe(200);
  });
});
