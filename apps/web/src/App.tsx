import { useEffect, useState } from 'react';
import { formatDateTimeAU, todayIn, formatDateAU } from '@hha/shared';

interface Meta {
  name: string;
  version: string;
  timezone: string;
  currency: string;
  dateFormat: string;
}

interface Health {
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

const NAV = ['Home', 'Bills', 'Projects', 'Money', 'Audit'] as const;

function StatusPill({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
        ok
          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300'
          : 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300'
      }`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${ok ? 'bg-emerald-500' : 'bg-red-500'}`} />
      {label}
    </span>
  );
}

export function App() {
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
  }, []);

  const tz = meta?.timezone ?? 'Australia/Brisbane';

  return (
    <div className="flex min-h-dvh flex-col pb-16 sm:pb-0">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/90 backdrop-blur dark:border-slate-800 dark:bg-slate-900/90">
        <div className="mx-auto flex max-w-5xl items-center gap-4 px-4 py-3">
          <img src="/icon.svg" alt="" className="h-8 w-8" />
          <span className="font-semibold">{meta?.name ?? 'House Hold Audit'}</span>
          <nav className="ml-auto hidden gap-1 sm:flex" aria-label="Main">
            {NAV.map((item) => (
              <span
                key={item}
                className={`rounded-md px-3 py-1.5 text-sm ${
                  item === 'Home'
                    ? 'bg-brand-50 font-medium text-brand-800 dark:bg-slate-800 dark:text-white'
                    : 'text-slate-400'
                }`}
                aria-disabled={item !== 'Home'}
                title={item === 'Home' ? undefined : 'Coming in a later slice'}
              >
                {item}
              </span>
            ))}
          </nav>
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-6">
        <h1 className="text-2xl font-semibold tracking-tight">Welcome home</h1>
        <p className="mt-1 text-slate-600 dark:text-slate-400">
          Today is {formatDateAU(todayIn(tz))}. This is the Step 3 skeleton: sign-in, bills,
          projects and the audit log screens arrive in the next slices.
        </p>

        <section className="mt-6 grid gap-4 sm:grid-cols-2" aria-label="System status">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="text-sm font-medium text-slate-500 dark:text-slate-400">Server</h2>
            {error ? (
              <p className="mt-2 text-sm text-red-700 dark:text-red-400">
                Can't reach the server: {error}
              </p>
            ) : !health ? (
              <p className="mt-2 text-sm text-slate-500">Checking…</p>
            ) : (
              <div className="mt-2 flex flex-wrap gap-2">
                <StatusPill
                  ok={health.db === 'ok'}
                  label={health.db === 'ok' ? 'Database connected' : 'Database down'}
                />
                <StatusPill
                  ok={health.chain === 'ok'}
                  label={
                    health.chain === 'ok'
                      ? 'Audit chain consistent'
                      : `Audit chain: ${health.chain}`
                  }
                />
              </div>
            )}
            {checkedAt && (
              <p className="mt-3 text-xs text-slate-500">
                Checked {formatDateTimeAU(checkedAt, tz)}
              </p>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="text-sm font-medium text-slate-500 dark:text-slate-400">
              Audit chain head
            </h2>
            {health?.head ? (
              <>
                <p className="mt-2 text-2xl font-semibold tabular-nums">
                  #{health.head.seq.toLocaleString('en-AU')}
                </p>
                <p
                  className="mt-1 break-all font-mono text-xs text-slate-500"
                  title={health.head.entry_hash}
                >
                  {health.head.entry_hash}
                </p>
              </>
            ) : (
              <p className="mt-2 text-sm text-slate-500">—</p>
            )}
          </div>
        </section>
      </main>

      <footer className="hidden border-t border-slate-200 py-3 text-center text-xs text-slate-500 sm:block dark:border-slate-800">
        {meta ? `v${meta.version} · ${meta.currency} · ${meta.dateFormat} · ${meta.timezone}` : ' '}
        {health?.head && ` · Chain #${health.head.seq} · ${health.head.entry_hash.slice(0, 12)}…`}
      </footer>

      {/* Phone navigation */}
      <nav
        className="fixed inset-x-0 bottom-0 grid grid-cols-5 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] sm:hidden dark:border-slate-800 dark:bg-slate-900"
        aria-label="Main"
      >
        {NAV.map((item) => (
          <span
            key={item}
            className={`py-3 text-center text-xs ${item === 'Home' ? 'font-semibold text-brand-700 dark:text-white' : 'text-slate-400'}`}
          >
            {item}
          </span>
        ))}
      </nav>
    </div>
  );
}
