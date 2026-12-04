/**
 * Sign-in with any OpenID Connect provider: the authorization code flow with PKCE, a state and
 * a nonce, using the provider's discovery document. What a sign-in has to remember between
 * leaving for the provider and coming back is sealed in a short-lived cookie (the key is
 * APP_ENCRYPTION_KEY), so nothing is kept on the server and a copy of it is no use to anyone.
 */
import { createRemoteJWKSet, jwtVerify } from 'jose';
import * as client from 'openid-client';
import type { AppConfig } from '../config.js';
import { createSecretBox } from '../crypto/secret-box.js';

/** How long someone has at the provider to sign in. */
const PENDING_MS = 10 * 60_000;

export type Purpose = 'login' | 'link';

interface Pending {
  s: string; // state
  n: string; // nonce
  v: string; // PKCE verifier
  p: Purpose;
  u: string | null; // the signed-in person who is linking
  e: number; // expires
}

export type Finished =
  | { ok: true; purpose: Purpose; userId: string | null; subject: string; email: string }
  | { ok: false; reason: 'expired' | 'failed'; purpose: Purpose | null };

export interface Oidc {
  name: string;
  issuer: string;
  begin(purpose: Purpose, userId: string | null): Promise<{ url: string; sealed: string }>;
  /** `sealed` is what `begin` returned; `search` is the query the provider sent back. */
  finish(sealed: string | null, search: string): Promise<Finished>;
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** Null when no provider is set up. */
export function createOidc(config: AppConfig): Oidc | null {
  const issuer = config.OIDC_ISSUER_URL;
  const clientId = config.OIDC_CLIENT_ID;
  const secret = config.OIDC_CLIENT_SECRET;
  if (!issuer || !clientId || !secret || !config.APP_ENCRYPTION_KEY) return null;
  const box = createSecretBox(config.APP_ENCRYPTION_KEY);
  const redirectUri = new URL('/api/v1/auth/sso/callback', config.APP_BASE_URL);

  // Found when first needed, so a provider that is still starting up does not stop the app.
  let found: Promise<client.Configuration> | null = null;
  const provider = () =>
    (found ??= client
      .discovery(
        new URL(issuer),
        clientId,
        secret,
        undefined,
        // A provider on the home network may well be plain http; the household chose it.
        issuer.startsWith('http:') ? { execute: [client.allowInsecureRequests] } : undefined,
      )
      .catch((err: unknown) => {
        found = null;
        throw err;
      }));

  return {
    name: config.OIDC_NAME,
    issuer,

    async begin(purpose, userId) {
      const verifier = client.randomPKCECodeVerifier();
      const pending: Pending = {
        s: client.randomState(),
        n: client.randomNonce(),
        v: verifier,
        p: purpose,
        u: userId,
        e: Date.now() + PENDING_MS,
      };
      const url = client.buildAuthorizationUrl(await provider(), {
        redirect_uri: redirectUri.href,
        scope: config.OIDC_SCOPES,
        code_challenge: await client.calculatePKCECodeChallenge(verifier),
        code_challenge_method: 'S256',
        state: pending.s,
        nonce: pending.n,
      });
      const sealed = box.seal(Buffer.from(JSON.stringify(pending))).toString('base64url');
      return { url: url.href, sealed };
    },

    async finish(sealed, search) {
      let pending: Pending;
      try {
        pending = JSON.parse(box.open(Buffer.from(sealed ?? '', 'base64url')).toString());
      } catch {
        // No cookie, or one that is not ours.
        return { ok: false, reason: 'expired', purpose: null };
      }
      if (pending.e < Date.now()) return { ok: false, reason: 'expired', purpose: pending.p };
      try {
        const back = new URL(redirectUri.href);
        back.search = search;
        const tokens = await client.authorizationCodeGrant(await provider(), back, {
          pkceCodeVerifier: pending.v,
          expectedState: pending.s,
          expectedNonce: pending.n,
          idTokenExpected: true,
        });
        // Over plain http (a provider on the home network) nothing else vouches for who
        // sent the token, so its signature is checked against the provider's published keys.
        const metadata = (await provider()).serverMetadata();
        if (!metadata.jwks_uri || !tokens.id_token) throw new Error('nothing to verify');
        const algorithms = (metadata.id_token_signing_alg_values_supported ?? ['RS256']).filter(
          (alg) => alg !== 'none' && !alg.startsWith('HS'),
        );
        const { payload: claims } = await jwtVerify(
          tokens.id_token,
          createRemoteJWKSet(new URL(metadata.jwks_uri)),
          { issuer: metadata.issuer, audience: clientId, algorithms },
        );
        if (!claims.sub) throw new Error('no subject');
        return {
          ok: true,
          purpose: pending.p,
          userId: pending.u,
          subject: claims.sub,
          email: text(claims.email),
        };
      } catch (err) {
        // The browser only sees "failed"; the household's admin needs the real reason.
        console.error('sso finish failed', err);
        return { ok: false, reason: 'failed', purpose: pending.p };
      }
    },
  };
}
