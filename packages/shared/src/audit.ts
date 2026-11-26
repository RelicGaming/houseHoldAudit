/**
 * Audit log canonical form and hashing (Audit Log Spec §5).
 *
 * This one module is used by the server, the CLI verifier and the offline verifier page, so
 * all three hash events identically. It only uses the Web Crypto API, which Node and browsers share.
 */

export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export const AUDIT_HASH_VERSION = 1;
export const GENESIS_HASH = '0'.repeat(64);

export interface AuditActor {
  id: string | null;
  username: string;
}

export interface AuditRef {
  type: string;
  id: string;
}

export interface AuditDiff {
  before: { [key: string]: JsonValue } | null;
  after: { [key: string]: JsonValue } | null;
}

/** Everything that is hashed. `entry_hash` itself is not part of it. */
export interface AuditPayload {
  v: typeof AUDIT_HASH_VERSION;
  seq: number;
  occurred_at: string;
  actor: AuditActor;
  entity: AuditRef;
  scope: AuditRef | null;
  action: string;
  summary: string;
  diff: AuditDiff;
  meta: { [key: string]: JsonValue } | null;
  prev_hash: string;
}

const UTC_MILLIS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const HEX64 = /^[0-9a-f]{64}$/;
const ACTION = /^[a-z_]+\.[a-z_]+$/;

/**
 * RFC 8785 (JCS) for the value types the audit log allows: strings, safe integers, booleans,
 * null, arrays and plain objects. Floats are rejected so JCS's number rules never come up.
 * Object keys are sorted by UTF-16 code units, which is what Array.prototype.sort does.
 */
export function canonicalize(value: unknown, path = '$'): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'string':
      return JSON.stringify(value);
    case 'number':
      if (!Number.isSafeInteger(value)) {
        throw new TypeError(
          `${path}: only safe integers are allowed in audit payloads, got ${value}`,
        );
      }
      return Object.is(value, -0) ? '0' : String(value);
    case 'object': {
      if (Array.isArray(value)) {
        return `[${value.map((v, i) => canonicalize(v, `${path}[${i}]`)).join(',')}]`;
      }
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) {
        throw new TypeError(
          `${path}: only plain objects are allowed (got ${proto?.constructor?.name})`,
        );
      }
      const obj = value as Record<string, unknown>;
      const keys = Object.keys(obj).sort();
      const parts: string[] = [];
      for (const key of keys) {
        const v = obj[key];
        if (v === undefined) throw new TypeError(`${path}.${key}: undefined is not allowed`);
        parts.push(`${JSON.stringify(key)}:${canonicalize(v, `${path}.${key}`)}`);
      }
      return `{${parts.join(',')}}`;
    }
    default:
      throw new TypeError(`${path}: ${typeof value} is not allowed in audit payloads`);
  }
}

/** Throws if a payload doesn't have the exact shape the spec requires. */
export function assertAuditPayload(p: AuditPayload): void {
  const keys = Object.keys(p).sort().join(',');
  const expected = 'action,actor,diff,entity,meta,occurred_at,prev_hash,scope,seq,summary,v';
  if (keys !== expected) throw new TypeError(`audit payload keys must be ${expected}, got ${keys}`);
  if (p.v !== AUDIT_HASH_VERSION) throw new TypeError(`unsupported audit hash version ${p.v}`);
  if (!Number.isSafeInteger(p.seq) || p.seq < 1) throw new TypeError(`bad seq ${p.seq}`);
  if (!UTC_MILLIS.test(p.occurred_at))
    throw new TypeError(`occurred_at must be UTC with ms: ${p.occurred_at}`);
  if (!HEX64.test(p.prev_hash)) throw new TypeError('prev_hash must be 64 lowercase hex chars');
  if (!ACTION.test(p.action)) throw new TypeError(`action must look like entity.verb: ${p.action}`);
  if (!p.actor || typeof p.actor.username !== 'string' || p.actor.username === '') {
    throw new TypeError('actor.username is required');
  }
  if (!p.entity?.type || !p.entity?.id) throw new TypeError('entity type and id are required');
  if (p.scope !== null && (!p.scope.type || !p.scope.id))
    throw new TypeError('scope needs type and id');
  if (
    !p.diff ||
    !('before' in p.diff) ||
    !('after' in p.diff) ||
    Object.keys(p.diff).length !== 2
  ) {
    throw new TypeError('diff must be exactly {before, after}');
  }
}

const encoder = new TextEncoder();

export async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoder.encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface HashedAuditEvent {
  canonical: string;
  entry_hash: string;
}

export async function hashAuditPayload(payload: AuditPayload): Promise<HashedAuditEvent> {
  assertAuditPayload(payload);
  const canonical = canonicalize(payload);
  return { canonical, entry_hash: await sha256Hex(canonical) };
}
