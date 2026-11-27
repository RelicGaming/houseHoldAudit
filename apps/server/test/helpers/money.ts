/** Signed-in people and a set of accounts, for the money tests. */
import { expect } from 'vitest';
import { browser, type TestApp } from './test-app.js';

export type Name = 'alex' | 'sam' | 'jordan';

export function moneyHelpers(getApp: () => TestApp) {
  const signedIn = async (username: Name) => {
    const t = getApp();
    const b = browser(t.app);
    expect((await b.login(username, t.passwords[username])).statusCode).toBe(200);
    return b;
  };
  const ids = async (): Promise<Record<Name, string>> => {
    const rows = await getApp().sql<{ username: Name; id: string }[]>`
      SELECT username, id FROM users`;
    return Object.fromEntries(rows.map((r) => [r.username, r.id])) as Record<Name, string>;
  };
  /** Creates something as the admin and returns the body, failing loudly if refused. */
  const create = async <T = Record<string, unknown>>(url: string, body: object): Promise<T> => {
    const res = await (await signedIn('alex')).post(url, body);
    expect(`${url} ${res.statusCode} ${res.statusCode === 201 ? '' : res.body}`).toBe(
      `${url} 201 `,
    );
    return res.json() as T;
  };
  const account = async (name: string, type: string, extra: object = {}): Promise<string> =>
    (
      await create<{ account: { id: string } }>('/api/v1/accounts', {
        name,
        type,
        openingDate: '2026-01-01',
        ...extra,
      })
    ).account.id;
  const eventsSince = async (seq: number) => {
    const rows = await getApp().sql<
      { action: string; entity_id: string; scope_id: string | null; canonical: string }[]
    >`SELECT action, entity_id, scope_id, canonical FROM audit_log WHERE seq > ${seq} ORDER BY seq`;
    return rows.map((r) => ({ ...r, diff: JSON.parse(r.canonical).diff }));
  };
  const lastSeq = async () => {
    const [row] = await getApp().sql<{ seq: string }[]>`SELECT seq::text AS seq FROM audit_head`;
    return Number(row!.seq);
  };
  return { signedIn, ids, create, account, eventsSince, lastSeq };
}
