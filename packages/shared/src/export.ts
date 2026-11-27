/**
 * The two download formats (Audit Log Spec §8), shared by the server that writes them and the
 * verifiers that read them.
 */
import { formatDateTimeAU } from './dates.js';
import type { ChainHead, ExportedAuditEvent } from './verify.js';

export const EXPORT_FORMAT = 'householdaudit.audit-export';

export interface AuditFilter {
  from?: string;
  to?: string;
  actor?: string;
  entity?: string;
  action?: string;
}

export interface AuditExport {
  format: typeof EXPORT_FORMAT;
  format_version: 1;
  hash_algorithm: 'SHA-256';
  canonicalization: 'RFC8785-JCS';
  household: { id: string; name: string };
  exported_at: string;
  exported_by: string;
  range: { from_seq: number; to_seq: number };
  /** True only when every entry from the first to the head is included. */
  complete_chain: boolean;
  filter: AuditFilter | null;
  head: ChainHead;
  server_check: { ok: boolean; checked_at: string };
  events: ExportedAuditEvent[];
}

export const CSV_COLUMNS = [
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
] as const;

/** A leading =, +, - or @ makes a spreadsheet treat text as a formula; an apostrophe stops it. */
const asText = (value: string) => (/^[=+\-@\t\r]/.test(value) ? `'${value}` : value);

function localTime(utc: string, timeZone: string): string {
  const zone = new Intl.DateTimeFormat('en-AU', { timeZone, timeZoneName: 'short' })
    .formatToParts(new Date(utc))
    .find((p) => p.type === 'timeZoneName')?.value;
  return `${formatDateTimeAU(utc, timeZone, true)} ${zone ?? ''}`.trim();
}

export function auditCsvRow(event: ExportedAuditEvent, timeZone: string): string[] {
  return [
    String(event.seq),
    event.occurred_at,
    localTime(event.occurred_at, timeZone),
    asText(event.actor.username),
    event.action,
    event.entity.type,
    asText(event.entity.id),
    event.scope?.type ?? '',
    asText(event.scope?.id ?? ''),
    asText(event.summary),
    JSON.stringify(event.diff),
    event.prev_hash,
    event.entry_hash,
    event.canonical,
  ];
}

export function toCsv(rows: readonly (readonly string[])[]): string {
  const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
  return rows.map((row) => `${row.map(cell).join(',')}\r\n`).join('');
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = '';
  let quoted = false;
  const input = text.replace(/^\uFEFF/, '');
  const endRow = () => {
    rows.push([...row, value]);
    row = [];
    value = '';
  };
  for (let i = 0; i < input.length; i++) {
    const c = input[i]!;
    if (quoted) {
      if (c !== '"') value += c;
      else if (input[i + 1] === '"') value += input[++i];
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(value);
      value = '';
    } else if (c === '\n') endRow();
    else if (c !== '\r') value += c;
  }
  if (quoted) throw new Error('CSV ends inside a quoted field');
  if (value !== '' || row.length > 0) endRow();
  return rows;
}

export const auditCsv = (events: readonly ExportedAuditEvent[], timeZone: string): string =>
  toCsv([CSV_COLUMNS, ...events.map((e) => auditCsvRow(e, timeZone))]);
