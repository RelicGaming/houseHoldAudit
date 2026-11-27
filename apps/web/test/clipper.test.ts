/** The browser button, run for real against a stand-in page. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bookmarklet, clipFromHash } from '../src/import-logic.js';

const source = readFileSync(new URL('../src/clipper.js', import.meta.url), 'utf8');

function run(blockPopups = false) {
  const element = (attributes: Record<string, string>, extra: object = {}) => ({
    getAttribute: (name: string) => attributes[name] ?? null,
    ...extra,
  });
  const matches: Record<string, object[]> = {
    'meta[property], meta[name]': [
      element({ property: 'og:title', content: 'House for sale' }),
      element({ name: 'description', content: 'Nice' }),
    ],
    'script[type="application/ld+json"]': [element({}, { textContent: '{"@type":"House"}' })],
    '[aria-label]': [
      element({ 'aria-label': '3 bedrooms' }),
      element({ 'aria-label': 'Close menu' }),
    ],
    img: [
      element({}, { currentSrc: 'https://i.example/big.jpg', naturalWidth: 1200 }),
      element({}, { currentSrc: 'https://i.example/icon.png', naturalWidth: 32 }),
    ],
  };
  const document = {
    title: 'A page',
    body: { innerText: 'All the words' },
    querySelector: (selector: string) =>
      selector === 'h1' ? { innerText: ' 12 Wattle St ' } : null,
    querySelectorAll: (selector: string) => matches[selector] ?? [],
  };
  const went: { opened?: string; assigned?: string } = {};
  const window = {
    open: (url: string) => {
      if (blockPopups) return null;
      went.opened = url;
      return { opener: window };
    },
  };
  const location = {
    href: 'https://listings.example/1',
    assign: (url: string) => (went.assigned = url),
  };
  // A browser percent-decodes a javascript: address before running it.
  const code = decodeURIComponent(bookmarklet(source, 'https://roof.example').slice(11));
  new Function('document', 'window', 'location', code)(document, window, location);
  return went;
}

describe('the Save to Rooftree button', () => {
  it('opens Rooftree with what is on the page', () => {
    const { opened } = run();
    expect(opened).toMatch(/^https:\/\/roof\.example\/listings\/import#page=/);
    expect(clipFromHash(opened!.slice(opened!.indexOf('#')))).toEqual({
      url: 'https://listings.example/1',
      title: 'A page',
      heading: '12 Wattle St',
      meta: { 'og:title': 'House for sale', description: 'Nice' },
      data: ['{"@type":"House"}'],
      labels: ['3 bedrooms'],
      images: ['https://i.example/big.jpg'],
      text: 'All the words',
    });
  });

  it('uses the same tab when a new one is blocked', () => {
    expect(run(true).assigned).toMatch(/\/listings\/import#page=/);
  });

  it('is a javascript: bookmark on one line', () => {
    const link = bookmarklet(source, 'https://roof.example');
    expect(link.startsWith('javascript:')).toBe(true);
    expect(link).not.toContain('\n');
  });
});
