import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { base32Decode, totpCode } from '../src/auth/totp.js';
import { browser, startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

interface Person {
  id: string;
  username: string;
  displayName: string;
  role: 'admin' | 'member';
  status: 'active' | 'disabled';
  isVotingMember: boolean;
  totpEnabled: boolean;
}

describe.skipIf(!hasTestDb)('admin: users and household', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.sql`UPDATE users SET role = CASE username WHEN 'alex' THEN 'admin' ELSE 'member' END,
                  status = 'active', failed_logins = 0, locked_until = NULL,
                  totp_secret_enc = NULL, totp_enabled_at = NULL, totp_last_step = NULL`;
    await t.sql`UPDATE household SET require_totp = false, default_split_mode = 'equal',
                  default_split_bps = NULL`;
  });

  const signedIn = async (username: 'alex' | 'sam' | 'jordan') => {
    const b = browser(t.app);
    expect((await b.login(username, t.passwords[username])).statusCode).toBe(200);
    return b;
  };
  const people = async (): Promise<Person[]> =>
    (await (await signedIn('alex')).get('/api/v1/users')).json().users;
  const person = async (username: string) => (await people()).find((p) => p.username === username)!;
  const lastEvent = async () => {
    const [row] = await t.sql<{ action: string; actor_username: string; canonical: string }[]>`
      SELECT action, actor_username, canonical FROM audit_log ORDER BY seq DESC LIMIT 1`;
    return { ...row!, diff: JSON.parse(row!.canonical).diff };
  };
  const eventCount = async () => {
    const [row] = await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log`;
    return row!.n;
  };

  it.each([
    ['GET', '/api/v1/users'],
    ['POST', '/api/v1/users'],
    ['GET', '/api/v1/household'],
    ['PATCH', '/api/v1/household'],
  ] as const)('keeps %s %s for admins', async (method, url) => {
    const res = await (await signedIn('sam')).send(method, url, method === 'GET' ? undefined : {});
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: 'admin_only' });
  });

  it('lists everyone without any secret', async () => {
    const list = await people();
    expect(list.map((p) => p.username)).toEqual(['alex', 'jordan', 'sam']);
    expect(list[0]).toEqual({
      id: expect.any(String),
      username: 'alex',
      displayName: 'Alex',
      role: 'admin',
      status: 'active',
      isVotingMember: true,
      totpEnabled: false,
    });
  });

  describe('adding someone', () => {
    const newcomer = { username: 'casey', displayName: 'Casey', role: 'member' };

    it('gives a one-time password that works, and records no secret', async () => {
      const admin = await signedIn('alex');
      const res = await admin.post('/api/v1/users', newcomer);
      expect(res.statusCode).toBe(201);
      const { temporaryPassword } = res.json();
      expect(temporaryPassword.length).toBeGreaterThanOrEqual(12);
      const event = await lastEvent();
      expect(event).toMatchObject({ action: 'user.created', actor_username: 'alex' });
      expect(event.diff.after).toMatchObject({ username: 'casey', role: 'member' });
      expect(event.canonical).not.toContain(temporaryPassword);
      expect((await browser(t.app).login('casey', temporaryPassword)).statusCode).toBe(200);
    });

    it('refuses a username that is taken, whatever its case', async () => {
      const admin = await signedIn('alex');
      const res = await admin.post('/api/v1/users', { ...newcomer, username: 'SAM' });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'username_taken' });
    });

    it('refuses an unusable username', async () => {
      const admin = await signedIn('alex');
      const res = await admin.post('/api/v1/users', { ...newcomer, username: 'two words' });
      expect(res.statusCode).toBe(400);
    });
  });

  describe('changing someone', () => {
    it('records only what changed', async () => {
      const admin = await signedIn('alex');
      const sam = await person('sam');
      const res = await admin.patch(`/api/v1/users/${sam.id}`, {
        displayName: 'Samantha',
        isVotingMember: true,
      });
      expect(res.statusCode).toBe(200);
      const event = await lastEvent();
      expect(event.action).toBe('user.updated');
      expect(event.diff).toEqual({
        before: { display_name: 'Sam' },
        after: { display_name: 'Samantha' },
      });
      await admin.patch(`/api/v1/users/${sam.id}`, { displayName: 'Sam' });
    });

    it('records a role change as its own event, effective at once', async () => {
      const admin = await signedIn('alex');
      const samBrowser = await signedIn('sam');
      const sam = await person('sam');
      await admin.patch(`/api/v1/users/${sam.id}`, { role: 'admin' });
      expect((await lastEvent()).action).toBe('user.role_changed');
      expect((await samBrowser.get('/api/v1/users')).statusCode).toBe(200);
    });

    it('writes nothing when nothing changes', async () => {
      const admin = await signedIn('alex');
      const sam = await person('sam');
      const before = await eventCount();
      expect((await admin.patch(`/api/v1/users/${sam.id}`, { role: 'member' })).statusCode).toBe(
        200,
      );
      expect(await eventCount()).toBe(before);
    });

    it('answers 404 for someone who does not exist', async () => {
      const admin = await signedIn('alex');
      const res = await admin.patch('/api/v1/users/01936f00-0000-7000-8000-000000000000', {
        role: 'admin',
      });
      expect(res.statusCode).toBe(404);
    });

    it('will not demote the only admin', async () => {
      const admin = await signedIn('alex');
      const alex = await person('alex');
      const res = await admin.patch(`/api/v1/users/${alex.id}`, { role: 'member' });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'last_admin' });
    });

    it('keeps one admin when two admins demote each other at once', async () => {
      await t.sql`UPDATE users SET role = 'admin' WHERE username = 'sam'`;
      const alexBrowser = await signedIn('alex');
      const samBrowser = await signedIn('sam');
      const [alex, sam] = [await person('alex'), await person('sam')];
      const results = await Promise.all([
        alexBrowser.patch(`/api/v1/users/${sam.id}`, { role: 'member' }),
        samBrowser.patch(`/api/v1/users/${alex.id}`, { role: 'member' }),
      ]);
      expect(results.filter((r) => r.statusCode === 200)).toHaveLength(1);
      const [row] = await t.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM users WHERE role = 'admin' AND status = 'active'`;
      expect(row!.n).toBe(1);
    });
  });

  describe('disabling and enabling', () => {
    it('signs them out, blocks sign-in, and records it', async () => {
      const admin = await signedIn('alex');
      const jordanBrowser = await signedIn('jordan');
      const jordan = await person('jordan');
      const res = await admin.post(`/api/v1/users/${jordan.id}/disable`);
      expect(res.statusCode).toBe(200);
      expect(res.json().user.status).toBe('disabled');
      expect((await lastEvent()).action).toBe('user.disabled');
      expect((await jordanBrowser.get('/api/v1/auth/me')).statusCode).toBe(401);
      expect((await browser(t.app).login('jordan', t.passwords.jordan)).statusCode).toBe(401);

      const back = await admin.post(`/api/v1/users/${jordan.id}/enable`);
      expect(back.json().user.status).toBe('active');
      expect((await lastEvent()).action).toBe('user.enabled');
      expect((await jordanBrowser.get('/api/v1/auth/me')).statusCode).toBe(401);
      expect((await browser(t.app).login('jordan', t.passwords.jordan)).statusCode).toBe(200);
    });

    it('will not let you disable yourself', async () => {
      const admin = await signedIn('alex');
      const res = await admin.post(`/api/v1/users/${(await person('alex')).id}/disable`);
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'not_yourself' });
    });
  });

  describe('resetting a password', () => {
    it('replaces it, signs them out, lifts a lockout and records it', async () => {
      const admin = await signedIn('alex');
      const jordanBrowser = await signedIn('jordan');
      const jordan = await person('jordan');
      await t.sql`UPDATE users SET failed_logins = 9, locked_until = now() + interval '1 hour'
                   WHERE username = 'jordan'`;
      const res = await admin.post(`/api/v1/users/${jordan.id}/reset-password`);
      expect(res.statusCode).toBe(200);
      const { temporaryPassword } = res.json();
      const event = await lastEvent();
      expect(event).toMatchObject({ action: 'user.password_reset', actor_username: 'alex' });
      expect(event.canonical).not.toContain(temporaryPassword);
      expect((await jordanBrowser.get('/api/v1/auth/me')).statusCode).toBe(401);
      expect((await browser(t.app).login('jordan', t.passwords.jordan)).statusCode).toBe(401);
      expect((await browser(t.app).login('jordan', temporaryPassword)).statusCode).toBe(200);
      t.passwords.jordan = temporaryPassword;
    });

    it('is not how you change your own', async () => {
      const admin = await signedIn('alex');
      const res = await admin.post(`/api/v1/users/${(await person('alex')).id}/reset-password`);
      expect(res.statusCode).toBe(409);
    });
  });

  describe('resetting lost two-factor', () => {
    /** Sam signs in, then turns two-factor on. */
    const enrolSam = async () => {
      const b = await signedIn('sam');
      const { secret } = (
        await b.post('/api/v1/auth/totp/setup', { password: t.passwords.sam })
      ).json();
      const res = await b.post('/api/v1/auth/totp/enable', {
        code: totpCode(base32Decode(secret)),
      });
      expect(res.statusCode).toBe(200);
      return b;
    };
    const reset = async (username: string) => {
      const admin = await signedIn('alex');
      return admin.post(`/api/v1/users/${(await person(username)).id}/reset-totp`);
    };

    it('turns it off, signs them out and records who did it', async () => {
      const samBrowser = await enrolSam();
      const res = await reset('sam');
      expect(res.statusCode).toBe(200);
      expect(res.json().user.totpEnabled).toBe(false);
      expect(await lastEvent()).toMatchObject({
        action: 'user.totp_reset',
        actor_username: 'alex',
      });
      expect((await samBrowser.get('/api/v1/auth/me')).statusCode).toBe(401);
      // The password alone is enough again.
      expect((await browser(t.app).login('sam', t.passwords.sam)).json().user).toBeDefined();
    });

    it('leaves no usable secret or recovery code behind, and lifts a lockout', async () => {
      await enrolSam();
      await t.sql`UPDATE users SET failed_logins = 9, locked_until = now() + interval '1 hour'
                   WHERE username = 'sam'`;
      await reset('sam');
      const [row] = await t.sql`
        SELECT totp_secret_enc, totp_enabled_at, failed_logins, locked_until,
               (SELECT count(*)::int FROM totp_recovery_codes c
                 WHERE c.user_id = u.id AND used_at IS NULL) AS codes
          FROM users u WHERE username = 'sam'`;
      expect(row).toMatchObject({
        totp_secret_enc: null,
        totp_enabled_at: null,
        failed_logins: 0,
        locked_until: null,
        codes: 0,
      });
    });

    it('makes them set it up again when the household requires it', async () => {
      await enrolSam();
      const admin = await signedIn('alex');
      const sam = await person('sam');
      await t.sql`UPDATE household SET require_totp = true`;
      await t.sql`UPDATE users SET totp_enabled_at = now(), totp_secret_enc = '\\x00'
                   WHERE username = 'alex'`;
      await t.sql`UPDATE sessions SET mfa_passed = true`;
      expect((await admin.post(`/api/v1/users/${sam.id}/reset-totp`)).statusCode).toBe(200);
      const again = browser(t.app);
      await again.login('sam', t.passwords.sam);
      expect((await again.get('/api/v1/auth/me')).json().totpEnrolmentRequired).toBe(true);
    });

    it('writes nothing for someone who does not have it on', async () => {
      const admin = await signedIn('alex');
      const jordan = await person('jordan');
      const before = await eventCount();
      expect((await admin.post(`/api/v1/users/${jordan.id}/reset-totp`)).statusCode).toBe(200);
      expect(await eventCount()).toBe(before);
    });

    it('is not how you turn off your own', async () => {
      const res = await reset('alex');
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'not_yourself' });
    });

    it('is for admins only', async () => {
      const b = await signedIn('jordan');
      const res = await b.post(`/api/v1/users/${(await person('sam')).id}/reset-totp`);
      expect(res.statusCode).toBe(403);
    });
  });

  describe('household settings', () => {
    it('shows them', async () => {
      const res = await (await signedIn('alex')).get('/api/v1/household');
      expect(res.json().household).toEqual({
        name: 'Demo household',
        voteRule: 'unanimous',
        revoteEnabled: true,
        revoteChangeBps: 1000,
        defaultSplitMode: 'equal',
        defaultSplitBps: null,
        requireTotp: false,
      });
    });

    it('records what changed, before and after', async () => {
      const admin = await signedIn('alex');
      const res = await admin.patch('/api/v1/household', {
        revoteChangeBps: 1500,
        revoteEnabled: true,
      });
      expect(res.statusCode).toBe(200);
      const event = await lastEvent();
      expect(event.action).toBe('household.settings_changed');
      expect(event.diff).toEqual({
        before: { revote_change_bps: 1000 },
        after: { revote_change_bps: 1500 },
      });
      await admin.patch('/api/v1/household', { revoteChangeBps: 1000 });
    });

    it('writes nothing when nothing changes', async () => {
      const admin = await signedIn('alex');
      const before = await eventCount();
      const res = await admin.patch('/api/v1/household', { name: 'Demo household' });
      expect(res.statusCode).toBe(200);
      expect(await eventCount()).toBe(before);
    });

    it('accepts custom shares that add up to 100 %', async () => {
      const admin = await signedIn('alex');
      const [alex, jordan, sam] = await people();
      const shares = { [alex!.id]: 5000, [jordan!.id]: 2500, [sam!.id]: 2500 };
      const res = await admin.patch('/api/v1/household', {
        defaultSplitMode: 'custom',
        defaultSplitBps: shares,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().household.defaultSplitBps).toEqual(shares);
      expect((await lastEvent()).diff.after.default_split_bps).toEqual(shares);
    });

    it.each([
      ['shares that do not add up', (ids: string[]) => ({ [ids[0]!]: 5000 })],
      ['a share for a stranger', () => ({ '01936f00-0000-7000-8000-000000000000': 10000 })],
      ['no shares', () => undefined],
    ])('rejects a custom split with %s', async (_what, shares) => {
      const admin = await signedIn('alex');
      const ids = (await people()).map((p) => p.id);
      const res = await admin.patch('/api/v1/household', {
        defaultSplitMode: 'custom',
        defaultSplitBps: shares(ids),
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: 'bad_split' });
    });

    it('can require two-factor, which then applies to the admin too', async () => {
      const admin = await signedIn('alex');
      expect((await admin.patch('/api/v1/household', { requireTotp: true })).statusCode).toBe(200);
      const blocked = await admin.get('/api/v1/users');
      expect(blocked.json()).toMatchObject({ error: 'totp_enrolment_required' });
    });

    it('will not require two-factor when the server cannot set it up', async () => {
      const keyless = await startTestApp({ APP_ENCRYPTION_KEY: '' });
      try {
        const admin = browser(keyless.app);
        await admin.login('alex', keyless.passwords.alex);
        const res = await admin.patch('/api/v1/household', { requireTotp: true });
        expect(res.statusCode).toBe(409);
        expect(res.json()).toMatchObject({ error: 'totp_unavailable' });
      } finally {
        await keyless.close();
      }
    });
  });
});
