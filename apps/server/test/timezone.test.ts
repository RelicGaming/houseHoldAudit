import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIn } from '@hha/shared';
import { browser, startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

/** 25 hours apart, so their calendar dates always differ. */
const SERVER = 'Pacific/Niue';
const STORED = 'Pacific/Kiritimati';

describe.skipIf(!hasTestDb)('the one timezone is the server’s TZ setting', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp({ TZ: SERVER });
    await t.superuser`UPDATE household SET timezone = ${STORED}`;
  });
  afterAll(async () => {
    await t?.close();
  });

  const alex = async () => {
    const b = browser(t.app);
    await b.login('alex', t.passwords.alex);
    return b;
  };
  const action = (e: { action: string }) => e.action;
  const today = `from=${todayIn(SERVER)}&to=${todayIn(SERVER)}`;

  it('decides which day an audit entry belongs to', async () => {
    const res = await (await alex()).get(`/api/v1/audit?${today}`);
    expect(res.json().events.map(action)).toContain('system.chain_initialized');
  });

  it('does the same for a filtered download', async () => {
    const res = await (await alex()).get(`/api/v1/audit/export.json?${today}`);
    // More than the download's own entry.
    expect(res.json().events.map(action)).toContain('system.chain_initialized');
  });

  it('is what the app tells the browser', async () => {
    const res = await browser(t.app).get('/api/v1/meta');
    expect(res.json().timezone).toBe(SERVER);
  });
});
