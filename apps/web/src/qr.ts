/**
 * A QR code as an SVG path, drawn in the browser so the two-factor secret goes nowhere else.
 */
import qrcode from 'qrcode-generator';

/** Blank squares a scanner needs around the code. */
const QUIET = 4;

export function qrDrawing(text: string): { size: number; path: string } {
  // Version chosen to fit; "M" survives a little glare or dirt on the screen.
  const code = qrcode(0, 'M');
  code.addData(text);
  code.make();
  const modules = code.getModuleCount();
  let path = '';
  for (let row = 0; row < modules; row += 1) {
    for (let col = 0; col < modules; col += 1) {
      if (code.isDark(row, col)) path += `M${col + QUIET} ${row + QUIET}h1v1h-1z`;
    }
  }
  return { size: modules + QUIET * 2, path };
}
