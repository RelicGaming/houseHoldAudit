import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createChainMonitor, msUntilLocalTime, scheduleDaily } from '../src/audit/chain-monitor.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { Db } from '../src/db/client.js';
import { browser, startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

describe('when the nightly check runs', () => {
  const hours = (n: number) => n * 3_600_000;

  it.each([
    ['2026-11-27T00:00:00Z', hours(17.5)], // 10:00 in Brisbane
    ['2026-11-27T17:29:00Z', 60_000], // 03:29 in Brisbane
    ['2026-11-27T17:30:00Z', hours(24)], // exactly 03:30
  ])('waits from %s until 03:30 local', (now, ms) => {
    expect(msUntilLocalTime(new Date(now), 'Australia/Brisbane', 3, 30)).toBe(ms);
  });

  it('runs again after each run, until stopped', async () => {
    vi.useFakeTimers();
    try {
      const task = vi.fn(async () => {});
      const stop = scheduleDaily(task, () => 1000);
      await vi.advanceTimersByTimeAsync(2500);
      expect(task).toHaveBeenCalledTimes(2);
      stop();
      await vi.advanceTimersByTimeAsync(5000);
      expect(task).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('survives a database that cannot be reached', async () => {
    const log = vi.fn();
    const monitor = createChainMonitor({} as Db, log);
    await expect(monitor.check()).resolves.toMatchObject({ ok: null });
    expect(log).toHaveBeenCalled();
  });
});

describe.skipIf(!hasTestDb)('the chain check', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });

  const appWithMonitor = async () => {
    const monitor = createChainMonitor(t.db, () => {});
    const config = loadConfig({ NODE_ENV: 'test', DB_PASSWORD: 'unused' });
    const app = await buildApp({ config, db: t.db, monitor });
    return { monitor, app };
  };
  const failures = () =>
    t.sql<{ canonical: string }[]>`
      SELECT canonical FROM audit_log WHERE action = 'system.verify_failed'`;

  it('says nothing until it has run, then passes a good chain without writing', async () => {
    const { monitor, app } = await appWithMonitor();
    const b = browser(app);
    await b.login('sam', t.passwords.sam);
    expect((await b.get('/api/v1/audit/status')).json()).toEqual({
      ok: null,
      checkedAt: null,
      problemSeq: null,
    });
    await monitor.check();
    expect((await b.get('/api/v1/audit/status')).json()).toMatchObject({ ok: true });
    expect(await failures()).toHaveLength(0);
    await app.close();
  });

  it('records a failure, raises the alarm for everyone and the health check', async () => {
    const { monitor, app } = await appWithMonitor();
    await t.superuser.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`;
      await tx`UPDATE audit_log SET summary = 'nothing to see' WHERE seq = 3`;
    });
    await monitor.check();

    const [event] = await failures();
    expect(JSON.parse(event!.canonical)).toMatchObject({
      actor: { username: 'system' },
      diff: {
        after: { ok: false, first_problem_seq: 3, first_problem_code: 'canonical_mismatch' },
      },
    });
    const b = browser(app);
    await b.login('jordan', t.passwords.jordan);
    expect((await b.get('/api/v1/audit/status')).json()).toMatchObject({
      ok: false,
      problemSeq: 3,
    });
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(503);
    expect(health.json()).toMatchObject({ status: 'degraded', chain: 'mismatch' });
    await app.close();
  });

  it('is updated by Verify now as well', async () => {
    const { monitor, app } = await appWithMonitor();
    const b = browser(app);
    await b.login('sam', t.passwords.sam);
    await b.get('/api/v1/audit/verify');
    expect(monitor.status()).toMatchObject({ ok: false, problemSeq: 3 });
    await app.close();
  });

  it('offers the offline verifier to download', async () => {
    const b = browser(t.app);
    await b.login('sam', t.passwords.sam);
    const res = await b.get('/api/v1/audit/verifier.html');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/html/);
    expect(res.headers['content-disposition']).toBe('attachment; filename="audit-verifier.html"');
    expect(res.body).toContain('<title>Audit log verifier</title>');
  });
});
