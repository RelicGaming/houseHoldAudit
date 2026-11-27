import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { base32Decode, totpCode } from '../src/auth/totp.js';
import { browser, startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

describe.skipIf(!hasTestDb)('two-factor sign-in', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });

  type User = 'alex' | 'sam' | 'jordan';

  /** Everyone starts each test without two-factor. */
  beforeEach(async () => {
    await t.sql`UPDATE users SET totp_secret_enc = NULL, totp_enabled_at = NULL,
                  totp_last_step = NULL, failed_logins = 0, locked_until = NULL`;
    await t.sql`UPDATE household SET require_totp = false`;
  });

  const signedIn = async (username: User) => {
    const b = browser(t.app);
    expect((await b.login(username, t.passwords[username])).statusCode).toBe(200);
    return b;
  };
  /** A code can be used once; forget that, so a test need not wait thirty seconds. */
  const nextCode = async (secret: string) => {
    await t.sql`UPDATE users SET totp_last_step = NULL`;
    return totpCode(base32Decode(secret));
  };
  const enrol = async (username: User) => {
    const b = await signedIn(username);
    const setup = await b.post('/api/v1/auth/totp/setup', { password: t.passwords[username] });
    expect(setup.statusCode).toBe(200);
    const { secret } = setup.json();
    const enabled = await b.post('/api/v1/auth/totp/enable', {
      code: totpCode(base32Decode(secret)),
    });
    expect(enabled.statusCode).toBe(200);
    return { b, secret, recoveryCodes: enabled.json().recoveryCodes as string[] };
  };
  const actions = async (count: number) => {
    const rows = await t.sql<{ action: string }[]>`
      SELECT action FROM audit_log ORDER BY seq DESC LIMIT ${count}`;
    return rows.map((r) => r.action).reverse();
  };

  describe('turning it on', () => {
    it('asks for your password again, so an unattended screen is not enough', async () => {
      const b = await signedIn('sam');
      const res = await b.post('/api/v1/auth/totp/setup', { password: 'not the password' });
      expect(res.statusCode).toBe(403);
    });

    it('gives a secret and a link, and stores the secret encrypted', async () => {
      const b = await signedIn('sam');
      const res = await b.post('/api/v1/auth/totp/setup', { password: t.passwords.sam });
      const { secret, otpauthUri } = res.json();
      expect(otpauthUri).toContain(`secret=${secret}`);
      const [row] = await t.sql<{ totp_secret_enc: Buffer; totp_enabled_at: Date | null }[]>`
        SELECT totp_secret_enc, totp_enabled_at FROM users WHERE username = 'sam'`;
      expect(row!.totp_enabled_at).toBeNull();
      expect(row!.totp_secret_enc.includes(base32Decode(secret))).toBe(false);
    });

    it('only turns on once a correct code proves the app has the secret', async () => {
      const b = await signedIn('sam');
      await b.post('/api/v1/auth/totp/setup', { password: t.passwords.sam });
      const res = await b.post('/api/v1/auth/totp/enable', { code: '000000' });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: 'wrong_code' });
    });

    it('returns ten recovery codes, signs out other devices and records it', async () => {
      const other = await signedIn('sam');
      const { b, secret, recoveryCodes } = await enrol('sam');
      expect(recoveryCodes).toHaveLength(10);
      expect((await b.get('/api/v1/auth/me')).json().user.totpEnabled).toBe(true);
      expect((await other.get('/api/v1/auth/me')).statusCode).toBe(401);
      expect((await actions(1))[0]).toBe('auth.totp_enabled');
      const [row] = await t.sql<{ canonical: string }[]>`
        SELECT canonical FROM audit_log ORDER BY seq DESC LIMIT 1`;
      expect(row!.canonical).not.toContain(secret);
      expect(row!.canonical).not.toContain(recoveryCodes[0]);
    });

    it('is refused while it is already on', async () => {
      const { b } = await enrol('sam');
      const res = await b.post('/api/v1/auth/totp/setup', { password: t.passwords.sam });
      expect(res.statusCode).toBe(409);
    });
  });

  describe('signing in with it on', () => {
    const halfway = async () => {
      const enrolled = await enrol('sam');
      const b = browser(t.app);
      const res = await b.login('sam', t.passwords.sam);
      expect(res.json()).toEqual({ mfaRequired: true });
      return { ...enrolled, b };
    };

    it('grants nothing after the password alone', async () => {
      const { b } = await halfway();
      const me = await b.get('/api/v1/auth/me');
      expect(me.statusCode).toBe(401);
      expect(me.json()).toMatchObject({ error: 'code_required' });
      expect((await b.get('/api/v1/auth/sessions')).statusCode).toBe(401);
    });

    it('records the sign-in only after the code, with a new session token', async () => {
      const { b, secret } = await halfway();
      expect((await actions(1))[0]).toBe('auth.totp_enabled'); // no auth.login yet
      const pending = b.cookie;
      const res = await b.post('/api/v1/auth/login/totp', { code: await nextCode(secret) });
      expect(res.statusCode).toBe(200);
      expect(b.cookie).not.toBe(pending);
      expect((await b.get('/api/v1/auth/me')).statusCode).toBe(200);
      expect((await actions(1))[0]).toBe('auth.login');
      b.cookie = pending;
      expect((await b.get('/api/v1/auth/me')).statusCode).toBe(401);
    });

    it('refuses a wrong code, and a code already used', async () => {
      const { b, secret } = await halfway();
      expect((await b.post('/api/v1/auth/login/totp', { code: '000000' })).statusCode).toBe(401);
      expect((await actions(1))[0]).toBe('auth.login_failed');
      const code = await nextCode(secret);
      expect((await b.post('/api/v1/auth/login/totp', { code })).statusCode).toBe(200);
      const again = browser(t.app);
      await again.login('sam', t.passwords.sam);
      expect((await again.post('/api/v1/auth/login/totp', { code })).statusCode).toBe(401);
    });

    it('locks the account after five wrong codes, however often the password is re-entered', async () => {
      const { secret } = await halfway();
      for (let i = 0; i < 5; i++) {
        const b = browser(t.app);
        await b.login('sam', t.passwords.sam);
        await b.post('/api/v1/auth/login/totp', { code: '000000' });
      }
      const b = browser(t.app);
      expect((await b.login('sam', t.passwords.sam)).statusCode).toBe(401);
      expect(await nextCode(secret)).toMatch(/^\d{6}$/);
    });

    it('accepts each recovery code once, and records its use', async () => {
      const { b, recoveryCodes } = await halfway();
      const recoveryCode = recoveryCodes[3]!.toUpperCase();
      expect((await b.post('/api/v1/auth/login/totp', { recoveryCode })).statusCode).toBe(200);
      expect(await actions(2)).toEqual(['auth.recovery_code_used', 'auth.login']);
      const again = browser(t.app);
      await again.login('sam', t.passwords.sam);
      const res = await again.post('/api/v1/auth/login/totp', { recoveryCode });
      expect(res.statusCode).toBe(401);
    });

    it('gives only a few minutes to enter the code', async () => {
      const { b, secret } = await halfway();
      const [row] = await t.sql<{ minutes: number }[]>`
        SELECT extract(epoch FROM expires_at - created_at)::int / 60 AS minutes
          FROM sessions ORDER BY created_at DESC LIMIT 1`;
      expect(row!.minutes).toBe(5);
      await t.sql`UPDATE sessions SET expires_at = now() - interval '1 second' WHERE NOT mfa_passed`;
      const res = await b.post('/api/v1/auth/login/totp', { code: await nextCode(secret) });
      expect(res.statusCode).toBe(401);
    });

    it('does not list half-finished sign-ins among your devices', async () => {
      const { b: first, secret } = await halfway();
      const full = browser(t.app);
      await full.login('sam', t.passwords.sam);
      await full.post('/api/v1/auth/login/totp', { code: await nextCode(secret) });
      expect(first.cookie).toBeDefined();
      const { sessions } = (await full.get('/api/v1/auth/sessions')).json();
      expect(sessions).toHaveLength(2); // the one that turned it on, and this one
    });
  });

  describe('turning it off', () => {
    it('needs the password and a code', async () => {
      const { b, secret } = await enrol('sam');
      const wrong = await b.post('/api/v1/auth/totp/disable', {
        password: t.passwords.sam,
        code: '000000',
      });
      expect(wrong.statusCode).toBe(400);
      const res = await b.post('/api/v1/auth/totp/disable', {
        password: t.passwords.sam,
        code: await nextCode(secret),
      });
      expect(res.statusCode).toBe(204);
      expect((await actions(1))[0]).toBe('auth.totp_disabled');
      expect((await browser(t.app).login('sam', t.passwords.sam)).json().user).toBeDefined();
    });
  });

  describe('when the household requires it', () => {
    it('lets you do nothing but enrol until you have', async () => {
      await t.sql`UPDATE household SET require_totp = true`;
      const b = await signedIn('jordan');
      expect((await b.get('/api/v1/auth/me')).json()).toMatchObject({
        totpEnrolmentRequired: true,
      });
      const blocked = await b.get('/api/v1/auth/sessions');
      expect(blocked.statusCode).toBe(403);
      expect(blocked.json()).toMatchObject({ error: 'totp_enrolment_required' });

      const { secret } = (
        await b.post('/api/v1/auth/totp/setup', { password: t.passwords.jordan })
      ).json();
      await b.post('/api/v1/auth/totp/enable', { code: totpCode(base32Decode(secret)) });
      expect((await b.get('/api/v1/auth/sessions')).statusCode).toBe(200);
    });

    it('will not let you turn it off', async () => {
      const { b, secret } = await enrol('sam');
      await t.sql`UPDATE household SET require_totp = true`;
      const res = await b.post('/api/v1/auth/totp/disable', {
        password: t.passwords.sam,
        code: await nextCode(secret),
      });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'totp_required' });
    });
  });
});
