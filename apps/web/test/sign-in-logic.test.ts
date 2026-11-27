import { describe, expect, it } from 'vitest';
import { ApiError, createApi } from '../src/api.js';
import { describeDevice } from '../src/devices.js';
import { newPasswordProblem, setupTokenFromHash } from '../src/forms.js';
import { screenFor } from '../src/screens.js';

const alex = {
  id: '1',
  username: 'alex',
  displayName: 'Alex',
  role: 'admin' as const,
  totpEnabled: false,
};

describe('which screen to show', () => {
  const at = (path: string, extra: object = {}) =>
    screenFor({ path, setupRequired: false, user: alex, ...extra });

  it('waits until setup status and the session are known', () => {
    expect(at('/', { setupRequired: null })).toBe('loading');
    expect(at('/', { user: undefined })).toBe('loading');
  });

  it('shows setup, whatever the address, while there is no admin', () => {
    expect(at('/audit', { setupRequired: true, user: undefined })).toBe('setup');
  });

  it('asks a visitor to sign in', () => {
    expect(at('/settings', { user: null })).toBe('sign-in');
  });

  it.each([
    ['/', 'home'],
    ['/settings', 'settings'],
    ['/setup', 'home'],
    ['/nowhere', 'home'],
    ['/audit', 'audit'],
  ])('takes a signed-in person at %s to %s', (path, screen) => {
    expect(at(path)).toBe(screen);
  });
});

describe('the setup link', () => {
  it('reads the token from the part after #', () => {
    expect(setupTokenFromHash('#token=abc_DEF-123')).toBe('abc_DEF-123');
  });

  it.each(['', '#', '#token=', '#other=1'])('finds none in "%s"', (hash) => {
    expect(setupTokenFromHash(hash)).toBeNull();
  });
});

describe('choosing a password', () => {
  it('asks for both entries to match', () => {
    expect(newPasswordProblem('a long passphrase', 'a long passphrasf')).toMatch(/match/);
  });

  it('asks for at least 12 characters', () => {
    expect(newPasswordProblem('short', 'short')).toMatch(/12/);
  });

  it('accepts a long matching pair', () => {
    expect(newPasswordProblem('a long passphrase', 'a long passphrase')).toBeNull();
  });
});

describe('talking to the server', () => {
  it('says plainly when the server cannot be reached', async () => {
    const offline = createApi(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(offline('GET', '/api/v1/x')).rejects.toMatchObject({
      code: 'unreachable',
      message: 'Can’t reach the server. Check your connection and try again.',
    });
  });

  const respond = (status: number, body?: object) => {
    const calls: [string, RequestInit][] = [];
    const api = createApi(async (url, init) => {
      calls.push([String(url), init!]);
      return new Response(body ? JSON.stringify(body) : null, { status });
    });
    return { api, calls };
  };

  it('sends a JSON body only when there is one', async () => {
    const { api, calls } = respond(200, { ok: true });
    await api('POST', '/api/v1/x', { a: 1 });
    await api('DELETE', '/api/v1/x');
    expect(calls[0]![1].body).toBe('{"a":1}');
    expect(new Headers(calls[0]![1].headers).get('content-type')).toBe('application/json');
    expect(calls[1]![1].body).toBeUndefined();
    expect(new Headers(calls[1]![1].headers).get('content-type')).toBeNull();
  });

  it('returns null for an empty reply', async () => {
    expect(await respond(204).api('POST', '/api/v1/x')).toBeNull();
  });

  it('turns an error reply into an error with its code and message', async () => {
    const { api } = respond(401, { error: 'not_signed_in', message: 'Sign in to continue.' });
    const error = await api('GET', '/api/v1/x').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 401,
      code: 'not_signed_in',
      message: 'Sign in to continue.',
    });
  });

  it('still explains a reply that is not JSON', async () => {
    const api = createApi(async () => new Response('<h1>Bad gateway</h1>', { status: 502 }));
    await expect(api('GET', '/api/v1/x')).rejects.toThrow('HTTP 502');
  });
});

describe('naming a device', () => {
  it.each([
    ['Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0', 'Firefox on Linux'],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1',
      'Safari on iPhone',
    ],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0',
      'Edge on Windows',
    ],
    [
      'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36',
      'Chrome on Android',
    ],
    ['curl/8.0', 'curl/8.0'],
    ['', 'Unknown device'],
  ])('calls %s "%s"', (agent, name) => {
    expect(describeDevice(agent)).toBe(name);
  });
});
