import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  canonicalize,
  GENESIS_HASH,
  hashAuditPayload,
  sha256Hex,
  type AuditPayload,
} from '../src/index.js';

const vectors = JSON.parse(
  readFileSync(new URL('./audit-vectors.json', import.meta.url), 'utf8'),
) as { vectors: { payload: AuditPayload; canonical: string; entry_hash: string }[] };

describe('audit canonical form', () => {
  it.each(vectors.vectors.map((v, i) => [i, v] as const))(
    'matches the independent Python vector %i',
    async (_i, v) => {
      const hashed = await hashAuditPayload(v.payload);
      expect(hashed.canonical).toBe(v.canonical);
      expect(hashed.entry_hash).toBe(v.entry_hash);
    },
  );

  it('sorts keys and drops whitespace', () => {
    expect(canonicalize({ b: 1, a: [true, null, 'x'], c: { z: 0, y: -1 } })).toBe(
      '{"a":[true,null,"x"],"b":1,"c":{"y":-1,"z":0}}',
    );
  });

  it('rejects floats, undefined, bigint and class instances', () => {
    expect(() => canonicalize({ amount: 12.5 })).toThrow(/safe integers/);
    expect(() => canonicalize({ a: undefined })).toThrow(/undefined/);
    expect(() => canonicalize({ a: 1n })).toThrow(/bigint/);
    expect(() => canonicalize({ when: new Date() })).toThrow(/plain objects/);
    expect(() => canonicalize(Number.NaN)).toThrow();
  });

  it('rejects payloads with missing or extra fields', async () => {
    const good = vectors.vectors[0]!.payload;
    await expect(
      hashAuditPayload({ ...good, extra: 1 } as unknown as AuditPayload),
    ).rejects.toThrow(/keys/);
    await expect(
      hashAuditPayload({ ...good, occurred_at: '2026-11-27T00:00:00Z' }),
    ).rejects.toThrow(/ms/);
    await expect(hashAuditPayload({ ...good, action: 'Bad Action' })).rejects.toThrow(
      /entity\.verb/,
    );
  });

  it('hashes the empty string like any SHA-256', async () => {
    expect(await sha256Hex('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(GENESIS_HASH).toHaveLength(64);
  });
});
