import { describe, expect, it } from 'vitest';
import { createUpload, ApiError } from '../src/api.js';
import { fileSize } from '../src/money-logic.js';

describe('uploading a receipt', () => {
  const file = new Blob(['%PDF-1.7']);

  it('sends the file itself as the body, with its name in the address', async () => {
    const calls: [string, RequestInit][] = [];
    const upload = createUpload(async (url, init) => {
      calls.push([String(url), init!]);
      return new Response('{"attachment":{"id":"a"}}', { status: 201 });
    });
    expect(await upload('rates & water.pdf', file)).toEqual({ attachment: { id: 'a' } });
    expect(calls[0]![0]).toBe('/api/v1/attachments?name=rates+%26+water.pdf');
    expect(calls[0]![1]).toMatchObject({
      method: 'POST',
      body: file,
      headers: { 'content-type': 'application/octet-stream' },
    });
  });

  it('reports the server’s reason when refused', async () => {
    const upload = createUpload(
      async () =>
        new Response('{"error":"unsupported_type","message":"Attach a PDF."}', { status: 415 }),
    );
    await expect(upload('x', file)).rejects.toBeInstanceOf(ApiError);
    await expect(upload('x', file)).rejects.toMatchObject({
      status: 415,
      code: 'unsupported_type',
      message: 'Attach a PDF.',
    });
  });
});

describe('showing a file size', () => {
  it.each([
    [900, '900 B'],
    [20_480, '20 KB'],
    [3_670_016, '3.5 MB'],
  ])('writes %i as %s', (bytes, text) => {
    expect(fileSize(bytes)).toBe(text);
  });
});
