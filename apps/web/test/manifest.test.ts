/** What a phone needs to put the app on its home screen. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const file = (path: string) => new URL(`../${path}`, import.meta.url);
const manifest = () =>
  JSON.parse(readFileSync(file('public/manifest.webmanifest'), 'utf8')) as {
    name: string;
    short_name: string;
    start_url: string;
    display: string;
    icons: { src: string; sizes: string; type: string; purpose?: string }[];
  };

/** Width and height from a PNG's header. */
function pngSize(path: string): string {
  const png = readFileSync(file(`public${path}`));
  expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
  return `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`;
}

describe('installing the app', () => {
  it('opens on its own, at the home screen', () => {
    expect(manifest()).toMatchObject({
      name: 'Rooftree',
      short_name: 'Rooftree',
      start_url: '/',
      display: 'standalone',
    });
  });

  it('is called Rooftree on the page and coloured to match', () => {
    const page = readFileSync(file('index.html'), 'utf8');
    expect(page).toContain('<title>Rooftree</title>');
    expect(page).toContain('<meta name="theme-color" content="#2f5d46" />');
    expect(manifest()).toMatchObject({ theme_color: '#2f5d46', background_color: '#2f5d46' });
  });

  it('has the icon sizes phones ask for, each the size it says', () => {
    const icons = manifest().icons;
    expect(icons.map((i) => `${i.sizes} ${i.purpose ?? 'any'}`)).toEqual([
      '192x192 any',
      '512x512 any',
      '512x512 maskable',
    ]);
    for (const icon of icons) {
      expect(icon.type).toBe('image/png');
      expect(pngSize(icon.src)).toBe(icon.sizes);
    }
  });

  it('is linked from the page, with an icon for iPhones', () => {
    const page = readFileSync(file('index.html'), 'utf8');
    expect(page).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(page).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />');
    expect(pngSize('/apple-touch-icon.png')).toBe('180x180');
  });
});
