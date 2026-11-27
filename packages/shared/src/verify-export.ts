/**
 * Checking a downloaded file (Audit Log Spec §9). The command-line tool, the offline page
 * and the tests all go through here, so they agree on what passes.
 */
import { canonicalize } from './audit.js';
import { auditCsvRow, CSV_COLUMNS, EXPORT_FORMAT, parseCsv, type AuditExport } from './export.js';
import {
  compareWithPreviousHead,
  verifyAuditChain,
  type ChainHead,
  type ChainProblem,
  type ExportedAuditEvent,
} from './verify.js';

export interface ExportReport {
  ok: boolean;
  format: 'json' | 'csv' | 'database';
  checked: number;
  /** The file claims to hold the whole history, so nothing missing can hide. */
  complete: boolean;
  head: ChainHead | null;
  problems: ChainProblem[];
  warnings: string[];
  previous?: { ok: true } | { ok: false; code: string; message: string };
}

interface Download {
  format: 'json' | 'csv';
  events: ExportedAuditEvent[];
  complete: boolean;
  head: ChainHead | null;
  problems: ChainProblem[];
  warnings: string[];
}

const notADownload = () => new Error('This is not an audit download from this app.');

function readJson(text: string): Download {
  let file: AuditExport;
  try {
    file = JSON.parse(text) as AuditExport;
  } catch {
    throw notADownload();
  }
  if (file?.format !== EXPORT_FORMAT || !Array.isArray(file.events)) throw notADownload();
  return {
    format: 'json',
    events: file.events,
    complete: file.complete_chain === true,
    head: file.head ?? null,
    problems: [],
    warnings: [],
  };
}

/** The visible columns must say what the canonical text says. */
function differingColumns(row: string[], event: ExportedAuditEvent): string[] {
  const expected = auditCsvRow(event, 'UTC');
  return CSV_COLUMNS.filter((column, i) => {
    // The local time depends on the household's timezone, which the file does not carry.
    if (column === 'occurred_at_local') return false;
    // The same changes may be written with their fields in another order.
    if (column === 'diff_json')
      return canonicalize(JSON.parse(row[i]!)) !== canonicalize(event.diff);
    return row[i] !== expected[i];
  });
}

function readCsv(text: string): Download {
  let rows: string[][];
  try {
    rows = parseCsv(text);
  } catch {
    throw notADownload();
  }
  if (rows[0]?.join(',') !== CSV_COLUMNS.join(',')) throw notADownload();

  const events: ExportedAuditEvent[] = [];
  const problems: ChainProblem[] = [];
  for (const row of rows.slice(1)) {
    const seq = Number(row[0]);
    try {
      const canonical = row[13]!;
      const event = { ...JSON.parse(canonical), canonical, entry_hash: row[12]! };
      const differing = differingColumns(row, event);
      if (differing.length > 0) {
        problems.push({
          seq,
          code: 'canonical_mismatch',
          message: `the ${differing.join(', ')} column differs from what was hashed`,
        });
      }
      events.push(event);
    } catch {
      problems.push({ seq, code: 'invalid_payload', message: 'this row cannot be read' });
    }
  }

  // Each download ends with the record of itself, which says whether it was filtered.
  const last = events.at(-1);
  const ownRecord = last?.action === 'audit.exported' ? last : undefined;
  const warnings = ownRecord
    ? []
    : ['This file does not end with its own download record; the newest entries may be missing.'];
  return {
    format: 'csv',
    events,
    complete: !ownRecord?.diff.after?.['filter'],
    head: last ? { seq: last.seq, entry_hash: last.entry_hash } : null,
    problems,
    warnings,
  };
}

async function check(
  text: string,
): Promise<{ report: ExportReport; events: ExportedAuditEvent[] }> {
  const file = text.trimStart().startsWith('{') ? readJson(text) : readCsv(text);
  const { events, complete, head } = file;
  const chain = await verifyAuditChain(events, {
    complete,
    contiguous: complete,
    expectedHead: head ?? undefined,
  });
  const problems = [...file.problems, ...chain.problems];
  const warnings = [...file.warnings];
  if (!complete) {
    warnings.push(
      'This download was filtered: each entry is checked, but it cannot show that none are missing.',
    );
  }
  const report: ExportReport = {
    ok: problems.length === 0,
    format: file.format,
    checked: events.length,
    complete,
    head,
    problems,
    warnings,
  };
  return { report, events };
}

async function compare(
  report: ExportReport,
  events: ExportedAuditEvent[],
  older: string,
): Promise<NonNullable<ExportReport['previous']>> {
  const old = (await check(older)).report;
  if (!old.ok || !old.head) {
    return {
      ok: false,
      code: 'previous_invalid',
      message: 'The older download does not check out itself.',
    };
  }
  if (!report.complete) {
    return {
      ok: false,
      code: 'previous_not_comparable',
      message: 'To compare, the newer file must be a whole (unfiltered) download.',
    };
  }
  return compareWithPreviousHead(events, old.head);
}

export async function verifyExportText(
  text: string,
  options: { previous?: string } = {},
): Promise<ExportReport> {
  const { report, events } = await check(text.replace(/^\uFEFF/, ''));
  if (options.previous !== undefined) {
    report.previous = await compare(report, events, options.previous.replace(/^\uFEFF/, ''));
    report.ok &&= report.previous.ok;
  }
  return report;
}

export function reportLines(report: ExportReport): string[] {
  const entries = `${report.checked.toLocaleString('en-AU')} entries`;
  const lines = [
    report.ok
      ? `OK: ${entries} check out${report.complete ? ' (the whole history)' : ''}.`
      : 'FAILED: this audit log does not check out.',
  ];
  if (report.head) lines.push(`Chain head #${report.head.seq}: ${report.head.entry_hash}`);
  for (const p of report.problems.slice(0, 20)) lines.push(`  Entry #${p.seq}: ${p.message}`);
  if (report.problems.length > 20) lines.push(`  …and ${report.problems.length - 20} more`);
  if (report.previous) {
    lines.push(
      report.previous.ok
        ? 'Nothing before the older download has changed.'
        : `Compared with the older download: ${report.previous.message}`,
    );
  }
  return [...lines, ...report.warnings];
}

const USAGE = `Usage: verify-audit <download.json|download.csv> [--previous <older download>]
       verify-audit --db        (inside the app container)`;

/** The `verify-audit` command. Exit code 0 passed, 1 failed, 2 could not check. */
export async function runVerifyCli(
  args: readonly string[],
  io: {
    readFile: (path: string) => Promise<string>;
    out: (line: string) => void;
    checkDatabase?: () => Promise<ExportReport>;
  },
): Promise<number> {
  const rest = [...args];
  const at = rest.indexOf('--previous');
  const previous = at >= 0 ? rest.splice(at, 2)[1] : undefined;
  const database = rest.length === 1 && rest[0] === '--db' && at < 0;
  const [file] = rest;
  const usable = database
    ? io.checkDatabase !== undefined
    : rest.length === 1 && !file!.startsWith('--') && (at < 0 || previous !== undefined);
  if (!usable) {
    io.out(USAGE);
    return 2;
  }

  try {
    const report = database
      ? await io.checkDatabase!()
      : await verifyExportText(await io.readFile(file!), {
          previous: previous === undefined ? undefined : await io.readFile(previous),
        });
    for (const line of reportLines(report)) io.out(line);
    return report.ok ? 0 : 1;
  } catch (err) {
    io.out(`verify-audit: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
}
