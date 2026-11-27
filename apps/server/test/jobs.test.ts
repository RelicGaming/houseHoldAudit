import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { repeatEvery, startJobs } from '../src/jobs.js';

const HOUR = 3_600_000;

describe('the jobs that run on their own', () => {
  let ran: string[];
  let lines: [string, object, string][];
  let failing: boolean;

  beforeEach(() => {
    vi.useFakeTimers();
    // 11 pm in Brisbane (UTC+10, no daylight saving).
    vi.setSystemTime(new Date('2026-11-27T13:00:00.000Z'));
    ran = [];
    lines = [];
    failing = false;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const start = () =>
    startJobs({
      timeZone: 'Australia/Brisbane',
      chainTime: '03:30',
      dailyTime: '00:10',
      checkChain: async () => {
        ran.push('chain');
        return { ok: true };
      },
      addBillDates: async (today) => {
        if (failing) throw new Error('database away');
        ran.push(`bills ${today}`);
        return 2;
      },
      closeVotes: async () => {
        ran.push('votes');
        return 1;
      },
      notifyBills: async (today) => {
        ran.push(`reminders ${today}`);
        return 3;
      },
      log: {
        info: (data, message) => void lines.push(['info', data, message]),
        error: (data, message) => void lines.push(['error', data, message]),
      },
    });

  it('runs everything once at startup, and says so', async () => {
    const stop = start();
    await vi.advanceTimersByTimeAsync(0);
    expect(ran.sort()).toEqual(['bills 2026-11-27', 'chain', 'reminders 2026-11-27', 'votes']);
    expect(lines).toContainEqual(['info', { ok: true }, 'audit chain checked']);
    expect(lines).toContainEqual([
      'info',
      { billDatesAdded: 2, votesSettled: 1, billReminders: 3 },
      'daily jobs ran',
    ]);
    stop();
  });

  it('runs the daily jobs at their time, for the new day, and the check at its own', async () => {
    const stop = start();
    await vi.advanceTimersByTimeAsync(0);
    ran = [];
    await vi.advanceTimersByTimeAsync(HOUR + 11 * 60_000); // 00:11
    expect(ran).toEqual(['bills 2026-11-28', 'votes', 'reminders 2026-11-28']);
    ran = [];
    await vi.advanceTimersByTimeAsync(3 * HOUR + 20 * 60_000); // 03:31
    expect(ran).toEqual(['chain']);
    ran = [];
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(ran).toEqual(['bills 2026-11-29', 'votes', 'reminders 2026-11-29', 'chain']);
    stop();
  });

  it('keeps going when one job fails', async () => {
    failing = true;
    const stop = start();
    await vi.advanceTimersByTimeAsync(0);
    expect(ran).toContain('votes');
    expect(lines.filter(([level]) => level === 'error').map((l) => l[2])).toEqual([
      'adding bill dates failed',
    ]);
    failing = false;
    ran = [];
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(ran).toContain('bills 2026-11-28');
    stop();
  });

  it('runs nothing more once stopped', async () => {
    const stop = start();
    await vi.advanceTimersByTimeAsync(0);
    stop();
    ran = [];
    await vi.advanceTimersByTimeAsync(48 * HOUR);
    expect(ran).toEqual([]);
  });
});

describe('when the jobs run', () => {
  const load = (env: Record<string, string>) =>
    loadConfig({ NODE_ENV: 'test', DB_PASSWORD: 'x', ...env });

  it('is 00:10 and 03:30 unless set', () => {
    expect(load({})).toMatchObject({ DAILY_JOBS_TIME: '00:10', CHAIN_CHECK_TIME: '03:30' });
    expect(load({ DAILY_JOBS_TIME: '23:59' }).DAILY_JOBS_TIME).toBe('23:59');
  });

  it.each(['24:00', '3:30', '03:60', 'noon'])('refuses %s', (time) => {
    expect(() => load({ CHAIN_CHECK_TIME: time })).toThrow(/CHAIN_CHECK_TIME/);
  });
});

describe('work repeated every few seconds', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('never overlaps itself, survives a failure and stops when told', async () => {
    let started = 0;
    let finish = () => {};
    const errors: unknown[] = [];
    const stop = repeatEvery(
      () => {
        started += 1;
        if (started === 1) return new Promise<void>((resolve) => (finish = resolve));
        return Promise.reject(new Error('database away'));
      },
      1000,
      (err) => errors.push(err),
    );

    await vi.advanceTimersByTimeAsync(3500);
    expect(started).toBe(1);
    finish();
    await vi.advanceTimersByTimeAsync(2000);
    expect(started).toBe(3);
    expect(errors).toHaveLength(2);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(started).toBe(3);
  });
});
