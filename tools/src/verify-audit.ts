// The standalone command: node verify-audit.mjs <download> [--previous <older download>]
import { readFile } from 'node:fs/promises';
import { runVerifyCli } from '../../packages/shared/src/verify-export.js';

process.exitCode = await runVerifyCli(process.argv.slice(2), {
  readFile: (path) => readFile(path, 'utf8'),
  out: (line) => console.log(line),
});
