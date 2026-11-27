/**
 * The self-check (Audit Log Spec §7): the whole chain is verified at startup, every night and
 * on request. A failure is remembered, so everyone is warned, and written to the log.
 */
import type { ChainVerification } from '@hha/shared';
import type { Db } from '../db/client.js';
import { chainFailed, notify } from '../notifications/notify.js';
import { appendAudit, SYSTEM_ACTOR } from './append.js';
import { checkStoredChain } from './read.js';

export interface ChainStatus {
  /** Null until a check has finished. */
  ok: boolean | null;
  checkedAt: string | null;
  /** The first entry that does not check out. */
  problemSeq: number | null;
}

export type ChainMonitor = ReturnType<typeof createChainMonitor>;

export function createChainMonitor(
  db: Db,
  log: (message: string, error?: unknown) => void = console.error,
) {
  let status: ChainStatus = { ok: null, checkedAt: null, problemSeq: null };

  const note = (result: Pick<ChainVerification, 'ok' | 'problems'>) => {
    status = {
      ok: result.ok,
      checkedAt: new Date().toISOString(),
      problemSeq: result.problems[0]?.seq ?? null,
    };
  };

  return {
    status: () => status,
    /** Takes the result of a check made elsewhere (Verify now). */
    note,
    async check(): Promise<ChainStatus> {
      try {
        const result = await checkStoredChain(db);
        note(result);
        const [first] = result.problems;
        if (first) {
          log(`The audit log does not check out from entry #${first.seq}: ${first.message}`);
          await db.transaction(async (tx) => {
            // People first, the audit log last: the order every change takes its locks in.
            await notify(tx, chainFailed(first.seq));
            await appendAudit(tx, {
              actor: SYSTEM_ACTOR,
              entity: { type: 'audit', id: 'chain' },
              action: 'system.verify_failed',
              summary: `The audit log check failed at entry #${first.seq}`,
              diff: {
                before: null,
                after: {
                  ok: false,
                  checked: result.checked,
                  first_problem_seq: first.seq,
                  first_problem_code: first.code,
                },
              },
            });
          });
        }
      } catch (error) {
        // Never take the app down: a database that is away says nothing about the chain.
        log('The audit log check could not finish', error);
      }
      return status;
    },
  };
}

/** Milliseconds from `now` until the clock in `timeZone` next reads hour:minute. */
export function msUntilLocalTime(
  now: Date,
  timeZone: string,
  hour: number,
  minute: number,
): number {
  const parts = new Intl.DateTimeFormat('en-AU', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const seconds = get('hour') * 3600 + get('minute') * 60 + get('second');
  const day = 86_400;
  const wait = (hour * 3600 + minute * 60 - seconds + day) % day || day;
  return wait * 1000 - now.getMilliseconds();
}

/** Runs `task` after each `delay()`, until the returned function is called. */
export function scheduleDaily(task: () => Promise<unknown>, delay: () => number): () => void {
  let timer: ReturnType<typeof setTimeout>;
  const next = () => {
    timer = setTimeout(() => {
      next();
      void task();
    }, delay());
    // Waiting for tonight should not keep a process alive on its own.
    timer.unref?.();
  };
  next();
  return () => clearTimeout(timer);
}
