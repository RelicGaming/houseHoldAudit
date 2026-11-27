import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browser, startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

const WRONG = 'not the right password';

describe.skipIf(!hasTestDb)('sign-in', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });

  const lastEvent = async () => {
    const [row] = await t.sql<
      { action: string; actor_username: string; summary: string; canonical: string }[]
    >`SELECT action, actor_username, summary, canonical FROM audit_log ORDER BY seq DESC LIMIT 1`;
    return row!;
  };
  const metaOf = (canonical: string) => JSON.parse(canonical).meta as Record<string, unknown>;

  it('signs in with the right password and sets a locked-down cookie', async () => {
    const b = browser(t.app);
    const res = await b.login('alex', t.passwords.alex);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ user: { username: 'alex', role: 'admin' } });
    expect(res.cookies[0]).toMatchObject({
      name: 'hha_session',
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
    });
    expect(res.cookies[0]!.secure).toBeUndefined(); // plain http in this test
    expect((await b.get('/api/v1/auth/me')).json()).toMatchObject({
      user: { username: 'alex', displayName: 'Alex' },
    });
  });

  it('marks the cookie Secure when the browser used https', async () => {
    const res = await browser(t.app).send(
      'POST',
      '/api/v1/auth/login',
      { username: 'alex', password: t.passwords.alex },
      { origin: 'https://house.example', host: 'house.example' },
    );
    expect(res.cookies[0]!.secure).toBe(true);
  });

  it('always marks the cookie Secure when COOKIE_SECURE is true', async () => {
    const secure = await startTestApp({ COOKIE_SECURE: 'true' });
    try {
      const res = await browser(secure.app).login('alex', secure.passwords.alex);
      expect(res.cookies[0]!.secure).toBe(true);
    } finally {
      await secure.close();
    }
  });

  it('stores only a hash of the session token', async () => {
    const b = browser(t.app);
    await b.login('sam', t.passwords.sam);
    const token = b.cookie!.split('=')[1]!;
    const hash = createHash('sha256').update(token).digest();
    const rows = await t.sql`SELECT 1 FROM sessions WHERE token_hash = ${hash}`;
    expect(rows).toHaveLength(1);
  });

  it('records the sign-in with the device, and never the password', async () => {
    await browser(t.app, { userAgent: 'Kitchen tablet' }).login('jordan', t.passwords.jordan);
    const event = await lastEvent();
    expect(event).toMatchObject({ action: 'auth.login', actor_username: 'jordan' });
    expect(metaOf(event.canonical)).toMatchObject({ user_agent: 'Kitchen tablet' });
    expect(event.canonical).not.toContain(t.passwords.jordan);
  });

  it('accepts the username in any letter case', async () => {
    const res = await browser(t.app).login('ALEX', t.passwords.alex);
    expect(res.statusCode).toBe(200);
  });

  it('refuses a wrong password and records the attempt', async () => {
    const res = await browser(t.app).login('sam', WRONG);
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: 'invalid_credentials' });
    expect(res.cookies).toHaveLength(0);
    const event = await lastEvent();
    expect(event).toMatchObject({ action: 'auth.login_failed', actor_username: 'sam' });
    expect(event.canonical).not.toContain(WRONG);
  });

  it('answers an unknown username the same way, without recording what was typed', async () => {
    const known = await browser(t.app).login('sam', WRONG);
    const unknown = await browser(t.app).login('hunter2-secret', WRONG);
    expect(unknown.statusCode).toBe(401);
    expect(unknown.json()).toEqual(known.json());
    const event = await lastEvent();
    expect(event).toMatchObject({ action: 'auth.login_failed', actor_username: 'anonymous' });
    // People type passwords into the username box, and the log can never be edited.
    expect(event.canonical).not.toContain('hunter2-secret');
  });

  it('refuses a disabled user', async () => {
    await t.sql`UPDATE users SET status = 'disabled' WHERE username = 'jordan'`;
    const res = await browser(t.app).login('jordan', t.passwords.jordan);
    expect(res.statusCode).toBe(401);
    await t.sql`UPDATE users SET status = 'active' WHERE username = 'jordan'`;
  });

  it('pauses sign-in after five failures in a row, even with the right password', async () => {
    for (let i = 0; i < 5; i++) await browser(t.app).login('sam', WRONG);
    const res = await browser(t.app).login('sam', t.passwords.sam);
    expect(res.statusCode).toBe(401);
    expect(metaOf((await lastEvent()).canonical)).toMatchObject({ reason: 'locked' });

    await t.sql`UPDATE users SET locked_until = now() - interval '1 second' WHERE username = 'sam'`;
    expect((await browser(t.app).login('sam', t.passwords.sam)).statusCode).toBe(200);
    const [user] =
      await t.sql`SELECT failed_logins, locked_until FROM users WHERE username = 'sam'`;
    expect(user).toMatchObject({ failed_logins: 0, locked_until: null });
  });

  it('checks no more than five passwords when many guesses arrive at once', async () => {
    await Promise.all(Array.from({ length: 12 }, () => browser(t.app).login('jordan', WRONG)));
    const [user] = await t.sql`SELECT failed_logins FROM users WHERE username = 'jordan'`;
    expect(user!.failed_logins).toBe(5);
    await t.sql`UPDATE users SET failed_logins = 0, locked_until = NULL WHERE username = 'jordan'`;
  });

  it('limits how fast one address may try', async () => {
    const b = browser(t.app);
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await b.login('nobody', WRONG)).statusCode);
    expect(codes.slice(0, 10)).toEqual(Array(10).fill(401));
    expect(codes[10]).toBe(429);
  });

  describe('a signed-in session', () => {
    const signedIn = async (username: 'alex' | 'sam' | 'jordan' = 'alex') => {
      const b = browser(t.app);
      expect((await b.login(username, t.passwords[username])).statusCode).toBe(200);
      return b;
    };
    const age = (b: { cookie: string | undefined }, set: 'idle' | 'expired') => {
      const hash = createHash('sha256').update(b.cookie!.split('=')[1]!).digest();
      return set === 'idle'
        ? t.sql`UPDATE sessions SET last_seen_at = now() - interval '15 days' WHERE token_hash = ${hash}`
        : t.sql`UPDATE sessions SET expires_at = now() - interval '1 second' WHERE token_hash = ${hash}`;
    };

    it('is required by /auth/me', async () => {
      const res = await browser(t.app).get('/api/v1/auth/me');
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ error: 'not_signed_in' });
    });

    it.each(['idle', 'expired'] as const)('stops working once %s', async (how) => {
      const b = await signedIn();
      await age(b, how);
      expect((await b.get('/api/v1/auth/me')).statusCode).toBe(401);
    });

    it('stops working when the user is disabled', async () => {
      const b = await signedIn('jordan');
      await t.sql`UPDATE users SET status = 'disabled' WHERE username = 'jordan'`;
      expect((await b.get('/api/v1/auth/me')).statusCode).toBe(401);
      await t.sql`UPDATE users SET status = 'active' WHERE username = 'jordan'`;
    });

    it('ends on sign-out, which is recorded', async () => {
      const b = await signedIn();
      const old = b.cookie;
      const res = await b.post('/api/v1/auth/logout');
      expect(res.statusCode).toBe(204);
      expect(b.cookie).toBeUndefined();
      b.cookie = old;
      expect((await b.get('/api/v1/auth/me')).statusCode).toBe(401);
      expect((await lastEvent()).action).toBe('auth.logout');
    });

    it('lists your own devices and marks this one', async () => {
      await t.sql`UPDATE sessions SET revoked_at = now() WHERE revoked_at IS NULL`;
      const phone = browser(t.app, { userAgent: 'Phone' });
      await phone.login('alex', t.passwords.alex);
      const laptop = browser(t.app, { userAgent: 'Laptop' });
      await laptop.login('alex', t.passwords.alex);
      await signedIn('sam');
      const { sessions } = (await laptop.get('/api/v1/auth/sessions')).json();
      expect(sessions).toHaveLength(2);
      expect(
        sessions.map((s: { userAgent: string; current: boolean }) => [s.userAgent, s.current]),
      ).toEqual([
        ['Laptop', true],
        ['Phone', false],
      ]);
    });

    it('can sign out one other device', async () => {
      const phone = await signedIn();
      const laptop = await signedIn();
      const { sessions } = (await phone.get('/api/v1/auth/sessions')).json();
      const phoneId = sessions.find((s: { current: boolean }) => s.current).id;
      expect((await laptop.del(`/api/v1/auth/sessions/${phoneId}`)).statusCode).toBe(204);
      expect((await phone.get('/api/v1/auth/me')).statusCode).toBe(401);
      expect((await lastEvent()).action).toBe('auth.session_revoked');
    });

    it('cannot sign out somebody else’s device', async () => {
      const sam = await signedIn('sam');
      const alex = await signedIn();
      const { sessions } = (await sam.get('/api/v1/auth/sessions')).json();
      const res = await alex.del(`/api/v1/auth/sessions/${sessions[0].id}`);
      expect(res.statusCode).toBe(404);
      expect((await sam.get('/api/v1/auth/me')).statusCode).toBe(200);
    });

    it('can sign out all other devices and stay signed in', async () => {
      const phone = await signedIn();
      const laptop = await signedIn();
      const res = await laptop.del('/api/v1/auth/sessions');
      expect(res.statusCode).toBe(200);
      expect(res.json().revoked).toBeGreaterThanOrEqual(1);
      expect((await phone.get('/api/v1/auth/me')).statusCode).toBe(401);
      expect((await laptop.get('/api/v1/auth/me')).statusCode).toBe(200);
      expect((await lastEvent()).action).toBe('auth.session_revoked');
    });
  });

  describe('changing your password', () => {
    const NEW = 'a brand new long passphrase';

    it('refuses a wrong current password', async () => {
      const b = browser(t.app);
      await b.login('sam', t.passwords.sam);
      const res = await b.post('/api/v1/auth/password', {
        currentPassword: WRONG,
        newPassword: NEW,
      });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ error: 'wrong_password' });
    });

    it('refuses a common new password', async () => {
      const b = browser(t.app);
      await b.login('sam', t.passwords.sam);
      const res = await b.post('/api/v1/auth/password', {
        currentPassword: t.passwords.sam,
        newPassword: 'password1234',
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: 'weak_password' });
    });

    it('changes it, signs out other devices and records no secret', async () => {
      const other = browser(t.app);
      await other.login('sam', t.passwords.sam);
      const b = browser(t.app);
      await b.login('sam', t.passwords.sam);
      const res = await b.post('/api/v1/auth/password', {
        currentPassword: t.passwords.sam,
        newPassword: NEW,
      });
      expect(res.statusCode).toBe(204);
      expect((await b.get('/api/v1/auth/me')).statusCode).toBe(200);
      expect((await other.get('/api/v1/auth/me')).statusCode).toBe(401);
      expect((await browser(t.app).login('sam', t.passwords.sam)).statusCode).toBe(401);
      expect((await browser(t.app).login('sam', NEW)).statusCode).toBe(200);
      const [event] = await t.sql<{ canonical: string }[]>`
        SELECT canonical FROM audit_log WHERE action = 'auth.password_changed'`;
      expect(JSON.parse(event!.canonical).diff).toEqual({ before: null, after: null });
      expect(event!.canonical).not.toContain(NEW);
    });
  });
});

describe.skipIf(!hasTestDb)('request guards', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp({ API_DOCS: 'true' });
  });
  afterAll(async () => {
    await t?.close();
  });

  const credentials = () => ({ username: 'alex', password: t.passwords.alex });

  it.each([
    ['no Origin', { origin: '' }],
    ['another site’s Origin', { origin: 'https://evil.example' }],
    ['an opaque Origin', { origin: 'null' }],
  ])('rejects a change sent with %s', async (_what, headers) => {
    const res = await browser(t.app).send('POST', '/api/v1/auth/login', credentials(), headers);
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: 'bad_origin' });
  });

  it('accepts the address the browser actually used', async () => {
    const res = await browser(t.app).send('POST', '/api/v1/auth/login', credentials(), {
      origin: 'http://192.168.1.5:8080',
      host: '192.168.1.5:8080',
    });
    expect(res.statusCode).toBe(200);
  });

  it('accepts only JSON bodies', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'http://localhost:8080', 'content-type': 'text/plain' },
      payload: JSON.stringify(credentials()),
    });
    expect(res.statusCode).toBe(415);
  });

  it('keeps the API docs for signed-in people', async () => {
    const b = browser(t.app);
    expect((await b.get('/api/docs/json')).statusCode).toBe(401);
    await b.login('alex', t.passwords.alex);
    expect((await b.get('/api/docs/json')).statusCode).toBe(200);
  });

  it('guards a route however its path is encoded', async () => {
    expect((await browser(t.app).get('/%61pi/v1/auth/me')).statusCode).toBe(401);
  });

  it('leaves unknown paths as 404s rather than asking you to sign in', async () => {
    expect((await browser(t.app).get('/api/v1/nope')).statusCode).toBe(404);
  });
});
