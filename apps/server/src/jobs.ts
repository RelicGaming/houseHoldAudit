/**
 * What runs on its own: at startup and then daily, the audit chain is verified, bill dates
 * coming into view are added, votes past their closing date are settled and reminders about
 * bills go out. Each run writes a log line, so it can be seen that they happen.
 */
import { todayIn } from '@hha/shared';
import { msUntilLocalTime, scheduleDaily } from './audit/chain-monitor.js';

export interface JobDeps {
  timeZone: string;
  /** "HH:MM" in that timezone. */
  chainTime: string;
  dailyTime: string;
  checkChain: () => Promise<{ ok: boolean | null }>;
  addBillDates: (today: string) => Promise<number>;
  closeVotes: () => Promise<number>;
  notifyBills: (today: string) => Promise<number>;
  log: {
    info: (data: object, message: string) => void;
    error: (data: object, message: string) => void;
  };
}

/** Returns a function that stops them. */
export function startJobs(deps: JobDeps): () => void {
  const { log, timeZone } = deps;
  /** One job failing must not stop the others, or tomorrow's run. */
  const attempt = <T>(work: Promise<T>, failure: string): Promise<T | null> =>
    work.catch((err: unknown) => {
      log.error({ err }, failure);
      return null;
    });
  const at = (time: string) => () => {
    const [hour, minute] = time.split(':').map(Number) as [number, number];
    return msUntilLocalTime(new Date(), timeZone, hour, minute);
  };

  const check = async () => {
    const result = await attempt(deps.checkChain(), 'checking the audit chain failed');
    if (result) log.info({ ok: result.ok }, 'audit chain checked');
  };
  const daily = async () => {
    const billDatesAdded = await attempt(
      deps.addBillDates(todayIn(timeZone)),
      'adding bill dates failed',
    );
    const votesSettled = await attempt(deps.closeVotes(), 'closing votes failed');
    const billReminders = await attempt(
      deps.notifyBills(todayIn(timeZone)),
      'sending bill reminders failed',
    );
    log.info({ billDatesAdded, votesSettled, billReminders }, 'daily jobs ran');
  };

  void check();
  void daily();
  const stopCheck = scheduleDaily(check, at(deps.chainTime));
  const stopDaily = scheduleDaily(daily, at(deps.dailyTime));
  return () => {
    stopCheck();
    stopDaily();
  };
}

/** Runs `task` every `ms`, skipping a turn while the last one is still going. */
export function repeatEvery(
  task: () => Promise<unknown>,
  ms: number,
  onError: (err: unknown) => void,
): () => void {
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    task()
      .catch(onError)
      .finally(() => {
        busy = false;
      });
  }, ms);
  return () => clearInterval(timer);
}
