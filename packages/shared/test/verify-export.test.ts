import { describe, expect, it } from 'vitest';
import {
  auditCsv,
  GENESIS_HASH,
  hashAuditPayload,
  reportLines,
  runVerifyCli,
  verifyExportText,
  type AuditExport,
  type AuditPayload,
  type ExportedAuditEvent,
  type JsonValue,
} from '../src/index.js';

type Spec = { actor?: string; action?: string; after?: { [key: string]: JsonValue } | null };

/** A chain built the way the server builds it. */
async function chain(specs: Spec[], from: ExportedAuditEvent[] = []) {
  const events = [...from];
  for (const spec of specs) {
    const seq = events.length + 1;
    const payload: AuditPayload = {
      v: 1,
      seq,
      occurred_at: new Date(Date.UTC(2026, 10, 27, 0, 0, seq)).toISOString(),
      actor: { id: null, username: spec.actor ?? 'system' },
      entity: { type: 'household', id: 'h' },
      scope: null,
      action: spec.action ?? 'household.settings_changed',
      summary: `entry ${seq}`,
      diff: { before: null, after: spec.after ?? null },
      meta: null,
      prev_hash: events.at(-1)?.entry_hash ?? GENESIS_HASH,
    };
    events.push({ ...payload, ...(await hashAuditPayload(payload)) });
  }
  return events;
}

const download = (filter: JsonValue = null): Spec => ({
  action: 'audit.exported',
  after: { filter },
});

function jsonFile(events: ExportedAuditEvent[], extra: Partial<AuditExport> = {}) {
  const last = events.at(-1)!;
  const file: AuditExport = {
    format: 'householdaudit.audit-export',
    format_version: 1,
    hash_algorithm: 'SHA-256',
    canonicalization: 'RFC8785-JCS',
    household: { id: 'h', name: 'Our place' },
    exported_at: last.occurred_at,
    exported_by: 'sam',
    range: { from_seq: events[0]!.seq, to_seq: last.seq },
    complete_chain: true,
    filter: null,
    head: { seq: last.seq, entry_hash: last.entry_hash },
    server_check: { ok: true, checked_at: last.occurred_at },
    events,
    ...extra,
  };
  return JSON.stringify(file);
}
const csvFile = (events: ExportedAuditEvent[]) => auditCsv(events, 'Australia/Brisbane');

const history = () => chain([{}, { actor: 'sam' }, {}, { actor: 'sam' }, download()]);
const codes = (r: { problems: { code: string }[] }) => r.problems.map((p) => p.code);

describe.each([
  ['JSON', jsonFile],
  ['CSV', csvFile],
])('checking a %s download', (_name, file) => {
  it('passes an untouched whole history', async () => {
    const report = await verifyExportText(file(await history()));
    expect(report).toMatchObject({ ok: true, checked: 5, complete: true, head: { seq: 5 } });
    expect(report.problems).toEqual([]);
  });

  it('catches an entry removed from the middle', async () => {
    const events = await history();
    events.splice(2, 1);
    const report = await verifyExportText(file(events));
    expect(report.ok).toBe(false);
    expect(codes(report)).toContain('gap');
  });

  it('catches an edited entry', async () => {
    const events = await history();
    events[1] = { ...events[1]!, summary: 'something nicer' };
    const report = await verifyExportText(file(events));
    expect(report.problems).toContainEqual(
      expect.objectContaining({ seq: 2, code: 'canonical_mismatch' }),
    );
  });
});

describe('a filtered download', () => {
  const filtered = async () => {
    const events = await chain([{}, { actor: 'sam' }, {}, { actor: 'sam' }]);
    const all = await chain([download({ actor: 'sam' })], events);
    return [all[1]!, all[3]!, all[4]!];
  };

  it.each([
    ['JSON', (e: ExportedAuditEvent[]) => jsonFile(e, { complete_chain: false })],
    ['CSV', csvFile],
  ])('checks each entry but says completeness is unproven (%s)', async (_name, file) => {
    const report = await verifyExportText(file(await filtered()));
    expect(report).toMatchObject({ ok: true, complete: false, checked: 3 });
    expect(report.warnings.join()).toMatch(/filtered/i);
  });
});

describe('spreadsheet columns', () => {
  it('must agree with the canonical text behind them', async () => {
    const text = csvFile(await history()).replace('entry 2,', 'entry two,');
    const report = await verifyExportText(text);
    expect(report.problems).toContainEqual(
      expect.objectContaining({ seq: 2, code: 'canonical_mismatch' }),
    );
  });

  it('warns when the file does not end with its own download record', async () => {
    const events = await history();
    const report = await verifyExportText(csvFile(events.slice(0, -1)));
    expect(report.ok).toBe(true);
    expect(report.warnings.join()).toMatch(/newest entries/i);
  });
});

describe('comparing with an older download', () => {
  it('passes when history only grew', async () => {
    const old = await history();
    const grown = await chain([{}, download()], old);
    const report = await verifyExportText(jsonFile(grown), { previous: csvFile(old) });
    expect(report).toMatchObject({ ok: true, previous: { ok: true } });
  });

  it('fails when history was rewritten consistently', async () => {
    const old = await history();
    const rewritten = await chain([{}, { actor: 'mallory' }, {}, {}, {}, download()]);
    expect((await verifyExportText(jsonFile(rewritten))).ok).toBe(true);
    const report = await verifyExportText(jsonFile(rewritten), { previous: jsonFile(old) });
    expect(report).toMatchObject({ ok: false, previous: { code: 'previous_head_changed' } });
  });

  it('fails when history was rolled back', async () => {
    const old = await history();
    const report = await verifyExportText(jsonFile(old.slice(0, 3)), { previous: jsonFile(old) });
    expect(report).toMatchObject({ ok: false, previous: { code: 'previous_head_missing' } });
  });
});

describe('files that are not downloads', () => {
  it.each(['', 'hello', '{"format":"other"}', 'a,b\n1,2\n'])('refuses %j', async (text) => {
    await expect(verifyExportText(text)).rejects.toThrow(/not an audit download/);
  });
});

describe('the report in words', () => {
  it('says what passed', async () => {
    const lines = reportLines(await verifyExportText(jsonFile(await history()))).join('\n');
    expect(lines).toContain('OK');
    expect(lines).toContain('5 entries');
    expect(lines).toContain('Chain head #5');
  });

  it('says which entry failed', async () => {
    const events = await history();
    events[1] = { ...events[1]!, summary: 'x' };
    const lines = reportLines(await verifyExportText(jsonFile(events))).join('\n');
    expect(lines).toContain('FAILED');
    expect(lines).toContain('#2');
  });
});

describe('the command line', () => {
  const run = async (args: string[], files: Record<string, string> = {}) => {
    const out: string[] = [];
    const code = await runVerifyCli(args, {
      readFile: async (path) => {
        if (!(path in files)) throw new Error(`no such file: ${path}`);
        return files[path]!;
      },
      out: (line) => out.push(line),
    });
    return { code, text: out.join('\n') };
  };

  it('exits 0 for a good file and 1 for a bad one', async () => {
    const good = await history();
    expect((await run(['a.json'], { 'a.json': jsonFile(good) })).code).toBe(0);
    const bad = [good[0]!, ...good.slice(2)];
    expect((await run(['a.json'], { 'a.json': jsonFile(bad) })).code).toBe(1);
  });

  it('compares with --previous', async () => {
    const old = await history();
    const result = await run(['new.json', '--previous', 'old.json'], {
      'new.json': jsonFile(old.slice(0, 2)),
      'old.json': jsonFile(old),
    });
    expect(result.code).toBe(1);
    expect(result.text).toMatch(/rolled back/);
  });

  it.each([[[]], [['--previous', 'x']], [['a', 'b']], [['--db']]])(
    'exits 2 and explains itself for %j',
    async (args) => {
      const result = await run(args as string[]);
      expect(result.code).toBe(2);
      expect(result.text).toMatch(/verify-audit/);
    },
  );

  it('exits 2 for a file it cannot read', async () => {
    expect((await run(['missing.json'])).code).toBe(2);
  });
});
