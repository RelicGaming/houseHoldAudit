import { formatDateAU, formatDateTimeAU, todayIn } from '@hha/shared';
import type { Health } from '../status.js';
import { Card } from '../ui.js';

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

export function Home(props: {
  name: string;
  timezone: string;
  health: Health | null;
  error: string | null;
  checkedAt: Date | null;
}) {
  const { health, error, checkedAt, timezone } = props;
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Welcome home, {props.name}</h1>
      <p className="mt-1 text-slate-600 dark:text-slate-400">
        Today is {formatDateAU(todayIn(timezone))}. Projects and the dashboard arrive in later
        slices.
      </p>
      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <Card title="Server">
          {error ? (
            <p className="text-sm text-red-700 dark:text-red-400">
              Can't reach the server: {error}
            </p>
          ) : !health ? (
            <p className="text-sm text-slate-500">Checking…</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              <StatusPill
                ok={health.db === 'ok'}
                label={health.db === 'ok' ? 'Database connected' : 'Database down'}
              />
              <StatusPill
                ok={health.chain === 'ok'}
                label={
                  health.chain === 'ok' ? 'Audit chain consistent' : `Audit chain: ${health.chain}`
                }
              />
            </div>
          )}
          {checkedAt && (
            <p className="mt-3 text-xs text-slate-500">
              Checked {formatDateTimeAU(checkedAt, timezone)}
            </p>
          )}
        </Card>
        <Card title="Audit chain head">
          {health?.head ? (
            <>
              <p className="text-2xl font-semibold tabular-nums">
                #{health.head.seq.toLocaleString('en-AU')}
              </p>
              <p className="mt-1 break-all font-mono text-xs text-slate-500">
                {health.head.entry_hash}
              </p>
            </>
          ) : (
            <p className="text-sm text-slate-500">—</p>
          )}
        </Card>
      </div>
    </>
  );
}
