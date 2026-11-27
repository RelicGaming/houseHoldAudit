import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { base32Decode, totpCode } from '../src/auth/totp.js';
import { recoverTwoFactor, runResetCli } from '../src/users/two-factor-reset.js';
import { browser, startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

describe.skipIf(!hasTestDb)('getting back in without the authenticator', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.sql`UPDATE users SET totp_secret_enc = NULL, totp_enabled_at = NULL,
                  totp_last_step = NULL, failed_logins = 0, locked_until = NULL`;
    await t.sql`DELETE FROM sessions`;
    await t.sql`UPDATE household SET require_totp = false`;
  });

  const signIn = async () => {
    const b = browser(t.app);
    const res = await b.login('alex', t.passwords.alex);
    expect(res.statusCode).toBe(200);
    return { b, me: await b.get('/api/v1/auth/me') };
  };
  /** The only admin, with two-factor on. */
  const enrolled = async () => {
    const { b } = await signIn();
    const setup = await b.post('/api/v1/auth/totp/setup', { password: t.passwords.alex });
    const code = totpCode(base32Decode(setup.json().secret));
    const res = await b.post('/api/v1/auth/totp/enable', { code });
    expect(res.statusCode).toBe(200);
    return b;
  };
  const lastEvent = async () => {
    const [row] = await t.sql<
      { seq: string; action: string; actor_username: string; summary: string }[]
    >`SELECT seq::text, action, actor_username, summary FROM audit_log ORDER BY seq DESC LIMIT 1`;
    return row!;
  };

  it('lets the only admin back in with just their password', async () => {
    await enrolled();
    expect((await signIn()).me.statusCode).toBe(401);
    expect(await recoverTwoFactor(t.db, 'ALEX')).toBe('reset');
    expect((await signIn()).me.statusCode).toBe(200);
  });

  it('is recorded as done from the server, not by a person', async () => {
    await enrolled();
    await recoverTwoFactor(t.db, 'alex');
    expect(await lastEvent()).toMatchObject({
      action: 'user.totp_reset',
      actor_username: 'system',
      summary: expect.stringContaining('command line'),
    });
  });

  it('ends open sessions, spends the recovery codes and lifts a lock', async () => {
    const b = await enrolled();
    await t.sql`UPDATE users SET failed_logins = 9, locked_until = now() + interval '1 hour'
                 WHERE username = 'alex'`;
    await recoverTwoFactor(t.db, 'alex');
    expect((await b.get('/api/v1/auth/me')).statusCode).toBe(401);
    const [codes] = await t.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM totp_recovery_codes WHERE used_at IS NULL`;
    expect(codes!.n).toBe(0);
    expect((await signIn()).me.statusCode).toBe(200);
  });

  it('still makes them set it up again when the household requires it', async () => {
    await enrolled();
    await t.sql`UPDATE household SET require_totp = true`;
    await recoverTwoFactor(t.db, 'alex');
    expect((await signIn()).me.json()).toMatchObject({ totpEnrolmentRequired: true });
  });

  it.each([
    ['nobody', 'no_such_person'],
    ['sam', 'not_enabled'],
  ])('changes and records nothing for %s', async (username, outcome) => {
    const before = await lastEvent();
    expect(await recoverTwoFactor(t.db, username)).toBe(outcome);
    expect(await lastEvent()).toEqual(before);
  });

  describe('the command', () => {
    const run = async (args: string[]) => {
      const lines: string[] = [];
      const code = await runResetCli(args, {
        out: (line) => lines.push(line),
        recover: (username) => recoverTwoFactor(t.db, username),
      });
      return { code, text: lines.join('\n') };
    };

    it('turns two-factor off and says what to do next', async () => {
      await enrolled();
      const result = await run(['alex']);
      expect(result.code).toBe(0);
      expect(result.text).toMatch(/off for alex.*password/is);
    });

    it.each([
      [[], 2, /usage/i],
      [['a', 'b'], 2, /usage/i],
      [['nobody'], 1, /no one called nobody/i],
      [['sam'], 1, /not on/i],
    ])('says what is wrong given %j', async (args, code, text) => {
      const result = await run(args);
      expect(result.code).toBe(code);
      expect(result.text).toMatch(text);
    });
  });
});
