import { describe, expect, it } from 'vitest';
import {
  auditCsv,
  auditCsvRow,
  CSV_COLUMNS,
  parseCsv,
  toCsv,
  type ExportedAuditEvent,
} from '../src/index.js';

const event: ExportedAuditEvent = {
  v: 1,
  seq: 42,
  occurred_at: '2026-11-27T01:23:45.678Z',
  actor: { id: '01936f0e-0000-7000-8000-00000000000a', username: 'sam' },
  entity: { type: 'vote', id: 'v1' },
  scope: { type: 'project', id: 'p1' },
  action: 'vote.changed',
  summary: 'Sam changed a vote on "Lounge TV, wall mount"',
  diff: { before: { choice: 'hold' }, after: { choice: 'approve' } },
  meta: null,
  prev_hash: 'a'.repeat(64),
  canonical: '{"seq":42}',
  entry_hash: 'b'.repeat(64),
};

describe('CSV', () => {
  const awkward = [
    ['plain', 'with,comma', 'with "quotes"'],
    ['two\nlines', '', 'café 👍'],
  ];

  it('survives a round trip, commas, quotes, line breaks and all', () => {
    expect(parseCsv(toCsv(awkward))).toEqual(awkward);
  });

  it('reads files saved with a byte-order mark or bare line feeds', () => {
    expect(parseCsv('\uFEFFa,b\n1,2\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('refuses a quoted field that never closes', () => {
    expect(() => parseCsv('a,"b')).toThrow(/quote/);
  });
});

describe('an audit event as a spreadsheet row', () => {
  const row = (changes: Partial<ExportedAuditEvent> = {}) =>
    Object.fromEntries(
      auditCsvRow({ ...event, ...changes }, 'Australia/Brisbane').map((value, i) => [
        CSV_COLUMNS[i],
        value,
      ]),
    );

  it('has the columns in the order of the spec, canonical last', () => {
    expect(CSV_COLUMNS).toEqual([
      'seq',
      'occurred_at_utc',
      'occurred_at_local',
      'actor',
      'action',
      'entity_type',
      'entity_id',
      'scope_type',
      'scope_id',
      'summary',
      'diff_json',
      'prev_hash',
      'entry_hash',
      'canonical',
    ]);
  });

  it('shows the time both in UTC and as Brisbane reads it', () => {
    expect(row()).toMatchObject({
      occurred_at_utc: '2026-11-27T01:23:45.678Z',
      occurred_at_local: '27/11/2026 11:23:45 AEST',
    });
  });

  it('stops a spreadsheet running text as a formula', () => {
    expect(row({ summary: '=HYPERLINK("http://x")' }).summary).toBe('\'=HYPERLINK("http://x")');
    expect(row({ actor: { id: null, username: '-sam' } }).actor).toBe("'-sam");
    expect(row().canonical).toBe(event.canonical);
  });

  it('writes a header and one line per event', () => {
    const lines = parseCsv(auditCsv([event, event], 'Australia/Brisbane'));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toEqual([...CSV_COLUMNS]);
  });
});
