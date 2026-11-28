/**
 * Turning what the browser button gathered from a page into a listing. Sites differ, so this
 * goes by what they commonly do: structured data (schema.org), then labels, headings and
 * wording. What it gets wrong or misses is corrected on the form before saving.
 *
 * Everything here comes from someone else's page: it is only ever read as text.
 */
import { priceFromText, type BodyCorpPeriod } from '@hha/shared';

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
    description: first((n) => (/Breadcrumb|Event/.test(typeOf(n)) ? null : asText(n.description))),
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
    `(?<![\\d.])(\\d{1,2})[ \\t]*${word}\\b`,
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
    new RegExp(`${AREA}[ \\t]*(?:land|lot\\b)`, 'i').exec(all) ??
    // Unlabelled areas in the text are as often the floor as the land.
    new RegExp(`${AREA}(?![ \\t]*(?:building|floor|internal))`, 'i').exec(labels);
  if (!match) return null;
  const amount = Number(match[1]!.replace(/,/g, ''));
  return Math.round(/^h/i.test(match[2]!) ? amount * 10_000 : amount);
}

const NOT_THE_PRICE = /body ?corp|strata|per week|weekly|repayment|a month|per month|deposit|rent/i;
const NO_FIGURE = /^(auction|contact (the )?agent|expressions of interest|price on application)\b/i;
const NEXT_SECTION =
  /^((property |key )?features$|(view all|property timeline|inspections?|inspection times|open homes?|mortgage|similar|nearby|schools|agent|contact|show less|read less|read more)\b)/i;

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

const TYPES = ['Townhouse', 'Apartment', 'Unit', 'Villa', 'Duplex', 'Acreage', 'House', 'Land'];
const typeIn = (words: string) =>
  TYPES.find((type) => new RegExp(`\\b${type}\\b`, 'i').test(words)) ?? '';

/**
 * The summary some sites put above the price, one item a line: rooms, then the floor and land
 * areas, then the type. A lone area could be either, so it says nothing about the land.
 */
function summary(words: string[]) {
  const at = words.findIndex(
    (word, i) =>
      /^beds?$/i.test(word) &&
      /^baths?$/i.test(words[i + 2] ?? '') &&
      /^parking$/i.test(words[i + 4] ?? ''),
  );
  if (at < 1) return null;
  const count = (i: number) => (/^\d{1,2}$/.test(words[i] ?? '') ? Number(words[i]) : null);
  const areas: string[] = [];
  let next = at + 5;
  while (new RegExp(`^${AREA}$`, 'i').test(words[next] ?? '')) areas.push(words[next++]!);
  const type = words[next] ?? '';
  return {
    bedrooms: count(at - 1),
    bathrooms: count(at + 1),
    carSpaces: count(at + 3),
    landSizeM2: areas.length === 2 ? landSize(areas[1]!, '') : null,
    propertyType: type.length <= 40 && typeIn(type) ? type : '',
  };
}

/** Markup that a page left in its own description. */
const plain = (words: string) =>
  words
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .trim();

/** The text that "Read more" belongs to: what follows the highlights or the features. */
function readMore(lines: string[]): string[] {
  const end = lines.findIndex((line) => /^read more$/i.test(line));
  if (end < 0) return [];
  const above = lines.slice(0, end);
  let start = above.findLastIndex((line) => /^(was this helpful\?|view all features)$/i.test(line));
  if (start >= 0) return above.slice(start + 1);
  // With no button in between, the headline is the last line before the features' blank line.
  const features = above.findIndex((line) => /^features$/i.test(line));
  start = features < 0 ? -1 : above.indexOf('', features + 1) - 1;
  return start > features ? above.slice(start) : [];
}

const FEATURES = /^((property |key )?features)$/i;
/** What ends a list that is spread out with blank lines. */
const LIST_END = /^(nbn\b|nbn®|government planning overlays|show \d+ more)/i;

function featureList(lines: string[]): string[] {
  const end = lines.findIndex((line) => LIST_END.test(line));
  const start = end < 0 ? -1 : lines.slice(0, end).findLastIndex((line) => FEATURES.test(line));
  const found = start < 0 ? section(lines, FEATURES, true) : lines.slice(start + 1, end);
  return found.filter((line) => line && line.length <= 80 && !/^last updated\b/i.test(line));
}

const MONTH =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b';
const DAY = new RegExp(`^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]* \\d{1,2} ${MONTH}$`, 'i');
const TIME = /^(from )?\d{1,2}([:.]\d\d)?\s*([ap]m)?(\s*[-–]\s*\d{1,2}([:.]\d\d)?)?\s*[ap]m$/i;
const WHEN = new RegExp(`\\d{1,2}([:.]\\d\\d)? ?[ap]m\\b|\\d{1,2} ${MONTH}\\b`, 'i');

function inspectionTimes(words: string[]): string {
  const booked = words.flatMap((word, i) => {
    const time = words[i + 1] ?? '';
    if (!DAY.test(word) || !TIME.test(time)) return [];
    const auction = [words[i - 1], words[i - 2]].includes('Auction') ? 'Auction ' : '';
    return [`${auction}${word} ${time}`];
  });
  const mentioned = words.filter(
    (word) => /(open home|inspection|auction)/i.test(word) && WHEN.test(word),
  );
  return [...new Set(booked.length ? booked : mentioned)].slice(0, 3).join('; ');
}

/** The person and the agency, from the wording around the enquiry form or the listing record. */
function agentIn(words: string[]): string {
  const after = (pattern: RegExp) => words.map((w) => pattern.exec(w)?.[1]).find(Boolean) ?? '';
  const asked = after(/^what would you like to ask (.+)\?$/i);
  const listed = words.findIndex((word) => /^listed .+ by .+/i.test(word));
  const reported = words.indexOf('Report listing');
  const person =
    (/^the agents?$/i.test(asked) ? '' : asked) ||
    (listed > 1 ? words[listed - 2]! : '') ||
    (reported >= 0 ? (words[reported + 1] ?? '') : '');
  const agency = after(/^more properties from (.+)$/i) || after(/^listed .+ by (.+)$/i);
  return [person, agency].filter(Boolean).join(', ');
}

const BODY_CORP =
  /body[ -]?corp(orate)?|strata (fees?|lev(y|ies))|owners['’]? ?corporation|(admin(istration)?|sinking) fund/i;
const DOLLARS = /\$ ?(\d[\d,]*(\.\d{1,2})?)/;
/** Tried in order: "half yearly" has to be seen before "yearly". */
const CHARGED: [RegExp, BodyCorpPeriod][] = [
  [/fortnight|\bp\.?f\b/i, 'fortnightly'],
  [/week|\bp\.?w\b|\/ ?wk/i, 'weekly'],
  [/month|\bp\.?c?\.?m\b/i, 'monthly'],
  [/quarter|\bqtr|\bp\.?q\b/i, 'quarterly'],
  [/half[ -]?year|(six|6) months|bi-?annual/i, 'half_yearly'],
  [/annum|annual|year|\bp\.?a\b|\/ ?yr/i, 'yearly'],
];
// "Six months" is not monthly.
CHARGED.unshift(CHARGED.splice(4, 1)[0]!);

/** The fee, if the words give both an amount and how often it is charged. */
function feeIn(words: string) {
  const from = words.search(BODY_CORP);
  // The amount after the words "body corp", else one written before them.
  const after = DOLLARS.exec(words.slice(from));
  const found = after ?? DOLLARS.exec(words);
  if (!found || /\bno body/i.test(words)) return null;
  const at = (after ? from : 0) + found.index;
  const end = at + found[0].length;
  const periodIn = (part: string) => CHARGED.find(([pattern]) => pattern.test(part))?.[1];
  const period =
    periodIn(words.slice(end, end + 25)) ?? periodIn(words.slice(Math.max(from, 0), at));
  if (!period) return null;
  return { cents: Math.round(Number(found[1]!.replace(/,/g, '')) * 100), period };
}

function bodyCorp(words: string[]) {
  const mentions = words.flatMap((line, i) => {
    if (!BODY_CORP.test(line)) return [];
    // A long paragraph: only the sentence that says it.
    const said =
      line.length <= 200
        ? line
        : (line.split(/(?<=[.!?])\s+(?=[A-Z])/).find((s) => BODY_CORP.test(s)) ?? line);
    // An amount set on the line under its label.
    const below = words[i + 1] ?? '';
    return [!DOLLARS.test(said) && /^(approx\.? )?\$/i.test(below) ? `${said} ${below}` : said];
  });
  const fee = mentions.map(feeIn).find(Boolean);
  return {
    bodyCorpCents: fee?.cents ?? null,
    bodyCorpPeriod: fee?.period ?? ('quarterly' as BodyCorpPeriod),
    bodyCorpText: [...new Set(mentions)].slice(0, 3).join('; ').slice(0, 500),
  };
}

export function extractListing(clip: Clip) {
  const data = fromData(clip.data);
  const lines = clip.text.split('\n').map((line) => line.trim());
  const words = lines.filter(Boolean);
  const top = summary(words);
  // Labels that begin with a street address describe other homes on the page.
  const ownLabels = clip.labels.filter((label) => !/^\d+[\w/-]* [^.]*,/.test(label));
  const labels = ownLabels.join('\n');
  const rooms = (word: string) => roomCount(labels, word) ?? roomCount(clip.text, word);
  const titles = [clip.meta['og:title'] ?? '', clip.title, clip.heading].join(' ');

  // A property-records page states the asking price in a sentence, beside its own estimate.
  const asking = /listed for sale at (\$[\d,]+)/i.exec(clip.text)?.[1];
  const priceLine = words.includes('Estimated value')
    ? ''
    : words.find(
        (line) =>
          line.length <= 120 &&
          !NOT_THE_PRICE.test(line) &&
          (priceFromText(line) !== null || NO_FIGURE.test(line)),
      );
  const priceText = data.price
    ? `$${data.price.toLocaleString('en-AU')}`
    : (asking ?? priceLine ?? '');
  const oneLine = clip.heading.split(/\s*\n\s*/).join(', ');
  const heading = /[\d,]/.test(oneLine) ? oneLine : '';
  const fromTitle = (clip.meta['og:title'] || clip.title).split(/ [|–-] /)[0]!;
  const headed = section(
    lines,
    /^(property description|description|about (this|the) (property|home))$/i,
    false,
  );
  const body = readMore(lines);
  const described = (headed.length ? headed : body).join('\n').trim();
  // A headline sitting right under the features is not one of them.
  const features = featureList(lines);
  const headline = features.indexOf(body[0] ?? '');
  // "House with 3 bedrooms …": the first label is about this home.
  const labelled = /^(.+?)\s+with\b.*\b(bed|bath)/i.exec(ownLabels[0] ?? '')?.[1] ?? '';

  return {
    url: clip.url.split('#')[0]!.slice(0, MOST.url),
    address: (data.address || heading || fromTitle || oneLine).trim().slice(0, MOST.address),
    priceText: priceText.slice(0, MOST.priceText),
    priceCents: priceFromText(priceText),
    bedrooms: data.bedrooms ?? top?.bedrooms ?? rooms(ROOMS.bedrooms),
    bathrooms: data.bathrooms ?? top?.bathrooms ?? rooms(ROOMS.bathrooms),
    carSpaces: top?.carSpaces ?? rooms(ROOMS.carSpaces),
    landSizeM2: data.landSizeM2 ?? (top ? top.landSizeM2 : landSize(labels, clip.text)),
    propertyType: (
      data.propertyType ||
      top?.propertyType ||
      /^Type:[ \t]*(.+)$/m.exec(clip.text)?.[1]?.trim() ||
      (/^other$/i.test(labelled) ? '' : labelled) ||
      typeIn(titles)
    ).slice(0, MOST.propertyType),
    description: plain(
      described || data.description || clip.meta['og:description'] || clip.meta.description || '',
    ).slice(0, MOST.description),
    features: (headline < 0 ? features : features.slice(0, headline)).slice(0, MOST.features),
    photos: [...new Set([...data.images, clip.meta['og:image'] ?? '', ...clip.images])]
      .filter((src) => src.startsWith('https://') && src.length <= MOST.url)
      .slice(0, MOST.photos),
    agent: (data.agent || agentIn(words)).slice(0, MOST.agent),
    inspections: inspectionTimes(words).slice(0, MOST.inspections),
    ...bodyCorp(words),
    pageText: clip.text.slice(0, MOST.pageText),
  };
}
