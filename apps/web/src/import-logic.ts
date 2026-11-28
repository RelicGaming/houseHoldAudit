/**
 * Turning what the browser button gathered from a page into a listing. Sites differ, so this
 * goes by what they commonly do: structured data (schema.org), then labels, headings and
 * wording. What it gets wrong or misses is corrected on the form before saving.
 *
 * Everything here comes from someone else's page: it is only ever read as text.
 */
import { priceFromText } from '@hha/shared';

export interface Clip {
  url: string;
  title: string;
  heading: string;
  meta: Record<string, string>;
  /** Structured data blocks, as written in the page. */
  data: string[];
  /** Accessibility labels that mention rooms or land: often the only words by the icons. */
  labels: string[];
  images: string[];
  text: string;
}

/** The longest each part of a listing may be (the server's limits). */
const MOST = {
  url: 2000,
  address: 300,
  priceText: 200,
  propertyType: 100,
  description: 20_000,
  feature: 200,
  features: 100,
  photos: 60,
  agent: 300,
  inspections: 1000,
  pageText: 40_000,
};

export function bookmarklet(source: string, appUrl: string): string {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/;$/, '');
  // A browser percent-decodes the address, and "#" would cut it short.
  const call = `(${code})(${JSON.stringify(appUrl)});void 0`;
  return `javascript:${call.replace(/%/g, '%25').replace(/#/g, '%23')}`;
}

const isWebAddress = (url: string) => /^https?:\/\//i.test(url);
const unreadable = () => new Error('That page could not be read. Try the button again.');

export function clipFromHash(hash: string): Clip | null {
  if (!hash.startsWith('#page=')) return null;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(decodeURIComponent(hash.slice('#page='.length))) as Record<string, unknown>;
  } catch {
    throw unreadable();
  }
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  const list = (value: unknown) =>
    Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  if (!isWebAddress(text(raw?.url))) throw unreadable();
  return {
    url: text(raw.url),
    title: text(raw.title),
    heading: text(raw.heading),
    meta: Object.fromEntries(
      Object.entries(raw.meta ?? {}).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    ),
    data: list(raw.data),
    labels: list(raw.labels),
    images: list(raw.images),
    text: text(raw.text),
  };
}

type Node = Record<string, unknown>;

/** Every object in the page's structured data, however deeply it is tucked. */
function structuredNodes(blocks: string[]): Node[] {
  const found: Node[] = [];
  const walk = (value: unknown, depth: number) => {
    if (depth > 8 || value === null || typeof value !== 'object') return;
    if (!Array.isArray(value)) found.push(value as Node);
    for (const child of Object.values(value)) walk(child, depth + 1);
  };
  for (const block of blocks) {
    try {
      walk(JSON.parse(block), 0);
    } catch {
      // A page's broken data says nothing; the rest may still.
    }
  }
  return found;
}

const typeOf = (node: Node) => [node['@type']].flat().join(' ');
const isBusiness = (node: Node) => /Agent|Organization|LocalBusiness|Person/.test(typeOf(node));
const asText = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const asCount = (value: unknown): number | null => {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof number === 'number' && Number.isInteger(number) && number >= 0 ? number : null;
};

function fromData(blocks: string[]) {
  const nodes = structuredNodes(blocks);
  const about = nodes.filter((n) => !isBusiness(n));
  const first = <T>(read: (n: Node) => T | null | undefined | ''): T | null => {
    for (const node of about) {
      const value = read(node);
      if (value !== null && value !== undefined && value !== '') return value;
    }
    return null;
  };
  const address = first((n) => {
    const a = n.address as Node | undefined;
    if (!asText(a?.streetAddress)) return null;
    const place = [a!.addressLocality, a!.addressRegion, a!.postalCode]
      .map((part) => asText(String(part ?? '')))
      .filter(Boolean)
      .join(' ');
    return [asText(a!.streetAddress), place].filter(Boolean).join(', ');
  });
  const types = about.map(typeOf).join(' ');
  const agent = nodes
    .map((n) => asText(((n.offeredBy ?? n.seller ?? n.provider) as Node | undefined)?.name))
    .find(Boolean);
  const images = about.flatMap((n) =>
    [n.image].flat().map((i) => (typeof i === 'string' ? i : asText((i as Node | undefined)?.url))),
  );
  return {
    address,
    bedrooms: first((n) => asCount(n.numberOfBedrooms)),
    bathrooms: first((n) => asCount(n.numberOfBathroomsTotal ?? n.numberOfFullBathrooms)),
    landSizeM2: first((n) => asCount((n.lotSize as Node | undefined)?.value)),
    description: first((n) => (/Breadcrumb/.test(typeOf(n)) ? null : asText(n.description))),
    price: first((n) => {
      const price = Number((n.price as string | number | undefined) ?? NaN);
      return price >= 10_000 ? price : null;
    }),
    propertyType: /Apartment/.test(types)
      ? 'Apartment'
      : /SingleFamilyResidence|\bHouse\b/.test(types)
        ? 'House'
        : '',
    agent: agent ?? '',
    images,
  };
}

const ROOMS = {
  bedrooms: 'bed(?:room)?s?',
  bathrooms: 'bath(?:room)?s?',
  carSpaces: '(?:car(?: ?space| ?port)?s?|parking(?: space)?s?|garages?)',
};

/** "Bedrooms: 3", then "3 bed", then "Bedrooms 3". */
function roomCount(text: string, word: string): number | null {
  const patterns = [
    `\\b${word}[ \\t]*:[ \\t]*(\\d{1,2})\\b`,
    `\\b(\\d{1,2})[ \\t]*${word}\\b`,
    `\\b${word}[ \\t]+(\\d{1,2})\\b`,
  ];
  for (const pattern of patterns) {
    const match = new RegExp(pattern, 'i').exec(text);
    if (match) return Number(match[1]);
  }
  return null;
}

const AREA = '([\\d,]+(?:\\.\\d+)?)[ \\t]*(m²|m2|sqm|ha\\b|hectares?)';

function landSize(labels: string, text: string): number | null {
  const all = `${labels}\n${text}`;
  const match =
    new RegExp(`land(?:[ \\t]*(?:size|area))?[ \\t]*:?[ \\t]*${AREA}`, 'i').exec(all) ??
    new RegExp(`${AREA}[ \\t]*land`, 'i').exec(all) ??
    // Unlabelled areas in the text are as often the floor as the land.
    new RegExp(AREA, 'i').exec(labels);
  if (!match) return null;
  const amount = Number(match[1]!.replace(/,/g, ''));
  return Math.round(/^h/i.test(match[2]!) ? amount * 10_000 : amount);
}

const NOT_THE_PRICE = /per week|weekly|repayment|a month|per month|deposit|rent/i;
const NO_FIGURE = /^(auction|contact (the )?agent|expressions of interest|price on application)\b/i;
const NEXT_SECTION =
  /^((property )?features$|(inspections?|inspection times|open homes?|mortgage|similar|nearby|schools|agent|contact|show less|read less|read more)\b)/i;

/** The lines under a heading, up to the next section (or a blank line, for lists). */
function section(lines: string[], heading: RegExp, endAtBlank: boolean): string[] {
  const start = lines.findIndex((line) => heading.test(line));
  if (start < 0) return [];
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (NEXT_SECTION.test(line) || (endAtBlank && !line && body.length)) break;
    // A list starts at its first item, however far below the heading that is.
    if (line || !endAtBlank) body.push(line);
  }
  return body;
}

const TYPES = ['Townhouse', 'Apartment', 'Unit', 'Villa', 'Acreage', 'House', 'Land'];

export function extractListing(clip: Clip) {
  const data = fromData(clip.data);
  const lines = clip.text.split('\n').map((line) => line.trim());
  const labels = clip.labels.join('\n');
  const everything = `${labels}\n${clip.text}`;
  const titles = [clip.meta['og:title'] ?? '', clip.title, clip.heading].join(' ');

  const priceLine = lines.find(
    (line) =>
      line.length <= 120 &&
      !NOT_THE_PRICE.test(line) &&
      (priceFromText(line) !== null || NO_FIGURE.test(line)),
  );
  const priceText = data.price ? `$${data.price.toLocaleString('en-AU')}` : (priceLine ?? '');
  const heading = /[\d,]/.test(clip.heading) ? clip.heading : '';
  const fromTitle = (clip.meta['og:title'] || clip.title).split(/ [|–-] /)[0]!;
  const described = section(
    lines,
    /^(property description|description|about this (property|home))$/i,
    false,
  )
    .join('\n')
    .trim();

  return {
    url: clip.url.split('#')[0]!.slice(0, MOST.url),
    address: (data.address || heading || fromTitle || clip.heading).trim().slice(0, MOST.address),
    priceText: priceText.slice(0, MOST.priceText),
    priceCents: priceFromText(priceText),
    bedrooms: data.bedrooms ?? roomCount(everything, ROOMS.bedrooms),
    bathrooms: data.bathrooms ?? roomCount(everything, ROOMS.bathrooms),
    carSpaces: roomCount(everything, ROOMS.carSpaces),
    landSizeM2: data.landSizeM2 ?? landSize(labels, clip.text),
    propertyType:
      data.propertyType ||
      (TYPES.find((type) => new RegExp(`\\b${type}\\b`, 'i').test(titles)) ?? ''),
    description: (
      data.description ||
      described ||
      clip.meta['og:description'] ||
      clip.meta.description ||
      ''
    ).slice(0, MOST.description),
    features: section(lines, /^(property )?features$/i, true)
      .filter((line) => line && line.length <= 80)
      .slice(0, MOST.features),
    photos: [...new Set([...data.images, clip.meta['og:image'] ?? '', ...clip.images])]
      .filter((src) => src.startsWith('https://') && src.length <= MOST.url)
      .slice(0, MOST.photos),
    agent: data.agent.slice(0, MOST.agent),
    inspections: lines
      .filter((line) => /(open home|inspection|auction)/i.test(line) && /\d/.test(line))
      .slice(0, 3)
      .join('; ')
      .slice(0, MOST.inspections),
    pageText: clip.text.slice(0, MOST.pageText),
  };
}
