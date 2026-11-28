/**
 * Runs axe-core on every screen of a running app, in light and dark, at phone and desktop
 * width. For a development copy with demo data, never the real one: it signs in as whoever
 * you give it and opens panels.
 *
 *   A11Y_URL=http://localhost:8080 A11Y_USER=alex A11Y_PASSWORD=… node tools/a11y-check.mjs
 *
 * Needs Google Chrome (or set CHROME). Use an admin so the admin screen is checked too.
 * Exits 1 if anything is reported.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { A11Y_URL: base = 'http://localhost:8080', A11Y_USER, A11Y_PASSWORD } = process.env;
if (!A11Y_USER || !A11Y_PASSWORD) {
  console.error('Set A11Y_USER and A11Y_PASSWORD to a demo login.');
  process.exit(2);
}

const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const SCREENS = [
  '/',
  '/bills',
  '/projects',
  '/projects/:first',
  '/money',
  '/mortgage',
  '/listings',
  '/listings/import',
  '/listings/:listing',
  '/contributions',
  '/notifications',
  '/more',
  '/add',
  '/audit',
  '/settings',
  '/admin',
];
const SIZES = { phone: [375, 812], desktop: [1280, 900] };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const profile = mkdtempSync(join(tmpdir(), 'hha-a11y-'));
const port = 9400 + (process.pid % 500);
const chrome = spawn(
  process.env.CHROME ?? 'google-chrome',
  [
    '--headless=new',
    '--disable-gpu',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    'about:blank',
  ],
  { stdio: 'ignore' },
);

async function connect() {
  for (let i = 0; i < 50; i++) {
    await sleep(200);
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = targets.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      // Not listening yet.
    }
  }
  throw new Error('Chrome did not start.');
}

const found = new Map();
try {
  const ws = new WebSocket(await connect());
  await new Promise((resolve) => (ws.onopen = resolve));
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (message) => {
    const data = JSON.parse(message.data);
    if (data.id) waiting.get(data.id)(data);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      waiting.set(++id, (data) =>
        data.error ? reject(new Error(data.error.message)) : resolve(data.result),
      );
      ws.send(JSON.stringify({ id, method, params }));
    });
  const run = async (expression) => {
    const out = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception.description);
    return out.result.value;
  };
  const open = async (path) => {
    await send('Page.navigate', { url: new URL(path, base).href });
    await sleep(1200);
  };
  const check = async (where) => {
    await run(`${axe}; 0`);
    const violations = await run(`axe.run(document, {
        runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'],
      }).then((r) => r.violations.map((v) => ({
        rule: v.id, help: v.help,
        nodes: v.nodes.map((n) => ({ at: n.target.join(' '), why: n.any[0]?.message ?? '' })),
      })))`);
    for (const v of violations) {
      const entry = found.get(v.rule) ?? { help: v.help, where: new Set(), nodes: new Map() };
      entry.where.add(where);
      // One example for each distinct reason (for contrast, each pair of colours).
      for (const { at, why } of v.nodes) if (!entry.nodes.has(why)) entry.nodes.set(why, at);
      found.set(v.rule, entry);
    }
  };

  await send('Page.enable');
  // axe is added to the page by hand, which the app's content security policy would stop.
  await send('Page.setBypassCSP', { enabled: true });

  for (const scheme of ['light', 'dark']) {
    await send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: scheme }],
    });
    for (const [size, [width, height]] of Object.entries(SIZES)) {
      await send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: size === 'phone',
      });
      await open('/');
      await run(`fetch('/api/v1/auth/logout', { method: 'POST' }).then(() => 0)`);
      await open('/');
      await check(`sign-in ${scheme} ${size}`);
      const status = await run(`fetch('/api/v1/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: ${JSON.stringify(JSON.stringify({ username: A11Y_USER, password: A11Y_PASSWORD }))},
        }).then((r) => r.status)`);
      if (status !== 200) throw new Error(`Signing in answered HTTP ${status}.`);
      const first = await run(
        `fetch('/api/v1/projects').then((r) => r.json()).then((d) => d.projects[0]?.id)`,
      );
      const listing = await run(
        `fetch('/api/v1/listings').then((r) => r.json()).then((d) => d.listings.at(-1)?.id)`,
      );
      const ids = { ':first': first, ':listing': listing };
      for (const screen of SCREENS) {
        const [placeholder, value] = Object.entries(ids).find(([p]) => screen.includes(p)) ?? [];
        if (placeholder && !value) continue;
        await open(placeholder ? screen.replace(placeholder, value) : screen);
        await check(`${screen} ${scheme} ${size}`);
        // The panels a row opens: notes, history and corrections.
        const opened = await run(`(() => {
          const buttons = [...document.querySelectorAll('main li button')]
            .filter((b) => /^(Notes|History|Correct|Pay)\\b/.test(b.textContent));
          const seen = new Set();
          for (const b of buttons) {
            const label = b.textContent.split(' ')[0];
            if (!seen.has(label)) { seen.add(label); b.click(); }
          }
          return seen.size;
        })()`);
        if (opened) {
          await sleep(800);
          await check(`${screen} (panels) ${scheme} ${size}`);
        }
      }
    }
  }
  ws.close();
} finally {
  chrome.kill();
  await sleep(300);
  rmSync(profile, { recursive: true, force: true });
}

for (const [rule, { help, where, nodes }] of found) {
  console.log(`\n${rule}: ${help}`);
  console.log(`  on ${where.size} views, e.g. ${[...where].slice(0, 4).join('; ')}`);
  for (const [why, at] of [...nodes].slice(0, 12)) console.log(`    ${at}\n      ${why}`);
}
console.log(found.size ? `\n${found.size} rules reported.` : 'No violations reported.');
process.exit(found.size ? 1 : 0);
