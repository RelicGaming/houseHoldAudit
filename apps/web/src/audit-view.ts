/** Turning filters into a query and a diff into rows for the Audit page. */
export interface AuditFilters {
  from?: string;
  to?: string;
  actor?: string;
  action?: string;
}

export function auditQuery(filters: AuditFilters, before?: number): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value?.trim()) params.set(key, value.trim());
  }
  if (before) params.set('before', String(before));
  const query = params.toString();
  return query ? `?${query}` : '';
}

type Side = Record<string, unknown> | null;

const show = (value: unknown): string =>
  value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);

export function changeRows(diff: { before: Side; after: Side }) {
  const fields = new Set([...Object.keys(diff.before ?? {}), ...Object.keys(diff.after ?? {})]);
  return [...fields].map((field) => ({
    field,
    before: show(diff.before?.[field]),
    after: show(diff.after?.[field]),
  }));
}

export function chainWarning(
  status: { ok: boolean | null; problemSeq: number | null } | null,
): string | null {
  if (status?.ok !== false) return null;
  const where = status.problemSeq ? ` from entry #${status.problemSeq}` : '';
  return `The audit log does not check out${where}. Keep your earlier downloads and compare them.`;
}
