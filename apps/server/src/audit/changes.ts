/** The before/after of an edit, holding only the fields that actually changed. */
import { canonicalize, type JsonValue } from '@hha/shared';

export type Recorded = Record<string, JsonValue>;

export function changedFields(before: Recorded, after: Recorded) {
  const keys = Object.keys(after).filter(
    (key) => canonicalize(before[key] ?? null) !== canonicalize(after[key] ?? null),
  );
  if (keys.length === 0) return null;
  const pick = (side: Recorded): Recorded =>
    Object.fromEntries(keys.map((key) => [key, side[key] ?? null]));
  return { keys, diff: { before: pick(before), after: pick(after) } };
}
