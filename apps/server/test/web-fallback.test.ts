import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { Db } from '../src/db/client.js';

// These routes never touch the database, so no Postgres is needed.
const noDb = {} as Db;

describe('serving the web app', () => {
  let dir: string;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'hha-web-'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>shell</title>');
    writeFileSync(join(dir, 'app.js'), 'console.log(1)');
    app = await buildApp({
      config: loadConfig({ NODE_ENV: 'test', DB_PASSWORD: 'unused', WEB_DIST_DIR: dir }),
      db: noDb,
    });
  });

  afterAll(async () => {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('serves built files as they are', async () => {
    const res = await app.inject({ method: 'GET', url: '/app.js' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('console.log(1)');
  });

  it('answers app routes with the shell, which browsers must not cache', async () => {
    const res = await app.inject({ method: 'GET', url: '/projects/123?tab=votes' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.body).toContain('<title>shell</title>');
    expect(res.headers['cache-control']).toBe('no-cache');
  });

  it('keeps unknown API paths as JSON 404s', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: 'not_found' });
  });

  it('does not answer non-GET requests with the shell', async () => {
    const res = await app.inject({ method: 'POST', url: '/projects' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: 'not_found' });
  });

  it('sends the security headers', async () => {
    const res = await app.inject({ method: 'GET', url: '/' });
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('lets listing photos load from their sites, and nothing else from elsewhere', async () => {
    const res = await app.inject({ method: 'GET', url: '/' });
    const policy = res.headers['content-security-policy'] as string;
    expect(policy).toContain("img-src 'self' data: blob: https:;");
    expect(policy).toContain("default-src 'self';");
    expect(policy).toContain("script-src 'self';");
  });

  it('looks only in WEB_DIST_DIR when it is set', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'hha-web-empty-'));
    const unbuilt = await buildApp({
      config: loadConfig({ NODE_ENV: 'test', DB_PASSWORD: 'unused', WEB_DIST_DIR: empty }),
      db: noDb,
    });
    const res = await unbuilt.inject({ method: 'GET', url: '/' });
    expect(res.statusCode).toBe(404);
    await unbuilt.close();
    rmSync(empty, { recursive: true, force: true });
  });
});
