import { describe, expect, it } from 'vitest';
import {
  canonicalize,
  compareWithPreviousHead,
  GENESIS_HASH,
  hashAuditPayload,
  sha256Hex,
  verifyAuditChain,
  type AuditPayload,
  type ExportedAuditEvent,
} from '../src/index.js';

/** Builds a valid chain of `n` events, the way the server would. */
async function buildChain(
  n: number,
  firstSeq = 1,
  prevHash = GENESIS_HASH,
): Promise<ExportedAuditEvent[]> {
  const events: ExportedAuditEvent[] = [];
  let prev = prevHash;
  for (let i = 0; i < n; i++) {
    const seq = firstSeq + i;
    const payload: AuditPayload = {
      v: 1,
      seq,
      occurred_at: new Date(Date.UTC(2026, 10, 27, 0, 0, seq)).toISOString(),
      actor: { id: null, username: 'system' },
      entity: { type: 'test', id: String(seq) },
      scope: null,
      action: 'test.happened',
      summary: `event ${seq}`,
      diff: { before: null, after: { n: seq } },
      meta: null,
      prev_hash: prev,
    };
    const { canonical, entry_hash } = await hashAuditPayload(payload);
    events.push({ ...payload, canonical, entry_hash });
    prev = entry_hash;
  }
  return events;
}

/** Re-hashes an edited event properly, as a careful tamperer with database access would. */
async function rehash(event: ExportedAuditEvent): Promise<ExportedAuditEvent> {
  const payload = rest(event);
  const canonical = canonicalize(payload);
  return { ...payload, canonical, entry_hash: await sha256Hex(canonical) };
}

/** Rewrites history from index `from` onwards and recomputes every later link. */
async function rewriteFrom(
  events: ExportedAuditEvent[],
  from: number,
): Promise<ExportedAuditEvent[]> {
  const out = events.slice(0, from);
  let prev = from === 0 ? GENESIS_HASH : events[from - 1]!.entry_hash;
  for (const e of events.slice(from)) {
    const edited = await rehash({ ...e, summary: `${e.summary} (rewritten)`, prev_hash: prev });
    out.push(edited);
    prev = edited.entry_hash;
  }
  return out;
}

describe('verifyAuditChain', () => {
  it('accepts a valid chain and reports its head', async () => {
    const events = await buildChain(3);
    const result = await verifyAuditChain(events);
    expect(result).toMatchObject({ ok: true, checked: 3, fromGenesis: true, problems: [] });
    expect(result.head).toEqual({ seq: 3, entry_hash: events[2]!.entry_hash });
  });

  it('accepts an empty log', async () => {
    expect(await verifyAuditChain([])).toMatchObject({ ok: true, checked: 0, head: null });
  });

  it('catches a field edited without touching the hash', async () => {
    const events = await buildChain(3);
    events[1] = { ...events[1]!, summary: 'nothing to see here' };
    const result = await verifyAuditChain(events);
    expect(result.ok).toBe(false);
    expect(result.problems).toContainEqual(
      expect.objectContaining({ seq: 2, code: 'canonical_mismatch' }),
    );
  });

  it('catches a canonical payload that no longer matches its hash', async () => {
    const events = await buildChain(3);
    const edited = { ...events[1]!, summary: 'edited' };
    events[1] = { ...edited, canonical: canonicalize(rest(edited)) };
    const result = await verifyAuditChain(events);
    expect(result.problems).toContainEqual(
      expect.objectContaining({ seq: 2, code: 'hash_mismatch' }),
    );
  });

  it('catches one properly re-hashed edit at the next link', async () => {
    const events = await buildChain(3);
    events[1] = await rehash({ ...events[1]!, summary: 'edited and re-hashed' });
    const result = await verifyAuditChain(events);
    expect(result.ok).toBe(false);
    expect(result.problems).toContainEqual(
      expect.objectContaining({ seq: 3, code: 'broken_link' }),
    );
  });

  it('catches a deleted event as a gap', async () => {
    const events = await buildChain(4);
    events.splice(1, 1);
    const result = await verifyAuditChain(events);
    expect(result.problems).toContainEqual(expect.objectContaining({ seq: 3, code: 'gap' }));
  });

  it('requires the first event to link to the genesis hash', async () => {
    const events = await buildChain(2, 1, 'a'.repeat(64));
    const result = await verifyAuditChain(events);
    expect(result.problems).toContainEqual(
      expect.objectContaining({ seq: 1, code: 'broken_link' }),
    );
  });

  it('checks the head the export claims', async () => {
    const events = await buildChain(2);
    const result = await verifyAuditChain(events, {
      expectedHead: { seq: 2, entry_hash: 'b'.repeat(64) },
    });
    expect(result.problems).toContainEqual(
      expect.objectContaining({ seq: 2, code: 'head_mismatch' }),
    );
  });

  it('verifies a range that starts later, anchored or not', async () => {
    const full = await buildChain(5);
    const range = full.slice(2);
    const anchored = await verifyAuditChain(range, { startPrevHash: full[1]!.entry_hash });
    expect(anchored).toMatchObject({ ok: true, fromGenesis: false, checked: 3 });
    const loose = await verifyAuditChain(range);
    expect(loose).toMatchObject({ ok: true, fromGenesis: false });
    const wrongAnchor = await verifyAuditChain(range, { startPrevHash: 'c'.repeat(64) });
    expect(wrongAnchor.problems).toContainEqual(
      expect.objectContaining({ seq: 3, code: 'broken_link' }),
    );
  });

  it('reports a bad payload as a problem instead of throwing', async () => {
    const events = await buildChain(2);
    events[0] = { ...events[0]!, diff: { before: null, after: { amount: 12.5 } } };
    const result = await verifyAuditChain(events);
    expect(result.problems).toContainEqual(
      expect.objectContaining({ seq: 1, code: 'invalid_payload' }),
    );
  });
});

describe('compareWithPreviousHead (anchoring against an older download)', () => {
  it('passes when the older head is still in the chain unchanged', async () => {
    const events = await buildChain(5);
    const older = { seq: 3, entry_hash: events[2]!.entry_hash };
    expect(compareWithPreviousHead(events, older)).toEqual({ ok: true });
  });

  it('catches a whole-chain rewrite that verifies on its own', async () => {
    const events = await buildChain(5);
    const older = { seq: 3, entry_hash: events[2]!.entry_hash };
    const rewritten = await rewriteFrom(events, 1);
    expect((await verifyAuditChain(rewritten)).ok).toBe(true);
    expect(compareWithPreviousHead(rewritten, older)).toMatchObject({
      ok: false,
      code: 'previous_head_changed',
    });
  });

  it('catches history rolled back past the older download', async () => {
    const events = await buildChain(5);
    const older = { seq: 5, entry_hash: events[4]!.entry_hash };
    expect(compareWithPreviousHead(events.slice(0, 3), older)).toMatchObject({
      ok: false,
      code: 'previous_head_missing',
    });
  });
});

function rest(e: ExportedAuditEvent): AuditPayload {
  const { canonical, entry_hash, ...payload } = e;
  return payload;
}

describe('a download that claims to be the whole history', () => {
  const complete = (events: ExportedAuditEvent[], seq: number, entry_hash: string) =>
    verifyAuditChain(events, { complete: true, expectedHead: { seq, entry_hash } });

  it('passes when it runs from the first entry to the head', async () => {
    const chain = await buildChain(3);
    expect((await complete(chain, 3, chain[2]!.entry_hash)).ok).toBe(true);
  });

  it('reports the first entries having been deleted', async () => {
    const chain = await buildChain(3);
    const result = await complete(chain.slice(1), 3, chain[2]!.entry_hash);
    expect(result.problems).toContainEqual(expect.objectContaining({ code: 'gap', seq: 2 }));
  });

  it('reports every entry having been deleted', async () => {
    const result = await complete([], 3, 'c'.repeat(64));
    expect(result.problems.map((p) => p.code)).toEqual(['head_mismatch']);
  });

  it('accepts an empty history whose head says nothing was written', async () => {
    expect((await complete([], 0, GENESIS_HASH)).ok).toBe(true);
  });
});
