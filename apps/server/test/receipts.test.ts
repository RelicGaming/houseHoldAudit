import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moneyHelpers } from './helpers/money.js';
import { browser, startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

const pdf = (text: string) => Buffer.from(`%PDF-1.7\n${text}\n%%EOF\n`);
const sha = (content: Buffer) => createHash('sha256').update(content).digest('hex');

interface Receipt {
  id: string;
  linkId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
}

describe.skipIf(!hasTestDb)('receipts', () => {
  let t: TestApp;
  const h = moneyHelpers(() => t);
  let everyday: string;

  beforeAll(async () => {
    t = await startTestApp({ UPLOAD_MAX_MB: '1' });
    everyday = await h.account('Everyday', 'transaction');
  });
  afterAll(async () => {
    await t?.close();
  });

  const upload = async (content: Buffer, name = 'receipt.pdf', headers = {}) =>
    (await h.signedIn('sam')).send(
      'POST',
      `/api/v1/attachments?name=${encodeURIComponent(name)}`,
      content,
      { 'content-type': 'application/octet-stream', ...headers },
    );
  const stored = async (content: Buffer): Promise<{ id: string }> => {
    const res = await upload(content);
    expect(res.statusCode).toBeLessThan(300);
    return res.json().attachment;
  };
  const addEntry = async (): Promise<string> =>
    (
      await h.create<{ entry: { id: string } }>('/api/v1/entries', {
        entryDate: '2026-11-10',
        accountId: everyday,
        kind: 'expense',
        amountCents: 100,
      })
    ).entry.id;
  const receiptsOf = async (entryId: string): Promise<Receipt[]> => {
    const res = await (await h.signedIn('jordan')).get('/api/v1/entries?limit=200');
    return res.json().entries.find((e: { id: string }) => e.id === entryId).attachments;
  };
  const link = async (attachmentId: string, entryId: string) =>
    (await h.signedIn('sam')).post(`/api/v1/attachments/${attachmentId}/links`, { entryId });
  const pathOf = (content: Buffer) => {
    const hash = sha(content);
    return join(t.uploadDir, hash.slice(0, 2), hash.slice(2, 4), hash);
  };

  describe('uploading', () => {
    it('stores the file under its hash and records the hash', async () => {
      const content = pdf('rates notice');
      const sam = await h.signedIn('sam');
      const seq = await h.lastSeq();
      const res = await sam.send('POST', '/api/v1/attachments?name=rates.pdf', content, {
        'content-type': 'application/octet-stream',
      });
      expect(res.statusCode).toBe(201);
      expect(res.json().attachment).toMatchObject({
        name: 'rates.pdf',
        mimeType: 'application/pdf',
        sizeBytes: content.length,
        sha256: sha(content),
      });
      expect(readFileSync(pathOf(content))).toEqual(content);
      const [event] = await h.eventsSince(seq);
      expect(event).toMatchObject({ action: 'attachment.uploaded' });
      expect(event!.diff.after).toMatchObject({ sha256: sha(content), original_name: 'rates.pdf' });
    });

    it('keeps one copy of the same file', async () => {
      const content = pdf('twice');
      const first = await stored(content);
      const sam = await h.signedIn('sam');
      const seq = await h.lastSeq();
      const again = await sam.send('POST', '/api/v1/attachments?name=other.pdf', content, {
        'content-type': 'application/octet-stream',
      });
      expect(again.statusCode).toBe(200);
      expect(again.json().attachment.id).toBe(first.id);
      expect(await h.lastSeq()).toBe(seq);
    });

    it('goes by the content, not the name', async () => {
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
      const res = await upload(png, 'really-a-picture.pdf');
      expect(res.json().attachment.mimeType).toBe('image/png');
    });

    it.each([
      ['a web page', Buffer.from('<html><script>alert(1)</script>'), 415],
      ['an empty file', Buffer.alloc(0), 400],
      ['a file over the limit', Buffer.concat([pdf('big'), Buffer.alloc(1024 * 1024)]), 413],
    ])('refuses %s and stores nothing', async (_label, content, status) => {
      const before = readdirSync(t.uploadDir, { recursive: true }).length;
      expect((await upload(content)).statusCode).toBe(status);
      expect(readdirSync(t.uploadDir, { recursive: true }).length).toBe(before);
    });

    it('needs to come from the app, signed in', async () => {
      const foreign = await upload(pdf('x'), 'x.pdf', { origin: 'https://elsewhere.example' });
      expect(foreign.statusCode).toBe(403);
      const stranger = await browser(t.app).send('POST', '/api/v1/attachments?name=x', pdf('x'), {
        'content-type': 'application/octet-stream',
      });
      expect(stranger.statusCode).toBe(401);
      expect(existsSync(pathOf(pdf('x')))).toBe(false);
    });
  });

  describe('downloading', () => {
    it('sends the file as a download that cannot run anything', async () => {
      const content = pdf('download me');
      const { id } = await stored(content);
      const res = await (await h.signedIn('jordan')).get(`/api/v1/attachments/${id}`);
      expect(res.statusCode).toBe(200);
      expect(res.rawPayload).toEqual(content);
      expect(res.headers).toMatchObject({
        'content-type': 'application/pdf',
        'content-disposition': "attachment; filename*=UTF-8''receipt.pdf",
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
      });
    });

    it('needs someone signed in', async () => {
      const { id } = await stored(pdf('private'));
      expect((await browser(t.app).get(`/api/v1/attachments/${id}`)).statusCode).toBe(401);
    });

    it('answers 404 for one that is not there', async () => {
      const res = await (await h.signedIn('sam')).get(`/api/v1/attachments/${everyday}`);
      expect(res.statusCode).toBe(404);
    });
  });

  describe('linking to an entry', () => {
    it('shows on the entry and records which file', async () => {
      const content = pdf('linked');
      const { id } = await stored(content);
      const entryId = await addEntry();
      const sam = await h.signedIn('sam');
      const seq = await h.lastSeq();
      const res = await sam.post(`/api/v1/attachments/${id}/links`, { entryId });
      expect(res.statusCode).toBe(201);
      expect(await receiptsOf(entryId)).toEqual([
        {
          id,
          linkId: res.json().linkId,
          name: 'receipt.pdf',
          mimeType: 'application/pdf',
          sizeBytes: content.length,
        },
      ]);
      const [event] = await h.eventsSince(seq);
      expect(event).toMatchObject({ action: 'attachment.linked', scope_id: entryId });
      expect(event!.diff.after).toMatchObject({ sha256: sha(content), entry_id: entryId });
    });

    it('refuses the same link twice, and things that are not there', async () => {
      const { id } = await stored(pdf('once'));
      const entryId = await addEntry();
      expect((await link(id, entryId)).statusCode).toBe(201);
      expect((await link(id, entryId)).statusCode).toBe(409);
      expect((await link(id, everyday)).statusCode).toBe(404);
      expect((await link(everyday, entryId)).statusCode).toBe(404);
    });

    it('can be unlinked, which keeps the file and the record', async () => {
      const content = pdf('unlinked');
      const { id } = await stored(content);
      const entryId = await addEntry();
      const { linkId } = (await link(id, entryId)).json();
      const sam = await h.signedIn('sam');
      const url = `/api/v1/attachments/${id}/links/${linkId}`;
      const seq = await h.lastSeq();
      expect((await sam.del(url)).statusCode).toBe(200);
      expect((await h.eventsSince(seq))[0]).toMatchObject({
        action: 'attachment.unlinked',
        scope_id: entryId,
      });
      expect(await receiptsOf(entryId)).toEqual([]);
      expect(existsSync(pathOf(content))).toBe(true);
      expect((await sam.del(url)).statusCode).toBe(404);
      expect((await link(id, entryId)).statusCode).toBe(201);
    });

    it('goes with the entry when it is corrected', async () => {
      const { id } = await stored(pdf('follows'));
      const entryId = await addEntry();
      await link(id, entryId);
      const { entry } = await h.create<{ entry: { id: string } }>(
        `/api/v1/entries/${entryId}/correct`,
        { entryDate: '2026-11-10', accountId: everyday, kind: 'expense', amountCents: 200 },
      );
      expect((await receiptsOf(entry.id)).map((r) => r.id)).toEqual([id]);
      expect((await receiptsOf(entryId)).map((r) => r.id)).toEqual([id]);
    });
  });

  it('cannot be altered or removed in the database', async () => {
    const { id } = await stored(pdf('kept'));
    await link(id, await addEntry());
    await expect(t.sql`UPDATE attachments SET original_name = 'x'`).rejects.toThrow(
      /permission denied/,
    );
    await expect(t.sql`DELETE FROM attachment_links`).rejects.toThrow(/permission denied/);
    await expect(t.superuser`UPDATE attachments SET original_name = 'x'`).rejects.toThrow(
      /cannot be changed/,
    );
    await expect(t.superuser`DELETE FROM attachments`).rejects.toThrow(/cannot be deleted/);
    await expect(
      t.superuser`UPDATE attachment_links SET attachment_id = attachment_id, created_at = now()`,
    ).rejects.toThrow(/only be unlinked/);
  });
});
