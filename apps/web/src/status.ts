import { useEffect, useState } from 'react';

export interface Meta {
  name: string;
  version: string;
  timezone: string;
  currency: string;
  dateFormat: string;
}

export interface Health {
  status: 'ok' | 'degraded';
  db: 'ok' | 'down';
  chain: 'ok' | 'mismatch' | 'unknown';
  head: { seq: number; entry_hash: string } | null;
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  // /healthz answers 503 with a useful body when something is wrong.
  if (!res.ok && res.status !== 503) throw new Error(`${url}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

/**
 * The app's name and settings, and the server's health, refreshed every 30 seconds and
 * whenever `who` changes (someone signs in or out).
 */
export function useServerStatus(who: string | undefined) {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const [m, h] = await Promise.all([
          getJson<Meta>('/api/v1/meta'),
          getJson<Health>('/healthz'),
        ]);
        if (cancelled) return;
        setMeta(m);
        setHealth(h);
        setError(null);
        setCheckedAt(new Date());
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    };
    void load();
    const timer = setInterval(() => void load(), 30_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [who]);

  return { meta, health, error, checkedAt };
}

export interface ChainStatus {
  ok: boolean | null;
  problemSeq: number | null;
}

/** The result of the last full check, asked again whenever `refresh` changes and every minute. */
export function useChainStatus(signedIn: boolean, refresh: string) {
  const [status, setStatus] = useState<ChainStatus | null>(null);
  useEffect(() => {
    if (!signedIn) return;
    const load = () =>
      getJson<ChainStatus>('/api/v1/audit/status')
        .then(setStatus)
        .catch(() => {});
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => clearInterval(timer);
  }, [signedIn, refresh]);
  return signedIn ? status : null;
}
