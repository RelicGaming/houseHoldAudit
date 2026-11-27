import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browser, startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

const everyday = {
  name: 'Joint everyday',
  type: 'transaction',
  openingBalanceCents: 125_000,
  openingDate: '2026-11-01',
};

describe.skipIf(!hasTestDb)('accounts and categories', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });

  const signedIn = async (username: 'alex' | 'sam') => {
    const b = browser(t.app);
    expect((await b.login(username, t.passwords[username])).statusCode).toBe(200);
    return b;
  };
  const idOf = async (username: string) => {
    const [row] = await t.sql<{ id: string }[]>`SELECT id FROM users WHERE username = ${username}`;
    return row!.id;
  };
  const lastEvent = async () => {
    const [row] = await t.sql<{ action: string; actor_username: string; canonical: string }[]>`
      SELECT action, actor_username, canonical FROM audit_log ORDER BY seq DESC LIMIT 1`;
    return { ...row!, diff: JSON.parse(row!.canonical).diff };
  };
  const eventCount = async () => {
    const [row] = await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log`;
    return row!.n;
  };
  const add = async (body: object) => {
    const res = await (await signedIn('alex')).post('/api/v1/accounts', body);
    expect(`${res.statusCode} ${res.statusCode === 201 ? '' : res.body}`).toBe('201 ');
    return res.json().account;
  };

  describe('accounts', () => {
    it('lets an admin add one and records it', async () => {
      const account = await add(everyday);
      expect(account).toEqual({
        id: expect.any(String),
        ...everyday,
        ownerUserId: null,
        institution: null,
        last4: null,
        linkedLoanId: null,
        tracksBalance: true,
        archived: false,
      });
      const event = await lastEvent();
      expect(event).toMatchObject({ action: 'account.created', actor_username: 'alex' });
      expect(event.diff.after).toMatchObject({
        name: 'Joint everyday',
        type: 'transaction',
        opening_balance_cents: 125_000,
        opening_date: '2026-11-01',
      });
    });

    it('shows them to every member', async () => {
      await add({ ...everyday, name: 'Listed account' });
      const res = await (await signedIn('sam')).get('/api/v1/accounts');
      expect(res.statusCode).toBe(200);
      expect(res.json().accounts.map((a: { name: string }) => a.name)).toContain('Listed account');
    });

    it.each([
      ['POST', '/api/v1/accounts'],
      ['PATCH', '/api/v1/accounts/0199a000-0000-7000-8000-000000000000'],
      ['POST', '/api/v1/categories'],
      ['PATCH', '/api/v1/categories/0199a000-0000-7000-8000-000000000000'],
    ] as const)('keeps %s %s for admins', async (method, url) => {
      const res = await (await signedIn('sam')).send(method, url, {});
      expect(res.statusCode).toBe(403);
    });

    it('does not track a balance for someone’s outside account', async () => {
      const account = await add({
        name: 'Sam’s own card',
        type: 'personal_external',
        ownerUserId: await idOf('sam'),
        openingDate: '2026-11-01',
      });
      expect(account).toMatchObject({ tracksBalance: false, openingBalanceCents: 0 });
    });

    it.each([
      ['an unknown type', { type: 'piggy_bank' }],
      ['a full account number', { last4: '123456789' }],
      ['a part of a cent', { openingBalanceCents: 10.5 }],
      ['a date that does not exist', { openingDate: '2026-02-30' }],
      ['an owner who is nobody', { ownerUserId: '0199a000-0000-7000-8000-000000000000' }],
      ['a blank name', { name: '   ' }],
    ])('refuses %s', async (_label, wrong) => {
      const res = await (
        await signedIn('alex')
      ).post('/api/v1/accounts', { ...everyday, ...wrong });
      expect(res.statusCode).toBe(400);
    });

    it('records only what an edit changed', async () => {
      const account = await add({ ...everyday, name: 'Before' });
      const admin = await signedIn('alex');
      const res = await admin.patch(`/api/v1/accounts/${account.id}`, {
        name: 'After',
        openingBalanceCents: everyday.openingBalanceCents,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().account.name).toBe('After');
      const event = await lastEvent();
      expect(event.action).toBe('account.updated');
      expect(event.diff).toEqual({ before: { name: 'Before' }, after: { name: 'After' } });
    });

    it('records nothing when nothing changes', async () => {
      const account = await add({ ...everyday, name: 'Unchanged' });
      const admin = await signedIn('alex');
      const before = await eventCount();
      await admin.patch(`/api/v1/accounts/${account.id}`, { name: 'Unchanged' });
      expect(await eventCount()).toBe(before + 0);
    });

    it('does not let the type be changed afterwards', async () => {
      const account = await add({ ...everyday, name: 'Fixed type' });
      const res = await (
        await signedIn('alex')
      ).patch(`/api/v1/accounts/${account.id}`, { type: 'loan' });
      expect(res.statusCode).toBe(400);
    });

    it('archives and restores one, recording each', async () => {
      const account = await add({ ...everyday, name: 'Old account' });
      const admin = await signedIn('alex');
      const archived = await admin.patch(`/api/v1/accounts/${account.id}`, { archived: true });
      expect(archived.json().account.archived).toBe(true);
      expect((await lastEvent()).action).toBe('account.archived');
      const restored = await admin.patch(`/api/v1/accounts/${account.id}`, { archived: false });
      expect(restored.json().account.archived).toBe(false);
      expect((await lastEvent()).action).toBe('account.updated');
    });

    it('answers 404 for an account that is not there', async () => {
      const res = await (
        await signedIn('alex')
      ).patch('/api/v1/accounts/0199a000-0000-7000-8000-000000000000', { name: 'x' });
      expect(res.statusCode).toBe(404);
    });

    it('cannot be deleted by the app', async () => {
      await add({ ...everyday, name: 'Kept' });
      await expect(t.sql`DELETE FROM accounts`).rejects.toThrow(/permission denied/);
    });
  });

  describe('categories', () => {
    const list = async () =>
      (await (await signedIn('sam')).get('/api/v1/categories')).json().categories as {
        id: string;
        name: string;
        appliesTo: string;
        archived: boolean;
      }[];

    it('starts with the household’s usual ones', async () => {
      const names = (kind: string, all: Awaited<ReturnType<typeof list>>) =>
        all.filter((c) => c.appliesTo === kind).map((c) => c.name);
      const all = await list();
      expect(names('money', all)).toEqual(
        expect.arrayContaining([
          'Council rates',
          'Insurance',
          'Electricity',
          'Water',
          'Internet',
          'Repairs',
          'Garden',
          'Upgrades',
          'Furniture & appliances',
          'Mortgage',
        ]),
      );
      expect(names('project', all)).toEqual(
        expect.arrayContaining(['Upgrade', 'Repair', 'Maintenance', 'Bill/Finance']),
      );
    });

    it('lets an admin add, rename and archive one, recording each', async () => {
      const admin = await signedIn('alex');
      const created = await admin.post('/api/v1/categories', { name: 'Pets', appliesTo: 'money' });
      expect(created.statusCode).toBe(201);
      const { id } = created.json().category;
      expect((await lastEvent()).action).toBe('category.created');

      await admin.patch(`/api/v1/categories/${id}`, { name: 'Animals' });
      expect(await lastEvent()).toMatchObject({
        action: 'category.updated',
        diff: { before: { name: 'Pets' }, after: { name: 'Animals' } },
      });

      await admin.patch(`/api/v1/categories/${id}`, { archived: true });
      expect((await lastEvent()).action).toBe('category.archived');
      expect((await list()).find((c) => c.id === id)?.archived).toBe(true);
    });

    it('refuses a name already used for the same purpose, whatever its case', async () => {
      const admin = await signedIn('alex');
      const res = await admin.post('/api/v1/categories', { name: 'WATER', appliesTo: 'money' });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'name_taken' });
      const [water] = (await list()).filter((c) => c.name === 'Internet');
      const renamed = await admin.patch(`/api/v1/categories/${water!.id}`, { name: 'water' });
      expect(renamed.statusCode).toBe(409);
    });
  });
});
