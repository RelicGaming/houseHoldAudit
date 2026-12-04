import { describe, expect, it } from 'vitest';
import { ssoNotice, SSO_LINK_PATH, SSO_START_PATH } from '../src/sso-logic.js';

describe('what the sign-in page says when someone comes back from the provider', () => {
  it.each([
    ['not_linked', 'Authentik'],
    ['disabled', 'Authentik'],
    ['expired', 'Authentik'],
    ['failed', 'Authentik'],
    ['already_linked', 'Authentik'],
    ['unreachable', 'Authentik'],
    ['busy', 'Authentik'],
  ])('explains "%s", naming the provider', (code, name) => {
    const notice = ssoNotice(`?sso_error=${code}`, name);
    expect(notice.error).toContain(name);
    expect(notice.error!.length).toBeGreaterThan(30);
  });

  it('tells someone with no linked account what to do', () => {
    expect(ssoNotice('?sso_error=not_linked', 'Authentik').error).toMatch(
      /sign in with your password.*Settings/i,
    );
  });

  it('says nothing for a code it does not know, rather than repeating it', () => {
    expect(ssoNotice('?sso_error=<script>', 'Authentik')).toEqual({ error: null, linked: false });
  });

  it('knows when an account has just been linked', () => {
    expect(ssoNotice('?sso=linked', 'Authentik')).toEqual({ error: null, linked: true });
  });

  it('says nothing otherwise', () => {
    expect(ssoNotice('', 'Authentik')).toEqual({ error: null, linked: false });
  });

  it('sends people to the routes the server answers', () => {
    expect(SSO_START_PATH).toBe('/api/v1/auth/sso/start');
    expect(SSO_LINK_PATH).toBe('/api/v1/auth/sso/link');
  });
});
