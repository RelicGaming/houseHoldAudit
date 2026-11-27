import { execFile } from 'node:child_process';
import { createHash, webcrypto } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createContext, runInContext } from 'node:vm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXPORT_FORMAT } from '@hha/shared';
import { buildVerifiers } from '../../../tools/build.mjs';
import vectors from '../../../packages/shared/test/audit-vectors.json' with { type: 'json' };

const toolsDir = fileURLToPath(new URL('../../../tools/', import.meta.url));
const committed = (name: string) => readFileSync(join(toolsDir, name), 'utf8');
const run = promisify(execFile);

/** The published test vectors as a download: unrelated entries, so a filtered one. */
function vectorDownload(edit: (canonical: string) => string = (c) => c) {
  const events = vectors.vectors.map((v) => ({
    ...v.payload,
    canonical: edit(v.canonical),
    entry_hash: v.entry_hash,
  }));
  const last = events.at(-1)!;
  return JSON.stringify({
    format: EXPORT_FORMAT,
    complete_chain: false,
    head: { seq: last.seq, entry_hash: last.entry_hash },
    events,
  });
}

describe('the shipped verifiers', () => {
  it.each([
    ['verify-audit.mjs', 'cli'],
    ['audit-verifier.html', 'page'],
  ] as const)(
    '%s is what the current source builds (npm run build:verifiers)',
    async (name, key) => {
      expect(committed(name)).toBe((await buildVerifiers())[key]);
    },
  );

  describe('verify-audit.mjs, run with plain node', () => {
    let dir: string;
    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), 'hha-verify-'));
      writeFileSync(join(dir, 'good.json'), vectorDownload());
      writeFileSync(
        join(dir, 'bad.json'),
        vectorDownload((c) => c.replace('sam', 'pat')),
      );
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    const cli = (file: string) =>
      run('node', [join(toolsDir, 'verify-audit.mjs'), join(dir, file)], { cwd: dir });

    it('accepts the published test vectors', async () => {
      expect((await cli('good.json')).stdout).toMatch(/^OK: 2 entries/);
    });

    it('exits 1 when an entry was altered', async () => {
      await expect(cli('bad.json')).rejects.toMatchObject({ code: 1 });
    });

    it('imports nothing but Node itself', () => {
      const imports = [
        ...committed('verify-audit.mjs').matchAll(/^import .* from ["'](.+)["'];/gm),
      ];
      expect(imports.length).toBeGreaterThan(0);
      expect(imports.every((m) => m[1]!.startsWith('node:'))).toBe(true);
    });
  });

  describe('audit-verifier.html', () => {
    const html = committed('audit-verifier.html');
    const between = (tag: string) => html.split(`<${tag}>`)[1]!.split(`</${tag}>`)[0]!;

    /** Runs the page's own script, without a page. */
    const check = (texts: string[]) => {
      const context = createContext({ TextEncoder, crypto: webcrypto });
      runInContext(between('script'), context);
      return (
        context as { hhaCheck: (t: string[]) => Promise<{ ok: boolean; lines: string[] }> }
      ).hhaCheck(texts);
    };

    it('accepts the published test vectors and spots an altered one', async () => {
      expect(await check([vectorDownload()])).toMatchObject({ ok: true });
      expect(await check([vectorDownload((c) => c.replace('sam', 'pat'))])).toMatchObject({
        ok: false,
      });
    });

    it('says so when the browser will not let it hash anything', async () => {
      const context = createContext({ TextEncoder, crypto: {} });
      runInContext(between('script'), context);
      const { hhaCheck } = context as {
        hhaCheck: (t: string[]) => Promise<{ ok: boolean; lines: string[] }>;
      };
      const result = await hhaCheck([vectorDownload()]);
      expect(result.ok).toBe(false);
      expect(result.lines.join()).toMatch(/save this page .* open the saved file/i);
    });

    it('cannot load or send anything', () => {
      const hash = (text: string) =>
        `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
      expect(html).toContain(
        `content="default-src 'none'; script-src ${hash(between('script'))}; style-src ${hash(between('style'))}"`,
      );
      expect(html).not.toMatch(/<link|<img|<iframe| src=|@import|url\(/);
      expect(between('script')).not.toMatch(/fetch\(|XMLHttpRequest|WebSocket|sendBeacon/);
    });
  });
});
