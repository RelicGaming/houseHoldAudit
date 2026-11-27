/**
 * Audit chain verification (Audit Log Spec §9). Pure and dependency-free so the server,
 * the CLI and the offline verifier page all run exactly the same checks.
 */
import { canonicalize, GENESIS_HASH, sha256Hex, type AuditPayload } from './audit.js';

/** One event as it appears in an export: the hashed payload plus what was stored. */
export type ExportedAuditEvent = AuditPayload & { canonical: string; entry_hash: string };

export interface ChainHead {
  seq: number;
  entry_hash: string;
}

export type ChainProblemCode =
  | 'invalid_payload'
  | 'hash_mismatch'
  | 'canonical_mismatch'
  | 'broken_link'
  | 'gap'
  | 'head_mismatch';

export interface ChainProblem {
  seq: number;
  code: ChainProblemCode;
  message: string;
}

export interface ChainVerification {
  ok: boolean;
  checked: number;
  /** True when the events start at seq 1, so the whole history is covered. */
  fromGenesis: boolean;
  head: ChainHead | null;
  problems: ChainProblem[];
}

export interface VerifyOptions {
  /** The hash the first event must link to, when the events start after seq 1. */
  startPrevHash?: string;
  /** The head the export claims; checked against the last event. */
  expectedHead?: ChainHead;
  /** The events claim to be the whole history, so they must start at 1 and reach the head. */
  complete?: boolean;
  /** False for a filtered selection: only neighbouring entries can be linked. */
  contiguous?: boolean;
}

export async function verifyAuditChain(
  events: readonly ExportedAuditEvent[],
  options: VerifyOptions = {},
): Promise<ChainVerification> {
  const problems: ChainProblem[] = [];
  const add = (seq: number, code: ChainProblemCode, message: string) =>
    problems.push({ seq, code, message });

  const first = events[0];
  const fromGenesis = first?.seq === 1;
  let expectedPrev: string | null = fromGenesis ? GENESIS_HASH : (options.startPrevHash ?? null);
  let expectedSeq: number | null = first ? first.seq : null;

  if (options.complete && first && !fromGenesis) {
    add(first.seq, 'gap', `the history should start at seq 1 but starts at ${first.seq}`);
  }

  const contiguous = options.contiguous ?? true;
  for (const event of events) {
    const { canonical, entry_hash, ...payload } = event;

    const skipped = expectedSeq !== null && event.seq !== expectedSeq;
    if (skipped && (contiguous || event.seq < expectedSeq!)) {
      add(event.seq, 'gap', `expected seq ${expectedSeq} but found ${event.seq}`);
    }
    if (expectedPrev !== null && (contiguous || !skipped) && event.prev_hash !== expectedPrev) {
      add(event.seq, 'broken_link', 'prev_hash does not match the previous entry_hash');
    }
    if ((await sha256Hex(canonical)) !== entry_hash) {
      add(event.seq, 'hash_mismatch', 'entry_hash is not sha256(canonical)');
    }
    try {
      if (canonicalize(payload) !== canonical) {
        add(event.seq, 'canonical_mismatch', 'the shown fields differ from what was hashed');
      }
    } catch (err) {
      add(event.seq, 'invalid_payload', err instanceof Error ? err.message : String(err));
    }

    expectedPrev = entry_hash;
    expectedSeq = event.seq + 1;
  }

  const last = events.at(-1);
  const head = last ? { seq: last.seq, entry_hash: last.entry_hash } : null;
  const expected = options.expectedHead;
  if (expected && head && !sameHead(head, expected)) {
    add(head.seq, 'head_mismatch', 'the last event is not the head the export claims');
  }
  if (options.complete && expected && !head && expected.seq > 0) {
    add(expected.seq, 'head_mismatch', `${expected.seq} entries should exist but none do`);
  }

  return { ok: problems.length === 0, checked: events.length, fromGenesis, head, problems };
}

function sameHead(a: ChainHead, b: ChainHead): boolean {
  return a.seq === b.seq && a.entry_hash === b.entry_hash;
}

export type PreviousHeadComparison =
  | { ok: true }
  | { ok: false; code: 'previous_head_missing' | 'previous_head_changed'; message: string };

/**
 * The anchor check (Audit Log Spec §9.4): every entry hash covers all history before it, so if
 * an older download's head is still in the chain with the same hash, nothing before it changed.
 */
export function compareWithPreviousHead(
  events: readonly ExportedAuditEvent[],
  previous: ChainHead,
): PreviousHeadComparison {
  const match = events.find((e) => e.seq === previous.seq);
  if (!match) {
    return {
      ok: false,
      code: 'previous_head_missing',
      message: `seq ${previous.seq} from the older download is not in this chain (history rolled back?)`,
    };
  }
  if (match.entry_hash !== previous.entry_hash) {
    return {
      ok: false,
      code: 'previous_head_changed',
      message: `seq ${previous.seq} has a different hash than in the older download (history rewritten)`,
    };
  }
  return { ok: true };
}
