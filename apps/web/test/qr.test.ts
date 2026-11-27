import qrcode from 'qrcode-generator';
import { describe, expect, it } from 'vitest';
import { qrDrawing } from '../src/qr.js';

const uri =
  'otpauth://totp/House%20Hold%20Audit:alex?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=House+Hold+Audit';

/** The dark squares a drawing paints, as "x,y". */
const dark = (path: string) =>
  new Set([...path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map((m) => `${m[1]},${m[2]}`));

describe('the two-factor QR code', () => {
  const { size, path } = qrDrawing(uri);
  const squares = dark(path);
  const quiet = 4;
  const modules = size - quiet * 2;

  it('is a QR grid with the four-square margin scanners need', () => {
    expect((modules - 21) % 4).toBe(0);
    for (const square of squares) {
      for (const n of square.split(',').map(Number)) {
        expect(n).toBeGreaterThanOrEqual(quiet);
        expect(n).toBeLessThan(size - quiet);
      }
    }
  });

  it.each([
    ['top left', 0, 0],
    ['top right', -7, 0],
    ['bottom left', 0, -7],
  ])('has the finder pattern at the %s', (_label, dx, dy) => {
    const at = (offset: number) => quiet + (offset < 0 ? modules + offset : offset);
    for (let x = 0; x < 7; x += 1) {
      for (let y = 0; y < 7; y += 1) {
        const ring = Math.max(Math.abs(x - 3), Math.abs(y - 3));
        expect(squares.has(`${at(dx) + x},${at(dy) + y}`)).toBe(ring !== 2);
      }
    }
  });

  it('paints exactly the squares the library says hold this address', () => {
    const expected = qrcode(0, 'M');
    expected.addData(uri);
    expected.make();
    expect(modules).toBe(expected.getModuleCount());
    for (let row = 0; row < modules; row += 1) {
      for (let col = 0; col < modules; col += 1) {
        expect(squares.has(`${col + quiet},${row + quiet}`)).toBe(expected.isDark(row, col));
      }
    }
  });
});
