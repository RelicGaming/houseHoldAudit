/** Finds the built offline verifier, in the runtime image or in a repository checkout. */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function readVerifierPage(): Promise<string> {
  const here = dirname(fileURLToPath(import.meta.url));
  const file = [
    '../tools', // image: /app/dist → /app/tools
    '../../../tools', // checkout, bundled: apps/server/dist
    '../../../../tools', // checkout, source: apps/server/src/audit
  ]
    .map((dir) => resolve(here, dir, 'audit-verifier.html'))
    .find((path) => existsSync(path));
  if (!file) throw new Error('audit-verifier.html is missing; run npm run build:verifiers');
  return readFile(file, 'utf8');
}
