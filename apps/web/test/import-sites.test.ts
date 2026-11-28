/**
 * Made-up listings laid out the way three big sites lay theirs out (what the button reads from
 * them). The names, addresses and wording are invented.
 */
import { describe, expect, it } from 'vitest';
import { extractListing, type Clip } from '../src/import-logic.js';

const lines = (...all: string[]) => all.join('\n');
const clip = (over: Partial<Clip>): Clip => ({
  url: 'https://listings.example/1',
  title: '',
  heading: '',
  meta: {},
  data: [],
  labels: [],
  images: [],
  text: '',
  ...over,
});
const residence = JSON.stringify({
  '@type': 'Residence',
  address: {
    streetAddress: '7 Sample Street',
    addressLocality: 'Testville',
    addressRegion: 'QLD',
    postalCode: '4000',
  },
});

/** Rooms and areas above the price; other homes described only in labels further down. */
const portal = (over: { areas?: string[]; price?: string[]; features?: string[] } = {}) =>
  clip({
    title: '7 Sample Street, Testville QLD 4000 | Portal',
    heading: '7 Sample Street, Testville QLD 4000',
    data: [residence],
    meta: { description: '4 bedroom house for Sale at 7 Sample Street.' },
    labels: ['9 Other Road, Elsewhere. $600,000. Bedrooms 9, Bathrooms 9, Parking 9. House'],
    text: lines(
      '7 Sample Street, Testville QLD 4000',
      '4',
      'Beds',
      '2',
      'Baths',
      '2',
      'Parking',
      ...(over.areas ?? ['187m²', '480m²']),
      'House',
      ...(over.price ?? ['Auction']),
      'Features',
      ...(over.features ?? ['Air conditioning', 'Shed', 'View all features']),
      'A Home Worth Seeing',
      '',
      'Set on a quiet street with 2.5 bathrooms.',
      '',
      'Call today on 0400 000 000 to arrange your inspection.',
      '',
      'Read more',
      'Add notes',
      'Inspections & Auctions',
      'Saturday 28 Nov',
      '11 - 11:30am',
      'Request a time',
      'Enquire with agent',
      'Auction',
      'The Example Hotel',
      'Thursday 10 Dec',
      '6pm',
      'School Catchment Zones',
      'Report listing',
      'Pat Example',
      'Price guide',
    ),
  });

/** Rooms in the labels (the first is this home's), then price, highlights and description. */
const classifieds = (
  over: { label?: string; features?: string[]; inspections?: string[]; data?: string[] } = {},
) =>
  clip({
    title: '7 Sample Street, Testville, Qld 4000 - House for Sale - classifieds',
    heading: '7 Sample Street, Testville, Qld 4000',
    data: over.data ?? [residence],
    meta: { 'og:description': 'A teaser.<br/><br/>Cut off he' },
    labels: [
      over.label ?? 'House with 775m² land size with 4 bedrooms  2 bathrooms 2 car spaces',
      '4 bedrooms',
      '2 bathrooms',
      '2 car spaces',
      '28 Other Road, Testville',
      '3 bedrooms  1 bathroom 1 car space',
    ],
    text: lines(
      '7 Sample Street, Testville, Qld 4000',
      '$699,000+',
      'Property highlights',
      'Was this helpful?',
      'BIG FAMILY LIVING',
      '7 SAMPLE STREET, TESTVILLE',
      '',
      'Plenty of room.',
      '',
      'Come and see it.',
      '',
      'Read more',
      'See if it’s a fit',
      'Property features',
      '',
      ...(over.features ?? ['Carport spaces: 1', '', 'Land size: 775m²', '', 'Open car spaces: 1']),
      '',
      'nbn® availability',
      'Disclaimer',
      '7 Sample Street inspections',
      '',
      ...(over.inspections ?? [
        'No upcoming inspections',
        'Reach out to the agent to request an inspection for 7 Sample Street.',
      ]),
      'Request an inspection',
      'What would you like to ask Sam Seller?',
      'More properties from Example Realty - Testville',
    ),
  });

/** A property-data page: an estimate of its worth as well as the asking price. */
const records = (asking = 'The property is currently listed for sale at $549,000.') =>
  clip({
    title: '3/7 Sample Street, Testville QLD 4000 - records',
    heading: '3/7 Sample Street\nTestville, QLD 4000',
    meta: { description: 'Property data for 3/7 Sample Street. Get sold price history.' },
    text: lines(
      '3/7 Sample Street',
      'Testville, QLD 4000',
      '',
      'Townhouse',
      'Estimated value',
      'Property value',
      '$643,000',
      '$610k',
      '$645pw',
      'About the property',
      `3/7 Sample Street is a 3 bedroom, 2 bathroom townhouse. It offers 1 car space and sits on a 125m² lot. ${asking}`,
      'Property timeline',
      'NOW For sale',
      'Erin Example',
      'Senior Sales Agent',
      'Listed 28 Sep 2026 by Example Realty - TESTVILLE',
      'Key features',
      '',
      'Last updated in Sep 2026',
      '',
      'Air conditioning',
      'Bedrooms: 3',
      'Type: Townhouse',
      'Government planning overlays',
    ),
  });

describe('a portal listing', () => {
  it('takes rooms, land and type from the top of the page, not from other homes', () => {
    expect(extractListing(portal())).toMatchObject({
      bedrooms: 4,
      bathrooms: 2,
      carSpaces: 2,
      landSizeM2: 480,
      propertyType: 'House',
      priceText: 'Auction',
    });
  });

  it('does not take a lone area for the land', () => {
    expect(extractListing(portal({ areas: ['190m²'] })).landSizeM2).toBeNull();
  });

  it('takes the whole description, headline first', () => {
    const { description } = extractListing(portal());
    expect(description).toMatch(/^A Home Worth Seeing\n/);
    expect(description).toMatch(/arrange your inspection\.$/);
  });

  it('keeps the headline out of the features, with or without a button between', () => {
    expect(extractListing(portal()).features).toEqual(['Air conditioning', 'Shed']);
    const short = extractListing(portal({ features: ['Air conditioning', 'Shed'] }));
    expect(short.features).toEqual(['Air conditioning', 'Shed']);
    expect(short.description).toMatch(/^A Home Worth Seeing\n/);
  });

  it('lists the inspection and auction times', () => {
    expect(extractListing(portal()).inspections).toBe(
      'Saturday 28 Nov 11 - 11:30am; Auction Thursday 10 Dec 6pm',
    );
  });

  it('names the agent', () => {
    expect(extractListing(portal()).agent).toBe('Pat Example');
  });
});

describe('a classifieds listing', () => {
  it('takes this home’s rooms from the first labels, not one line of the features', () => {
    expect(extractListing(classifieds())).toMatchObject({
      bedrooms: 4,
      bathrooms: 2,
      carSpaces: 2,
      landSizeM2: 775,
      propertyType: 'House',
    });
  });

  it('does not take the building for the land', () => {
    const found = extractListing(
      classifieds({
        label: 'Duplex/semi-detached with 140m² building size with 3 bedrooms 2 bathrooms',
        features: ['Building size: 140m²'],
      }),
    );
    expect(found).toMatchObject({ landSizeM2: null, propertyType: 'Duplex/semi-detached' });
  });

  it('takes the full description from the page, not the cut-off teaser', () => {
    expect(extractListing(classifieds()).description).toBe(
      'BIG FAMILY LIVING\n7 SAMPLE STREET, TESTVILLE\n\nPlenty of room.\n\nCome and see it.',
    );
  });

  it('turns line breaks written as markup into real ones', () => {
    const found = extractListing(clip({ meta: { 'og:description': 'One.<br/><br/>Two.' } }));
    expect(found.description).toBe('One.\n\nTwo.');
  });

  it('lists every feature, however spaced', () => {
    expect(extractListing(classifieds()).features).toEqual([
      'Carport spaces: 1',
      'Land size: 775m²',
      'Open car spaces: 1',
    ]);
  });

  it('says nothing about inspections when none are booked', () => {
    expect(extractListing(classifieds()).inspections).toBe('');
  });

  it('gives booked inspections with their times', () => {
    const found = extractListing(
      classifieds({ inspections: ['Today', 'Saturday 28 November', 'From 2:00–2:30 pm'] }),
    );
    expect(found.inspections).toBe('Saturday 28 November From 2:00–2:30 pm');
  });

  it('does not describe the home by its inspection notice', () => {
    const event = JSON.stringify({ '@type': 'Event', description: 'A scheduled inspection.' });
    const found = extractListing(classifieds({ data: [residence, event] }));
    expect(found.description).toMatch(/^BIG FAMILY LIVING/);
  });

  it('names the agent and the agency', () => {
    expect(extractListing(classifieds()).agent).toBe('Sam Seller, Example Realty - Testville');
  });
});

describe('a property-records page', () => {
  it('takes the asking price, never the estimate of what it is worth', () => {
    expect(extractListing(records())).toMatchObject({
      priceText: '$549,000',
      priceCents: 54_900_000,
    });
  });

  it('gives no price when it is not for sale', () => {
    expect(extractListing(records(''))).toMatchObject({ priceText: '', priceCents: null });
  });

  it('puts the address on one line', () => {
    expect(extractListing(records()).address).toBe('3/7 Sample Street, Testville, QLD 4000');
  });

  it('reads the type, rooms, land, features, description and agent', () => {
    const found = extractListing(records());
    expect(found).toMatchObject({
      propertyType: 'Townhouse',
      bedrooms: 3,
      bathrooms: 2,
      carSpaces: 1,
      landSizeM2: 125,
      features: ['Air conditioning', 'Bedrooms: 3', 'Type: Townhouse'],
      agent: 'Erin Example, Example Realty - TESTVILLE',
    });
    expect(found.description).toMatch(/^3\/7 Sample Street is a 3 bedroom/);
  });
});

it('does not mistake a street name for a date', () => {
  const found = extractListing(
    clip({ text: 'Reach out to the agent to request an inspection for 18-22 Maywood Street.' }),
  );
  expect(found.inspections).toBe('');
});

describe('a body corporate fee on a listing', () => {
  const read = (...text: string[]) => extractListing(clip({ text: lines(...text) }));

  it.each([
    ['Body corporate fees: $1,100 per quarter', 110_000, 'quarterly'],
    ['Body Corp approx. $3,200 p.a.', 320_000, 'yearly'],
    ['Low body corporate of only $45 per week', 4_500, 'weekly'],
    ['Strata levies $850/qtr', 85_000, 'quarterly'],
    ['$62.50 pw body corp', 6_250, 'weekly'],
    ['Body corporate: $1,900 half yearly', 190_000, 'half_yearly'],
    ['Rented at $550 per week, body corp $90 per fortnight', 9_000, 'fortnightly'],
    ['Strata fee $300 a month', 30_000, 'monthly'],
  ])('reads "%s"', (line, bodyCorpCents, bodyCorpPeriod) => {
    expect(read('A tidy unit.', line)).toMatchObject({
      bodyCorpCents,
      bodyCorpPeriod,
      bodyCorpText: line,
    });
  });

  it('reads an amount set under its label', () => {
    expect(read('Body corporate fees', '$980 per quarter')).toMatchObject({
      bodyCorpCents: 98_000,
      bodyCorpPeriod: 'quarterly',
      bodyCorpText: 'Body corporate fees $980 per quarter',
    });
  });

  it.each(['Pet friendly body corporate.', 'Body corp $1,200', 'No body corporate fees!'])(
    'keeps the words of "%s" without inventing a fee',
    (line) => {
      expect(read(line)).toMatchObject({ bodyCorpCents: null, bodyCorpText: line });
    },
  );

  it('says nothing for a page that only sells strata reports', () => {
    expect(read('Strata report', 'Purchase a report', '$299')).toMatchObject({
      bodyCorpCents: null,
      bodyCorpText: '',
    });
  });
});
