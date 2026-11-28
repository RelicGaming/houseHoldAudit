import { describe, expect, it } from 'vitest';
import {
  bodyCorpLine,
  factsLine,
  groupListings,
  listingBody,
  listingIdFrom,
  priceLine,
  toTyped,
} from '../src/listings-logic.js';
import { screenFor } from '../src/screens.js';

const typed = {
  url: ' https://listings.example/1 ',
  address: ' 12 Wattle St ',
  priceText: 'Offers over $850k',
  price: '850,000',
  bedrooms: '3',
  bathrooms: '2',
  carSpaces: '',
  landSizeM2: '405',
  propertyType: 'House',
  description: 'Queenslander.',
  features: 'Deck\n\n  Solar  \n',
  photos: 'https://images.example/1.jpg\n',
  agent: '',
  inspections: '',
  bodyCorp: '',
  bodyCorpPeriod: 'quarterly',
  bodyCorpText: '',
};

describe('what the listing form sends', () => {
  it('turns the typed figures into numbers and one thing per line into a list', () => {
    expect(listingBody(typed)).toEqual({
      url: 'https://listings.example/1',
      address: '12 Wattle St',
      priceText: 'Offers over $850k',
      priceCents: 85_000_000,
      bedrooms: 3,
      bathrooms: 2,
      carSpaces: null,
      landSizeM2: 405,
      propertyType: 'House',
      description: 'Queenslander.',
      features: ['Deck', 'Solar'],
      photos: ['https://images.example/1.jpg'],
      agent: '',
      inspections: '',
      bodyCorpCents: null,
      bodyCorpPeriod: 'quarterly',
      bodyCorpText: '',
    });
  });

  it('leaves the figure to the price text when none is typed', () => {
    expect(listingBody({ ...typed, price: '' })).not.toHaveProperty('priceCents');
  });

  it.each([
    [{ price: 'about 800' }, 'Price figure'],
    [{ bedrooms: '2.5' }, 'Bedrooms'],
    [{ landSizeM2: 'large' }, 'Land'],
  ])('says which figure it cannot read: %o', (wrong, name) => {
    expect(() => listingBody({ ...typed, ...wrong })).toThrow(name);
  });

  it('starts the form empty for a new listing, and for figures not known', () => {
    const { bodyCorpPeriod, ...rest } = toTyped({});
    expect(bodyCorpPeriod).toBe('quarterly');
    expect(Object.values(rest).every((value) => value === '')).toBe(true);
    expect(toTyped({ bedrooms: null, priceCents: null, carSpaces: 0 })).toMatchObject({
      bedrooms: '',
      price: '',
      carSpaces: '0',
    });
  });

  it('fills the form again from a saved listing', () => {
    const body = listingBody(typed);
    expect(listingBody(toTyped({ ...body, priceCents: 85_000_000 }))).toEqual(body);
  });
});

describe('showing listings', () => {
  const listing = {
    bedrooms: 3,
    bathrooms: 2,
    carSpaces: 1,
    landSizeM2: 405,
    propertyType: 'House',
  };

  it('sums a house up in a line, leaving out what is not known', () => {
    expect(factsLine(listing)).toBe('3 bed · 2 bath · 1 car · 405 m² · House');
    expect(
      factsLine({ ...listing, bathrooms: null, carSpaces: 0, landSizeM2: null, propertyType: '' }),
    ).toBe('3 bed · 0 car');
  });

  it.each([
    [{ priceText: 'Auction', priceCents: null }, 'Auction'],
    [{ priceText: '', priceCents: 85_000_000 }, '$850,000.00'],
    [{ priceText: '', priceCents: null }, 'No price given'],
  ])('shows the price of %o', (priced, shown) => {
    expect(priceLine(priced)).toBe(shown);
  });

  it('puts the shortlist first and the ruled out last, without empty groups', () => {
    const groups = groupListings([
      { id: '1', status: 'ruled_out' },
      { id: '2', status: 'considering' },
      { id: '3', status: 'shortlisted' },
    ]);
    expect(groups.map((g) => [g.title, g.listings.map((l) => l.id)])).toEqual([
      ['Shortlisted', ['3']],
      ['Considering', ['2']],
      ['Ruled out', ['1']],
    ]);
  });

  it('has a page for the list and one for each listing', () => {
    const user = { id: '1', username: 's', displayName: 'S', role: 'member' as const };
    const state = { setupRequired: false, user: { ...user, totpEnabled: false } };
    expect(screenFor({ ...state, path: '/listings' })).toBe('listings');
    expect(screenFor({ ...state, path: '/listings/abc' })).toBe('listings');
    expect(listingIdFrom('/listings/abc')).toBe('abc');
    expect(listingIdFrom('/listings')).toBeNull();
  });
});

describe('a body corporate fee', () => {
  const fee = { bodyCorpCents: 110_000, bodyCorpPeriod: 'quarterly' as const };

  it('is shown as charged and by the week', () => {
    expect(bodyCorpLine({ ...fee, bodyCorpText: '' })).toBe(
      'Body corp $1,100.00 a quarter (about $84.62 a week)',
    );
    expect(bodyCorpLine({ bodyCorpCents: 4_500, bodyCorpPeriod: 'weekly', bodyCorpText: '' })).toBe(
      'Body corp $45.00 a week',
    );
  });

  it('is mentioned when the amount is not known, and left out when there is none', () => {
    const none = { bodyCorpCents: null, bodyCorpPeriod: 'quarterly' as const };
    expect(bodyCorpLine({ ...none, bodyCorpText: 'Pet friendly body corp' })).toBe(
      'Body corp mentioned, amount not given',
    );
    expect(bodyCorpLine({ ...none, bodyCorpText: '' })).toBe('');
  });

  it('is typed as an amount and how often', () => {
    const typed = toTyped({ ...fee, address: 'x', bodyCorpText: 'words' });
    expect(typed).toMatchObject({
      bodyCorp: '1100',
      bodyCorpPeriod: 'quarterly',
      bodyCorpText: 'words',
    });
    expect(listingBody(typed)).toMatchObject({ ...fee, bodyCorpText: 'words' });
    expect(listingBody({ ...typed, bodyCorp: '' }).bodyCorpCents).toBeNull();
    expect(() => listingBody({ ...typed, bodyCorp: 'lots' })).toThrow('Body corp fee');
    expect(toTyped({}).bodyCorpPeriod).toBe('quarterly');
  });
});
