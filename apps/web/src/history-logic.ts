/** Paging through what the audit log says about one record, newest first. */

export function historyUrl(type: string, id: string, before: number | null): string {
  const url = `/api/v1/history/${type}/${id}`;
  return before === null ? url : `${url}?before=${before}`;
}

export function joinHistory<T extends { seq: number }>(shown: T[], older: T[]): T[] {
  const seen = new Set(shown.map((e) => e.seq));
  return [...shown, ...older.filter((e) => !seen.has(e.seq))];
}
