import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moneyHelpers, type Name } from './helpers/money.js';
import { browser, startTestApp, type TestApp } from './helpers/test-app.js';
import { hasTestDb } from './helpers/test-db.js';

describe.skipIf(!hasTestDb)('listings of houses to buy', () => {
  let t: TestApp;
  const h = moneyHelpers(() => t);
  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });

  let sequence = 0;
  const house = (extra: object = {}) => ({
    url: `https://listings.example/property/${++sequence}`,
    address: '12 Wattle St, Ashgrove QLD 4060',
    priceText: 'Offers over $850,000',
    bedrooms: 3,
    bathrooms: 2,
    carSpaces: 1,
    landSizeM2: 405,
    propertyType: 'House',
    description: 'Queenslander on stumps.',
    features: ['Deck', 'Solar'],
    photos: ['https://images.example/1.jpg'],
    agent: 'Ashgrove Realty',
    inspections: 'Saturday 10:00',
    ...extra,
  });
  const add = async (who: Name, body: object) =>
    (await h.signedIn(who)).post('/api/v1/listings', body);
  const added = async (extra: object = {}) => {
    const res = await add('sam', house(extra));
    expect(`${res.statusCode} ${res.statusCode === 201 ? '' : res.body}`).toBe('201 ');
    return res.json().listing;
  };
  const all = async () =>
    (await (await h.signedIn('alex')).get('/api/v1/listings')).json().listings;

  it('needs someone signed in', async () => {
    expect((await browser(t.app).get('/api/v1/listings')).statusCode).toBe(401);
    expect((await browser(t.app).post('/api/v1/listings', house())).statusCode).toBe(401);
  });

  it('keeps everything about a house, and any member can see it', async () => {
    const body = house();
    const res = await add('sam', body);
    expect(res.statusCode).toBe(201);
    expect(res.json().listing).toMatchObject({
      ...body,
      priceCents: 85_000_000,
      status: 'considering',
    });
    const [newest] = await all();
    expect(newest.id).toBe(res.json().listing.id);
    const one = await (await h.signedIn('jordan')).get(`/api/v1/listings/${newest.id}`);
    expect(one.json().listing).toEqual({ ...newest, pageText: '' });
  });

  it('needs only an address', async () => {
    const res = await add('sam', { address: '3 Fig Tree Rd' });
    expect(res.json().listing).toMatchObject({
      url: '',
      priceCents: null,
      bedrooms: null,
      features: [],
      photos: [],
    });
  });

  it('takes the figure given over the one in the price text', async () => {
    expect((await added({ priceText: 'Auction', priceCents: 90_000_000 })).priceCents).toBe(
      90_000_000,
    );
    expect((await added({ priceText: 'Auction' })).priceCents).toBeNull();
  });

  it('refuses the same listing twice, saying which it already has', async () => {
    const first = await added();
    const again = await add('jordan', house({ url: `${first.url}#photos` }));
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: 'already_saved' });
  });

  it.each([
    ['no address', { address: ' ' }],
    ['a link that is not a web address', { url: 'javascript:alert(1)' }],
    ['a photo that is not over https', { photos: ['http://images.example/1.jpg'] }],
    ['a negative price', { priceCents: -1 }],
  ])('refuses %s', async (_label, wrong) => {
    expect((await add('sam', house(wrong))).statusCode).toBe(400);
  });

  it('records adding and changing one, saying only what changed', async () => {
    const seq = await h.lastSeq();
    const listing = await added();
    const sam = await h.signedIn('sam');
    const res = await sam.patch(`/api/v1/listings/${listing.id}`, {
      status: 'shortlisted',
      priceCents: 82_000_000,
    });
    expect(res.json().listing).toMatchObject({ status: 'shortlisted', priceCents: 82_000_000 });

    const events = (await h.eventsSince(seq)).filter((e) => e.action.startsWith('listing.'));
    expect(events.map((e) => e.action)).toEqual(['listing.created', 'listing.updated']);
    expect(events[0]!.diff.after).toMatchObject({ address: listing.address });
    expect(events[1]!.diff).toEqual({
      before: { status: 'considering', price_cents: 85_000_000 },
      after: { status: 'shortlisted', price_cents: 82_000_000 },
    });
  });

  it('writes nothing when nothing changes, and answers 404 for one it does not have', async () => {
    const listing = await added();
    const sam = await h.signedIn('sam');
    const seq = await h.lastSeq();
    await sam.patch(`/api/v1/listings/${listing.id}`, { address: listing.address });
    expect((await h.eventsSince(seq)).filter((e) => e.action.startsWith('listing.'))).toEqual([]);
    const missing = '/api/v1/listings/01890000-0000-7000-8000-000000000000';
    expect((await sam.get(missing)).statusCode).toBe(404);
    expect((await sam.patch(missing, { status: 'ruled_out' })).statusCode).toBe(404);
  });

  it('keeps all the words of an imported page, shown on the listing but not in the list', async () => {
    const seq = await h.lastSeq();
    const listing = await added({ pageText: 'Everything the page said.' });
    const sam = await h.signedIn('sam');
    const one = await sam.get(`/api/v1/listings/${listing.id}`);
    expect(one.json().listing.pageText).toBe('Everything the page said.');
    expect((await all())[0]).not.toHaveProperty('pageText');
    // The log keeps a fingerprint of the page, not forty thousand characters of it.
    const [event] = (await h.eventsSince(seq)).filter((e) => e.action === 'listing.created');
    expect(event!.diff.after.page_text_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(event!.diff)).not.toContain('Everything the page said');
    const changed = await sam.patch(`/api/v1/listings/${listing.id}`, { pageText: 'x' });
    expect(changed.statusCode).toBe(400);
  });

  it('keeps track of a body corporate fee, and records changes to it', async () => {
    const seq = await h.lastSeq();
    const listing = await added({
      bodyCorpCents: 110_000,
      bodyCorpPeriod: 'quarterly',
      bodyCorpText: 'Body corp $1,100 per quarter',
    });
    expect(listing).toMatchObject({ bodyCorpCents: 110_000, bodyCorpPeriod: 'quarterly' });
    const sam = await h.signedIn('sam');
    const res = await sam.patch(`/api/v1/listings/${listing.id}`, {
      bodyCorpCents: 480_000,
      bodyCorpPeriod: 'yearly',
    });
    expect(res.json().listing).toMatchObject({
      bodyCorpCents: 480_000,
      bodyCorpPeriod: 'yearly',
      bodyCorpText: 'Body corp $1,100 per quarter',
    });
    const [, changed] = (await h.eventsSince(seq)).filter((e) => e.action.startsWith('listing.'));
    expect(changed!.diff).toEqual({
      before: { body_corp_cents: 110_000, body_corp_period: 'quarterly' },
      after: { body_corp_cents: 480_000, body_corp_period: 'yearly' },
    });
  });

  it('assumes no body corporate fee unless one is given', async () => {
    expect(await added()).toMatchObject({
      bodyCorpCents: null,
      bodyCorpPeriod: 'quarterly',
      bodyCorpText: '',
    });
  });

  it.each([
    ['a negative body corporate fee', { bodyCorpCents: -1 }],
    ['a fee charged at no known period', { bodyCorpPeriod: 'daily' }],
  ])('refuses %s', async (_label, wrong) => {
    expect((await add('sam', house(wrong))).statusCode).toBe(400);
  });

  it('cannot have a listing deleted by the app', async () => {
    await expect(t.sql`DELETE FROM listings`).rejects.toThrow(/permission/);
  });
});
