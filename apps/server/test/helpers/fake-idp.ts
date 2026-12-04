/**
 * A small pretend OpenID Connect provider (what Authentik, Authelia or Google would be), on a
 * local port: discovery, signing keys, and a token endpoint that checks the code, the client
 * and PKCE as a real one does. "Signing in" is done by the test, with `approve`.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

export interface Person {
  sub: string;
  email?: string;
  name?: string;
  preferred_username?: string;
}

export interface Mischief {
  /** Put this nonce in the ID token instead of the one asked for. */
  nonce?: string;
  /** Issue the token to another client. */
  audience?: string;
  /** Sign with a key the provider does not publish. */
  unknownKey?: boolean;
}

interface Pending {
  challenge: string;
  nonce: string;
  redirectUri: string;
  person: Person;
  mischief: Mischief;
}

export const CLIENT_ID = 'rooftree-test';
export const CLIENT_SECRET = 'test-client-secret';

export async function startFakeIdp() {
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const stranger = await generateKeyPair('ES256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };
  const pending = new Map<string, Pending>();
  let issuer = '';

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url!, issuer);
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['ES256'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
      });
    }
    if (url.pathname === '/jwks') return json(200, { keys: [jwk] });
    if (url.pathname !== '/token' || req.method !== 'POST') return json(404, {});

    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      void (async () => {
        const form = new URLSearchParams(raw);
        const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? '')?.[1];
        const [basicId, basicSecret] = basic
          ? Buffer.from(basic, 'base64').toString().split(':')
          : [];
        const clientId = form.get('client_id') ?? basicId;
        const secret = form.get('client_secret') ?? basicSecret;
        if (clientId !== CLIENT_ID || secret !== CLIENT_SECRET) {
          return json(401, { error: 'invalid_client' });
        }
        const grant = pending.get(form.get('code') ?? '');
        pending.delete(form.get('code') ?? ''); // a code works once
        const verifier = form.get('code_verifier') ?? '';
        const proof = createHash('sha256').update(verifier).digest('base64url');
        if (!grant || form.get('redirect_uri') !== grant.redirectUri || proof !== grant.challenge) {
          return json(400, { error: 'invalid_grant' });
        }
        const idToken = await new SignJWT({
          ...grant.person,
          nonce: grant.mischief.nonce ?? grant.nonce,
        })
          .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
          .setIssuer(issuer)
          .setAudience(grant.mischief.audience ?? CLIENT_ID)
          .setSubject(grant.person.sub)
          .setIssuedAt()
          .setExpirationTime('5m')
          .sign(grant.mischief.unknownKey ? stranger.privateKey : privateKey);
        return json(200, {
          access_token: randomUUID(),
          token_type: 'Bearer',
          expires_in: 300,
          id_token: idToken,
        });
      })();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    issuer,
    /**
     * What the person's browser does at the provider: takes the address the app sent them to,
     * signs them in as `person`, and returns the address the provider sends them back to.
     */
    approve(authorizationUrl: string, person: Person, mischief: Mischief = {}): string {
      const asked = new URL(authorizationUrl).searchParams;
      const code = randomUUID();
      pending.set(code, {
        challenge: asked.get('code_challenge') ?? '',
        nonce: asked.get('nonce') ?? '',
        redirectUri: asked.get('redirect_uri') ?? '',
        person,
        mischief,
      });
      const back = new URL(asked.get('redirect_uri')!);
      back.searchParams.set('code', code);
      back.searchParams.set('state', asked.get('state') ?? '');
      back.searchParams.set('iss', issuer);
      return back.toString();
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export type FakeIdp = Awaited<ReturnType<typeof startFakeIdp>>;
