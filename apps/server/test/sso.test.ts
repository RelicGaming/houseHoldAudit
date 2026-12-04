import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { moneyHelpers, type Name } from './helpers/money.js';
import { ORIGIN, startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';
import {
  CLIENT_ID,
  CLIENT_SECRET,
  startFakeIdp,
  type FakeIdp,
  type Mischief,
} from './helpers/fake-idp.js';

const CALLBACK = `${ORIGIN}/api/v1/auth/sso/callback`;

describe.skipIf(!hasTestDb)('signing in with an OpenID Connect provider', () => {
  let t: TestApp;
  let idp: FakeIdp;
  const h = moneyHelpers(() => t);
  let people: Record<Name, string>;

  beforeAll(async () => {
    idp = await startFakeIdp();
    t = await startTestApp({
      OIDC_ISSUER_URL: idp.issuer,
      OIDC_CLIENT_ID: CLIENT_ID,
      OIDC_CLIENT_SECRET: CLIENT_SECRET,
      OIDC_NAME: 'Authentik',
    });
    people = await h.ids();
  });
  afterAll(async () => {
    await t?.close();
    await idp?.close();
  });

  let nextAddress = 1;
  /** One browser's cookies: the session, and the short-lived one a sign-in carries. */
  const visitor = () => {
    const n = nextAddress++;
    const jar = new Map<string, string>();
    const go = async (url: string) => {
      const res = await t.app.inject({
        method: 'GET',
        url: url.startsWith('http') ? new URL(url).pathname + new URL(url).search : url,
        remoteAddress: `10.7.${Math.floor(n / 250)}.${(n % 250) + 1}`,
        headers: {
          'user-agent': 'test-browser',
          cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
        },
      });
      for (const c of res.cookies) {
        if (c.value) jar.set(c.name, c.value);
        else jar.delete(c.name);
      }
      return { res, location: String(res.headers.location ?? '') };
    };
    return {
      jar,
      go,
      /** Starts, signs in at the provider as `person`, and comes back. */
      through: async (
        start: string,
        person: { sub: string; email?: string; name?: string },
        mischief: Mischief = {},
      ) => {
        const out = await go(start);
        expect(out.res.statusCode).toBe(302);
        return go(idp.approve(out.location, person, mischief));
      },
      me: () => go('/api/v1/auth/me'),
    };
  };
  const signedInVisitor = async (who: Name) => {
    const v = visitor();
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      remoteAddress: `10.8.${Math.floor(nextAddress / 250)}.${(nextAddress++ % 250) + 1}`,
      headers: { origin: ORIGIN },
      payload: { username: who, password: t.passwords[who] },
    });
    expect(`${res.statusCode} ${res.body}`).toMatch(/^200/);
    v.jar.set('hha_session', res.cookies.find((c) => c.name === 'hha_session')!.value);
    return v;
  };

  const sessions = async () =>
    (await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM sessions`)[0]!.n;
  const identities = async () =>
    t.sql<{ username: string; issuer: string; subject: string }[]>`
      SELECT u.username, i.issuer, i.subject
        FROM user_identities i JOIN users u ON u.id = i.user_id ORDER BY u.username`;
  const lastEvent = async () => {
    const [row] = await t.sql<{ action: string; summary: string; canonical: string }[]>`
      SELECT action, summary, canonical FROM audit_log ORDER BY seq DESC LIMIT 1`;
    return row!;
  };
  /** Links `sub` at the provider to this person. */
  const link = async (who: Name, sub: string) => {
    const v = await signedInVisitor(who);
    const back = await v.through('/api/v1/auth/sso/link', { sub, email: `${sub}@home.example` });
    expect(back.location).toBe('/settings?sso=linked');
    return v;
  };
  const clearLinks = () => t.superuser`DELETE FROM user_identities`;

  it('tells the sign-in page whether there is a provider, and what it is called', async () => {
    expect((await visitor().go('/api/v1/auth/sso')).res.json()).toEqual({
      enabled: true,
      name: 'Authentik',
    });
  });

  it('sends people to the provider with everything a safe sign-in needs', async () => {
    const { res, location } = await visitor().go('/api/v1/auth/sso/start');
    expect(res.statusCode).toBe(302);
    const url = new URL(location);
    expect(url.origin).toBe(idp.issuer);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: 'code',
      client_id: CLIENT_ID,
      redirect_uri: CALLBACK,
      code_challenge_method: 'S256',
    });
    expect(url.searchParams.get('scope')).toContain('openid');
    expect(url.searchParams.get('state')).toBeTruthy();
    expect(url.searchParams.get('nonce')).toBeTruthy();
    expect(url.searchParams.get('code_challenge')).toBeTruthy();
    // What it must remember is kept out of reach of scripts, and holds no readable secrets.
    const cookie = res.cookies.find((c) => c.name === 'hha_sso')!;
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/api/v1/auth/sso' });
    expect(cookie.value).not.toContain(url.searchParams.get('state')!);
  });

  it('sends someone back with a message when they have tried too often', async () => {
    const attempt = () =>
      t.app.inject({
        method: 'GET',
        url: '/api/v1/auth/sso/start',
        remoteAddress: '10.6.6.6',
      });
    for (let i = 0; i < 10; i++) expect((await attempt()).statusCode).toBe(302);
    const eleventh = await attempt();
    expect(eleventh.statusCode).toBe(302);
    expect(eleventh.headers.location).toBe('/?sso_error=busy');
  });

  it('also limits coming back, with the same message', async () => {
    const back = () =>
      t.app.inject({
        method: 'GET',
        url: '/api/v1/auth/sso/callback?error=access_denied',
        remoteAddress: '10.6.6.7',
      });
    for (let i = 0; i < 10; i++)
      expect((await back()).headers.location).toBe('/?sso_error=expired');
    expect((await back()).headers.location).toBe('/?sso_error=busy');
  });

  describe('linking an account', () => {
    it('needs someone signed in', async () => {
      expect((await visitor().go('/api/v1/auth/sso/link')).res.statusCode).toBe(401);
    });

    it('ties the provider’s login to the person, and records it', async () => {
      await clearLinks();
      await link('sam', 'sam-at-authentik');
      expect(await identities()).toEqual([
        { username: 'sam', issuer: idp.issuer, subject: 'sam-at-authentik' },
      ]);
      expect(await lastEvent()).toMatchObject({
        action: 'auth.sso_linked',
        summary: 'Sam linked Authentik to their account',
      });
    });

    it('shows a person what they have linked, and lets them undo it', async () => {
      await clearLinks();
      const sam = await link('sam', 'sam-at-authentik');
      const listed = (await sam.go('/api/v1/auth/identities')).res.json();
      expect(listed.identities).toEqual([
        expect.objectContaining({ provider: 'Authentik', email: 'sam-at-authentik@home.example' }),
      ]);

      const del = await t.app.inject({
        method: 'DELETE',
        url: `/api/v1/auth/identities/${listed.identities[0].id}`,
        remoteAddress: '10.8.0.2',
        headers: { origin: ORIGIN, cookie: `hha_session=${sam.jar.get('hha_session')}` },
      });
      expect(del.statusCode).toBe(204);
      expect(await identities()).toEqual([]);
      expect(await lastEvent()).toMatchObject({ action: 'auth.sso_unlinked' });
    });

    it('lets nobody unlink someone else’s login, or one that is not there', async () => {
      await clearLinks();
      await link('jordan', 'jordan-at-authentik');
      const [theirs] = await t.sql<{ id: string }[]>`SELECT id FROM user_identities`;
      const sam = await signedInVisitor('sam');
      const cookie = `hha_session=${sam.jar.get('hha_session')}`;
      for (const id of [theirs!.id, '01890000-0000-7000-8000-000000000000']) {
        const res = await t.app.inject({
          method: 'DELETE',
          url: `/api/v1/auth/identities/${id}`,
          remoteAddress: '10.8.0.9',
          headers: { origin: ORIGIN, cookie },
        });
        expect(res.statusCode).toBe(404);
      }
      expect(await identities()).toHaveLength(1);
    });

    it('keeps one provider login for one person', async () => {
      await clearLinks();
      await link('sam', 'shared-login');
      const jordan = await signedInVisitor('jordan');
      const back = await jordan.through('/api/v1/auth/sso/link', { sub: 'shared-login' });
      expect(back.location).toBe('/settings?sso_error=already_linked');
      expect((await identities()).map((i) => i.username)).toEqual(['sam']);
    });

    it('refuses to link while a different person is signed in than the one who started', async () => {
      await clearLinks();
      const sam = await signedInVisitor('sam');
      const started = await sam.go('/api/v1/auth/sso/link');
      const back = idp.approve(started.location, { sub: 'swapped' });
      // The same cookies, but the browser has since been signed in as someone else.
      const jordan = await signedInVisitor('jordan');
      jordan.jar.set('hha_sso', sam.jar.get('hha_sso')!);
      expect((await jordan.go(back)).location).toBe('/settings?sso_error=failed');
      expect(await identities()).toEqual([]);
    });
  });

  describe('signing in', () => {
    it('signs in the person whose account is linked', async () => {
      await clearLinks();
      await link('sam', 'sam-at-authentik');
      const v = visitor();
      const back = await v.through('/api/v1/auth/sso/start', { sub: 'sam-at-authentik' });
      expect(back.location).toBe('/');
      const me = await v.me();
      expect(me.res.statusCode).toBe(200);
      expect(me.res.json().user).toMatchObject({ username: 'sam', displayName: 'Sam' });
      expect(await lastEvent()).toMatchObject({
        action: 'auth.sso_login',
        summary: 'Sam signed in with Authentik',
      });
    });

    it('keeps secrets and tokens out of the audit log', async () => {
      const all = await t.sql<{ canonical: string }[]>`SELECT canonical FROM audit_log`;
      const text = all.map((r) => r.canonical).join();
      expect(text).not.toContain(CLIENT_SECRET);
      expect(text).not.toMatch(/eyJ[\w-]{10,}\./); // an ID token
    });

    it('does not sign in someone who has not linked, and never matches on email', async () => {
      await clearLinks();
      const before = await sessions();
      const v = visitor();
      const back = await v.through('/api/v1/auth/sso/start', {
        sub: 'stranger',
        email: 'sam@home.example',
      });
      expect(back.location).toBe('/?sso_error=not_linked');
      expect((await v.me()).res.statusCode).toBe(401);
      expect(await sessions()).toBe(before);
      expect(await lastEvent()).toMatchObject({ action: 'auth.login_failed' });
      expect((await lastEvent()).canonical).toContain('sso_not_linked');
    });

    it('does not sign in someone who has been disabled', async () => {
      await clearLinks();
      await link('jordan', 'jordan-at-authentik');
      await t.sql`UPDATE users SET status = 'disabled' WHERE id = ${people.jordan}`;
      const v = visitor();
      const back = await v.through('/api/v1/auth/sso/start', { sub: 'jordan-at-authentik' });
      expect(back.location).toBe('/?sso_error=disabled');
      expect((await v.me()).res.statusCode).toBe(401);
      await t.sql`UPDATE users SET status = 'active' WHERE id = ${people.jordan}`;
    });

    it('trusts the provider’s own checks instead of asking for a code again', async () => {
      await clearLinks();
      await link('alex', 'alex-at-authentik');
      await t.superuser`UPDATE users SET totp_secret_enc = '\\x00', totp_enabled_at = now()
                         WHERE id = ${people.alex}`;
      const v = visitor();
      await v.through('/api/v1/auth/sso/start', { sub: 'alex-at-authentik' });
      expect((await v.me()).res.statusCode).toBe(200);
      await t.superuser`UPDATE users SET totp_secret_enc = NULL, totp_enabled_at = NULL
                         WHERE id = ${people.alex}`;
    });

    it('does not then insist on two-factor set up here, when the household requires it', async () => {
      await clearLinks();
      await link('sam', 'sam-at-authentik');
      await t.superuser`UPDATE household SET require_totp = true`;
      const v = visitor();
      await v.through('/api/v1/auth/sso/start', { sub: 'sam-at-authentik' });
      expect((await v.me()).res.json().totpEnrolmentRequired).toBe(false);
      await t.superuser`UPDATE household SET require_totp = false`;
    });
  });

  describe('a sign-in that is not what it seems', () => {
    const before = async () => ({ sessions: await sessions(), links: await identities() });

    it('is refused when the browser has nothing to match it to', async () => {
      const starter = visitor();
      const started = await starter.go('/api/v1/auth/sso/start');
      const back = idp.approve(started.location, { sub: 'whoever' });
      const elsewhere = visitor(); // no cookie: a link someone else started
      expect((await elsewhere.go(back)).location).toBe('/?sso_error=expired');
    });

    it.each([
      ['an altered state', (back: string) => back.replace(/state=[^&]+/, 'state=forged'), {}],
      ['an ID token for another nonce', (back: string) => back, { nonce: 'someone-elses' }],
      ['an ID token for another client', (back: string) => back, { audience: 'other-app' }],
      ['an ID token signed with an unknown key', (back: string) => back, { unknownKey: true }],
    ])('is refused with %s', async (_label, change, mischief: Mischief) => {
      await clearLinks();
      await link('sam', 'sam-at-authentik');
      const snapshot = await before();
      const v = visitor();
      const started = await v.go('/api/v1/auth/sso/start');
      const back = change(idp.approve(started.location, { sub: 'sam-at-authentik' }, mischief));
      expect((await v.go(back)).location).toBe('/?sso_error=failed');
      expect((await v.me()).res.statusCode).toBe(401);
      expect(await before()).toEqual(snapshot);
    });

    it("says why in the server log when the provider's token is refused", async () => {
      await clearLinks();
      await link('sam', 'sam-at-authentik');
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const v = visitor();
        const started = await v.go('/api/v1/auth/sso/start');
        const back = idp.approve(
          started.location,
          { sub: 'sam-at-authentik' },
          { audience: 'other-app' },
        );
        await v.go(back);
        expect(log).toHaveBeenCalledWith('sso finish failed', expect.any(Error));
      } finally {
        log.mockRestore();
      }
    });

    it('cannot be replayed', async () => {
      await clearLinks();
      await link('sam', 'sam-at-authentik');
      const v = visitor();
      const started = await v.go('/api/v1/auth/sso/start');
      const back = idp.approve(started.location, { sub: 'sam-at-authentik' });
      const cookie = v.jar.get('hha_sso')!;
      expect((await v.go(back)).location).toBe('/');
      const count = await sessions();

      const again = visitor();
      again.jar.set('hha_sso', cookie);
      expect((await again.go(back)).location).toBe('/?sso_error=failed');
      expect(await sessions()).toBe(count);
    });

    it('is refused once the page it began on is too old', async () => {
      const v = visitor();
      const started = await v.go('/api/v1/auth/sso/start');
      const back = idp.approve(started.location, { sub: 'late' });
      const cookie = v.jar.get('hha_sso')!;
      const real = Date.now;
      Date.now = () => real() + 11 * 60_000;
      try {
        const late = visitor();
        late.jar.set('hha_sso', cookie);
        expect((await late.go(back)).location).toBe('/?sso_error=expired');
      } finally {
        Date.now = real;
      }
    });

    it('is refused when the provider reports an error', async () => {
      const v = visitor();
      await v.go('/api/v1/auth/sso/start');
      expect((await v.go(`${CALLBACK}?error=access_denied`)).location).toBe('/?sso_error=failed');
    });
  });
});

describe.skipIf(!hasTestDb)('without a provider set up', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });

  it('says so, and offers nothing', async () => {
    const asked = await t.app.inject({ method: 'GET', url: '/api/v1/auth/sso' });
    expect(asked.json()).toEqual({ enabled: false, name: '' });
    for (const url of ['/api/v1/auth/sso/start', '/api/v1/auth/sso/callback?code=x']) {
      expect((await t.app.inject({ method: 'GET', url })).statusCode).toBe(404);
    }
  });
});

describe.skipIf(!hasTestDb)('a provider that cannot be reached', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp({
      OIDC_ISSUER_URL: 'http://127.0.0.1:9',
      OIDC_CLIENT_ID: CLIENT_ID,
      OIDC_CLIENT_SECRET: CLIENT_SECRET,
      OIDC_NAME: 'Authentik',
    });
  });
  afterAll(async () => {
    await t?.close();
  });

  it('does not stop the app, and says what is wrong when someone tries it', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/v1/auth/sso/start' });
    // It is a person's browser that asked, so it is sent back with a message, not given JSON.
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/?sso_error=unreachable');
    // Passwords still work.
    const login = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: ORIGIN },
      payload: { username: 'alex', password: t.passwords.alex },
    });
    expect(login.statusCode).toBe(200);
  });
});
