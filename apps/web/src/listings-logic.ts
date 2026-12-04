/** What the house-hunt screens work out, kept apart from the markup. */
import {
  formatCents,
  parseMoneyInput,
  spreadCents,
  type BodyCorpPeriod,
  type ListingStatus,
} from '@hha/shared';

export interface Listing {
  id: string;
  url: string;
  address: string;
  priceText: string;
  priceCents: number | null;
  bedrooms: number | null;
  bathrooms: number | null;
  carSpaces: number | null;
  landSizeM2: number | null;
  propertyType: string;
  description: string;
  features: string[];
  photos: string[];
  agent: string;
  inspections: string;
  bodyCorpCents: number | null;
  bodyCorpPeriod: BodyCorpPeriod;
  bodyCorpText: string;
  status: ListingStatus;
  /** The imported page's words; only on a listing fetched by itself. */
  pageText?: string;
}

export const STATUS_LABELS: Record<ListingStatus, string> = {
  shortlisted: 'Shortlisted',
  considering: 'Considering',
  bought: 'Bought',
  ruled_out: 'Ruled out',
};

/** Where the browser button sends a page, and where it is set up. */
export const IMPORT_PATH = '/listings/import';

export function listingIdFrom(path: string): string | null {
  if (path === IMPORT_PATH) return null;
  return /^\/listings\/([^/]+)$/.exec(path)?.[1] ?? null;
}

export function groupListings<T extends { status: ListingStatus | string }>(list: T[]) {
  return Object.entries(STATUS_LABELS)
    .map(([status, title]) => ({
      status,
      title,
      listings: list.filter((l) => l.status === status),
    }))
    .filter((group) => group.listings.length > 0);
}

export function factsLine(
  l: Pick<Listing, 'bedrooms' | 'bathrooms' | 'carSpaces' | 'landSizeM2' | 'propertyType'>,
): string {
  return [
    l.bedrooms === null ? '' : `${l.bedrooms} bed`,
    l.bathrooms === null ? '' : `${l.bathrooms} bath`,
    l.carSpaces === null ? '' : `${l.carSpaces} car`,
    l.landSizeM2 === null ? '' : `${l.landSizeM2.toLocaleString('en-AU')} m²`,
    l.propertyType,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function priceLine(l: Pick<Listing, 'priceText' | 'priceCents'>): string {
  if (l.priceText) return l.priceText;
  return l.priceCents === null ? 'No price given' : formatCents(l.priceCents);
}

export const BODY_CORP_LABELS: Record<BodyCorpPeriod, { choice: string; per: string }> = {
  weekly: { choice: 'Weekly', per: 'a week' },
  fortnightly: { choice: 'Fortnightly', per: 'a fortnight' },
  monthly: { choice: 'Monthly', per: 'a month' },
  quarterly: { choice: 'Quarterly', per: 'a quarter' },
  half_yearly: { choice: 'Half-yearly', per: 'a half-year' },
  yearly: { choice: 'Yearly', per: 'a year' },
};

export function bodyCorpLine(
  l: Pick<Listing, 'bodyCorpCents' | 'bodyCorpPeriod' | 'bodyCorpText'>,
): string {
  if (l.bodyCorpCents === null) {
    return l.bodyCorpText ? 'Body corp mentioned, amount not given' : '';
  }
  const charged = `Body corp ${formatCents(l.bodyCorpCents)} ${BODY_CORP_LABELS[l.bodyCorpPeriod].per}`;
  if (l.bodyCorpPeriod === 'weekly') return charged;
  const weekly = spreadCents(l.bodyCorpCents, l.bodyCorpPeriod, 'weekly');
  return `${charged} (about ${formatCents(weekly)} a week)`;
}

/** The listing form's fields, as text. */
export type Typed = Record<
  | 'url'
  | 'address'
  | 'priceText'
  | 'price'
  | 'bedrooms'
  | 'bathrooms'
  | 'carSpaces'
  | 'landSizeM2'
  | 'propertyType'
  | 'description'
  | 'features'
  | 'photos'
  | 'agent'
  | 'inspections'
  | 'bodyCorp'
  | 'bodyCorpPeriod'
  | 'bodyCorpText',
  string
>;

function whole(typed: string, name: string): number | null {
  const text = typed.trim().replace(/,/g, '');
  if (!text) return null;
  if (!/^\d+$/.test(text)) throw new Error(`${name}: use a whole number, or leave it empty.`);
  return Number(text);
}

const lines = (typed: string): string[] =>
  typed
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

export function listingBody(typed: Typed) {
  const price = typed.price.trim();
  const priceCents = price ? parseMoneyInput(price) : null;
  if (price && priceCents === null) {
    throw new Error('Price figure: use an amount like 850,000, or leave it empty.');
  }
  const fee = typed.bodyCorp.trim();
  const bodyCorpCents = fee ? parseMoneyInput(fee) : null;
  if (fee && (bodyCorpCents === null || bodyCorpCents < 0)) {
    throw new Error('Body corp fee: use an amount like 1,100, or leave it empty.');
  }
  return {
    url: typed.url.trim(),
    address: typed.address.trim(),
    priceText: typed.priceText.trim(),
    // Left out when empty, so the server can read it from the price text.
    ...(priceCents === null ? {} : { priceCents }),
    bedrooms: whole(typed.bedrooms, 'Bedrooms'),
    bathrooms: whole(typed.bathrooms, 'Bathrooms'),
    carSpaces: whole(typed.carSpaces, 'Car spaces'),
    landSizeM2: whole(typed.landSizeM2, 'Land size'),
    propertyType: typed.propertyType.trim(),
    description: typed.description.trim(),
    features: lines(typed.features),
    photos: lines(typed.photos),
    agent: typed.agent.trim(),
    inspections: typed.inspections.trim(),
    bodyCorpCents,
    bodyCorpPeriod: typed.bodyCorpPeriod as BodyCorpPeriod,
    bodyCorpText: typed.bodyCorpText.trim(),
  };
}

export type Saved = Partial<Omit<Listing, 'id' | 'status'>>;

export function toTyped(l: Saved): Typed {
  const text = (value: number | null | undefined) => (value == null ? '' : String(value));
  return {
    url: l.url ?? '',
    address: l.address ?? '',
    priceText: l.priceText ?? '',
    price: l.priceCents == null ? '' : String(l.priceCents / 100),
    bedrooms: text(l.bedrooms),
    bathrooms: text(l.bathrooms),
    carSpaces: text(l.carSpaces),
    landSizeM2: text(l.landSizeM2),
    propertyType: l.propertyType ?? '',
    description: l.description ?? '',
    features: (l.features ?? []).join('\n'),
    photos: (l.photos ?? []).join('\n'),
    agent: l.agent ?? '',
    inspections: l.inspections ?? '',
    bodyCorp: l.bodyCorpCents == null ? '' : String(l.bodyCorpCents / 100),
    bodyCorpPeriod: l.bodyCorpPeriod ?? 'quarterly',
    bodyCorpText: l.bodyCorpText ?? '',
  };
}
