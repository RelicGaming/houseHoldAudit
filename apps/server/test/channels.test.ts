import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createSecretBox } from '../src/crypto/secret-box.js';
import { notify, type Notice } from '../src/notifications/notify.js';
import { sendPending } from '../src/notifications/send.js';
import { moneyHelpers, type Name } from './helpers/money.js';
import { startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

interface Received {
  url: string;
  authorization: string | undefined;
  body: Record<string, unknown>;
}

const KEY = Buffer.alloc(32, 7).toString('base64');
const BASE = 'http://localhost:8080';

describe.skipIf(!hasTestDb)('pushing notifications', () => {
  let t: TestApp;
  const h = moneyHelpers(() => t);
  let people: Record<Name, string>;
  let server: Server;
  let url: string;
  let received: Received[];
  /** What the pretend ntfy / Home Assistant answers. */
  let answer: number;

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        received.push({
          url: req.url!,
          authorization: req.headers.authorization,
          body: JSON.parse(body),
        });
        res.statusCode = answer;
        if (answer === 302) res.setHeader('location', '/elsewhere');
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    t = await startTestApp({ APP_ENCRYPTION_KEY: KEY });
    people = await h.ids();
  });
  afterAll(async () => {
    await t?.close();
    server?.close();
  });
  beforeEach(async () => {
    received = [];
    answer = 200;
    await t.superuser`DELETE FROM notification_deliveries`;
    await t.superuser`DELETE FROM notification_channels`;
    await t.superuser`DELETE FROM notification_prefs`;
    await t.superuser`DELETE FROM notifications`;
  });

  const admin = () => h.signedIn('alex');
  const ntfy = (extra: object = {}) => ({
    type: 'ntfy',
    name: 'Household ntfy',
    userId: null,
    serverUrl: url,
    topic: 'house-secret-topic',
    token: 'tk_do_not_show',
    ...extra,
  });
  const homeAssistant = (extra: object = {}) => ({
    type: 'home_assistant',
    name: 'Home Assistant',
    userId: null,
    serverUrl: url,
    webhookId: 'hook-do-not-show',
    ...extra,
  });
  const add = async (body: object): Promise<string> => {
    const res = await (await admin()).post('/api/v1/notification-channels', body);
    expect(`${res.statusCode} ${res.statusCode === 201 ? '' : res.body}`).toBe('201 ');
    return res.json().channel.id;
  };
  let sequence = 0;
  const tell = (event: Notice['event'] = 'vote_needed') =>
    notify(t.db, {
      event,
      title: 'Your vote is needed: Deck',
      body: 'Estimate $900.00',
      link: '/projects/1',
      key: `test:${++sequence}`,
    });
  const send = (now = new Date()) => sendPending(t.db, createSecretBox(KEY), BASE, now);
  const deliveries = () =>
    t.sql<{ status: string; attempts: number; last_error: string | null }[]>`
      SELECT status, attempts, last_error FROM notification_deliveries ORDER BY id`;
  const lastEvent = async () => {
    const [row] = await t.sql<{ action: string; canonical: string }[]>`
      SELECT action, canonical FROM audit_log ORDER BY seq DESC LIMIT 1`;
    return row!;
  };

  describe('setting up channels', () => {
    it('is for admins', async () => {
      const sam = await h.signedIn('sam');
      expect((await sam.get('/api/v1/notification-channels')).statusCode).toBe(403);
      expect((await sam.post('/api/v1/notification-channels', ntfy())).statusCode).toBe(403);
    });

    it('never gives a topic, token or webhook back, nor records one', async () => {
      await add(ntfy());
      await add(homeAssistant());
      const list = await (await admin()).get('/api/v1/notification-channels');
      expect(list.json().channels).toEqual([
        expect.objectContaining({ type: 'ntfy', target: url, enabled: true }),
        expect.objectContaining({ type: 'home_assistant', target: url, enabled: true }),
      ]);
      const secrets = /house-secret-topic|tk_do_not_show|hook-do-not-show/;
      expect(list.body).not.toMatch(secrets);
      const logged = await t.sql<{ canonical: string }[]>`SELECT canonical FROM audit_log`;
      expect(logged.map((r) => r.canonical).join()).not.toMatch(secrets);
      const stored = await t.sql<{ config_enc: Buffer }[]>`
        SELECT config_enc FROM notification_channels`;
      expect(stored.map((r) => r.config_enc.toString('latin1')).join()).not.toMatch(secrets);
    });

    it.each([
      ['another kind of address', { serverUrl: 'file:///etc/passwd' }],
      ['no topic', { topic: '' }],
      ['a topic with a slash', { topic: 'a/b' }],
    ])('refuses %s', async (_label, wrong) => {
      const res = await (await admin()).post('/api/v1/notification-channels', ntfy(wrong));
      expect(res.statusCode).toBe(400);
    });

    it('records changes and removal', async () => {
      const id = await add(ntfy());
      const a = await admin();
      const res = await a.patch(`/api/v1/notification-channels/${id}`, { enabled: false });
      expect(res.json().channel.enabled).toBe(false);
      expect((await lastEvent()).action).toBe('notification.channel_updated');
      expect((await a.del(`/api/v1/notification-channels/${id}`)).statusCode).toBe(204);
      expect((await lastEvent()).action).toBe('notification.channel_removed');
      expect((await a.get('/api/v1/notification-channels')).json().channels).toEqual([]);
    });
  });

  describe('sending', () => {
    it('publishes to ntfy once for the whole household, with a link back', async () => {
      await add(ntfy());
      await tell();
      expect(await send()).toEqual({ sent: 1, failed: 0 });
      expect(received).toEqual([
        {
          url: '/',
          authorization: 'Bearer tk_do_not_show',
          body: {
            topic: 'house-secret-topic',
            title: 'Your vote is needed: Deck',
            message: 'Estimate $900.00',
            click: `${BASE}/projects/1`,
          },
        },
      ]);
      expect(await send()).toEqual({ sent: 0, failed: 0 });
    });

    it('calls the Home Assistant webhook', async () => {
      await add(homeAssistant());
      await tell();
      await send();
      expect(received).toEqual([
        {
          url: '/api/webhook/hook-do-not-show',
          authorization: undefined,
          body: {
            event: 'vote_needed',
            title: 'Your vote is needed: Deck',
            message: 'Estimate $900.00',
            url: `${BASE}/projects/1`,
          },
        },
      ]);
    });

    it('sends a person’s own channel only what is theirs', async () => {
      await add(ntfy({ userId: people.jordan, topic: 'jordans' }));
      await notify(
        t.db,
        { event: 'vote_needed', title: 'x', link: '/', key: 'not-jordan' },
        { only: [people.sam] },
      );
      await tell();
      await send();
      expect(received.map((r) => r.body.title)).toEqual(['Your vote is needed: Deck']);
    });

    it('tries again later when the other end refuses, and gives up in the end', async () => {
      await add(ntfy());
      await tell();
      answer = 403;
      const start = new Date();
      expect(await send(start)).toEqual({ sent: 0, failed: 1 });
      expect(await deliveries()).toEqual([
        { status: 'pending', attempts: 1, last_error: 'HTTP 403' },
      ]);
      // Not straight away.
      expect(await send(start)).toEqual({ sent: 0, failed: 0 });

      const later = (hours: number) => new Date(start.getTime() + hours * 3_600_000);
      for (const hours of [1, 2, 4, 12]) await send(later(hours));
      expect(await deliveries()).toEqual([
        { status: 'failed', attempts: 5, last_error: 'HTTP 403' },
      ]);
      expect(await send(later(48))).toEqual({ sent: 0, failed: 0 });
    });

    it('does not follow a redirect with the token', async () => {
      await add(ntfy());
      await tell();
      answer = 302;
      expect(await send()).toEqual({ sent: 0, failed: 1 });
      expect(received).toHaveLength(1);
    });

    it('queues nothing for a channel that is switched off', async () => {
      const id = await add(ntfy());
      await (await admin()).patch(`/api/v1/notification-channels/${id}`, { enabled: false });
      await tell();
      expect(await deliveries()).toEqual([]);
    });

    it('sends a test straight away and says how it went', async () => {
      const id = await add(ntfy());
      const a = await admin();
      const ok = await a.post(`/api/v1/notification-channels/${id}/test`);
      expect(ok.json()).toEqual({ ok: true, error: null });
      expect(received[0]!.body.title).toBe('Test from House Hold Audit');
      answer = 500;
      const bad = await a.post(`/api/v1/notification-channels/${id}/test`);
      expect(bad.json()).toEqual({ ok: false, error: 'HTTP 500' });
    });
  });

  describe('preferences', () => {
    const prefs = async (who: Name) =>
      (await (await h.signedIn(who)).get('/api/v1/notifications/prefs')).json().prefs as {
        event: string;
        inApp: boolean;
        ntfy: boolean;
        homeAssistant: boolean;
      }[];
    const set = async (who: Name, event: string, change: object) => {
      const all = await prefs(who);
      const next = all.map((p) => (p.event === event ? { ...p, ...change } : p));
      const res = await (
        await h.signedIn(who)
      ).send('PUT', '/api/v1/notifications/prefs', {
        prefs: next,
      });
      expect(`${res.statusCode} ${res.statusCode === 200 ? '' : res.body}`).toBe('200 ');
    };

    it('starts with everything in the app, and votes, bills and the chain pushed too', async () => {
      const mine = await prefs('sam');
      expect(mine.every((p) => p.inApp)).toBe(true);
      expect(mine.filter((p) => p.ntfy).map((p) => p.event)).toEqual([
        'vote_needed',
        'vote_decided',
        'bill_due',
        'bill_overdue',
        'chain_verify_failed',
      ]);
    });

    it('pushes only what the person wants pushed, and records the change', async () => {
      await add(ntfy({ userId: people.sam }));
      await set('sam', 'vote_needed', { ntfy: false });
      expect((await lastEvent()).action).toBe('notification.prefs_changed');
      await tell('vote_needed');
      await tell('note_question');
      expect(await deliveries()).toEqual([]);
      await set('sam', 'note_question', { ntfy: true });
      await tell('note_question');
      expect(await deliveries()).toHaveLength(1);
    });

    it('can keep something out of the inbox', async () => {
      await set('sam', 'vote_needed', { inApp: false });
      await tell('vote_needed');
      const inbox = async (who: Name) =>
        (await (await h.signedIn(who)).get('/api/v1/notifications')).json();
      expect(await inbox('sam')).toMatchObject({ unread: 0, notifications: [] });
      expect((await inbox('alex')).unread).toBe(1);
    });
  });
});
