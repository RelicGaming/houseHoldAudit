import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const KEY = Buffer.alloc(32, 1).toString('base64');
const base = { DB_PASSWORD: 'x', APP_ENCRYPTION_KEY: KEY };
const provider = {
  OIDC_ISSUER_URL: 'https://auth.example/application/o/rooftree/',
  OIDC_CLIENT_ID: 'rooftree',
  OIDC_CLIENT_SECRET: 'secret',
};

describe('the single sign-on settings', () => {
  it('are off unless set', () => {
    expect(loadConfig(base).OIDC_ISSUER_URL).toBeUndefined();
  });

  it('take any provider’s address, client and secret, with a name and scopes of their own', () => {
    expect(loadConfig({ ...base, ...provider })).toMatchObject({
      OIDC_ISSUER_URL: provider.OIDC_ISSUER_URL,
      OIDC_NAME: 'Single sign-on',
      OIDC_SCOPES: 'openid email profile',
    });
    expect(
      loadConfig({ ...base, ...provider, OIDC_NAME: 'Authentik', OIDC_SCOPES: 'openid email' }),
    ).toMatchObject({ OIDC_NAME: 'Authentik', OIDC_SCOPES: 'openid email' });
  });

  it('must all be given, or none', () => {
    expect(() => loadConfig({ ...base, OIDC_ISSUER_URL: provider.OIDC_ISSUER_URL })).toThrow(
      'OIDC_CLIENT_ID',
    );
    expect(() => loadConfig({ ...base, OIDC_CLIENT_ID: 'x', OIDC_CLIENT_SECRET: 'y' })).toThrow(
      'OIDC_ISSUER_URL',
    );
  });

  it('need the encryption key, which seals what a sign-in remembers', () => {
    expect(() => loadConfig({ DB_PASSWORD: 'x', ...provider })).toThrow('APP_ENCRYPTION_KEY');
  });

  it('need an issuer that is a web address', () => {
    expect(() => loadConfig({ ...base, ...provider, OIDC_ISSUER_URL: 'not a url' })).toThrow();
  });
});
