/** Made-up pages, shaped like the common ways listing sites describe a house. */
import { describe, expect, it } from 'vitest';
import { clipFromHash, extractListing, type Clip } from '../src/import-logic.js';
import { listingIdFrom } from '../src/listings-logic.js';

const clip = (over: Partial<Clip> = {}): Clip => ({
  url: 'https://listings.example/property/1#photos',
  title: '',
  heading: '',
  meta: {},
  data: [],
  labels: [],
  images: [],
  text: '',
  ...over,
});

const structured = clip({
  title: '12 Wattle Street, Ashgrove, QLD 4060 | Example Homes',
  data: [
    'not json',
    JSON.stringify({
      '@context': 'https://schema.org',
      '@graph': [
        { '@type': 'BreadcrumbList' },
        {
          '@type': 'SingleFamilyResidence',
          address: {
            '@type': 'PostalAddress',
            streetAddress: '12 Wattle Street',
            addressLocality: 'Ashgrove',
            addressRegion: 'QLD',
            postalCode: '4060',
          },
          numberOfBedrooms: 3,
          numberOfBathroomsTotal: '2',
          lotSize: { '@type': 'QuantitativeValue', value: 405 },
          description: 'A Queenslander on stumps.',
          offers: { '@type': 'Offer', price: '850000' },
          offeredBy: { '@type': 'RealEstateAgent', name: 'Example Realty' },
          image: ['https://images.example/front.jpg'],
        },
      ],
    }),
  ],
});

const plain = clip({
  heading: '3 Fig Tree Road, The Gap QLD 4061',
  meta: {
    'og:image': 'https://images.example/hero.jpg',
    'og:description': 'A short teaser…',
    'og:title': 'Townhouse for sale in The Gap',
  },
  labels: ['4 bedrooms', '2 bathrooms', '1 car space', '1.2 ha land size'],
  images: [
    'https://images.example/hero.jpg',
    'http://images.example/insecure.jpg',
    'https://images.example/kitchen.jpg',
  ],
  text: [
    'Home',
    'Offers over $720k',
    'Open home Saturday 5 Dec 10:00am',
    'Property description',
    'Leafy and quiet.',
    'Walk to the school.',
    'Property features',
    'Air conditioning',
    'Solar panels',
    '',
    'Mortgage calculator',
    'Repayments from $3,000 a month',
  ].join('\n'),
});

describe('reading a listing page', () => {
  it('takes what the page states as structured data', () => {
    expect(extractListing(structured)).toMatchObject({
      url: 'https://listings.example/property/1',
      address: '12 Wattle Street, Ashgrove QLD 4060',
      priceText: '$850,000',
      priceCents: 85_000_000,
      bedrooms: 3,
      bathrooms: 2,
      carSpaces: null,
      landSizeM2: 405,
      propertyType: 'House',
      description: 'A Queenslander on stumps.',
      agent: 'Example Realty',
      photos: ['https://images.example/front.jpg'],
    });
  });

  it('reads the words and labels when there is no structured data', () => {
    expect(extractListing(plain)).toMatchObject({
      address: '3 Fig Tree Road, The Gap QLD 4061',
      priceText: 'Offers over $720k',
      priceCents: 72_000_000,
      bedrooms: 4,
      bathrooms: 2,
      carSpaces: 1,
      landSizeM2: 12_000,
      propertyType: 'Townhouse',
      description: 'Leafy and quiet.\nWalk to the school.',
      features: ['Air conditioning', 'Solar panels'],
      inspections: 'Open home Saturday 5 Dec 10:00am',
      photos: ['https://images.example/hero.jpg', 'https://images.example/kitchen.jpg'],
    });
  });

  it.each([
    ['Auction', 'Auction'],
    ['Contact agent', 'Contact agent'],
  ])('keeps a price of "%s" without inventing a figure', (line, priceText) => {
    expect(extractListing(clip({ text: `12 Wattle St\n${line}` }))).toMatchObject({
      priceText,
      priceCents: null,
    });
  });

  it('reads figures written in the text', () => {
    const found = extractListing(
      clip({ text: 'Bedrooms: 5\n2 bath\nParking 3\nLand size: 1,012 m²' }),
    );
    expect(found).toMatchObject({ bedrooms: 5, bathrooms: 2, carSpaces: 3, landSizeM2: 1012 });
  });

  it('falls back to the page title and teaser, and guesses nothing else', () => {
    const found = extractListing(
      clip({ title: '9 Hill St, Kedron | Example', meta: { description: 'Teaser.' } }),
    );
    expect(found).toMatchObject({
      address: '9 Hill St, Kedron',
      description: 'Teaser.',
      priceText: '',
      priceCents: null,
      bedrooms: null,
      features: [],
      photos: [],
    });
  });

  it('finds a features list set apart from its heading by blank lines', () => {
    const found = extractListing(clip({ text: 'Features\n\n\nPool\nShed\n\nFooter' }));
    expect(found.features).toEqual(['Pool', 'Shed']);
  });

  it('keeps all the page’s words', () => {
    expect(extractListing(plain).pageText).toBe(plain.text);
  });

  it('cuts what is too long to save', () => {
    const found = extractListing(clip({ heading: 'x'.repeat(900), text: 'y'.repeat(90_000) }));
    expect(found.address).toHaveLength(300);
    expect(found.pageText).toHaveLength(40_000);
  });
});

describe('what the button hands over', () => {
  const hash = (value: unknown) => `#page=${encodeURIComponent(JSON.stringify(value))}`;

  it('is read from the address, which the server never sees', () => {
    expect(clipFromHash(hash(structured))).toEqual(structured);
  });

  it('is ignored when there is none, and refused when it is not a page', () => {
    expect(clipFromHash('')).toBeNull();
    expect(() => clipFromHash('#page=%7Bnope')).toThrow('could not be read');
    expect(() => clipFromHash(hash({ url: 'javascript:alert(1)' }))).toThrow('could not be read');
  });

  it('fills in whatever the page left out', () => {
    expect(clipFromHash(hash({ url: 'https://a.example/1', images: [7, 'https://i/1'] }))).toEqual(
      clip({ url: 'https://a.example/1', images: ['https://i/1'] }),
    );
  });

  it('has its own page, which is not a listing', () => {
    expect(listingIdFrom('/listings/import')).toBeNull();
  });
});
