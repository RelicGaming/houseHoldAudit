/** The nightly backup script, run for real with a stand-in for pg_dump. */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = resolve(dirname(fileURLToPath(import.meta.url)), '../../../docker/backup/backup.sh');

describe('the nightly backup', () => {
  let root: string;
  let uploads: string;
  let backups: string;
  let bin: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'hha-backup-'));
    uploads = join(root, 'uploads');
    backups = join(root, 'backups');
    bin = join(root, 'bin');
    for (const dir of [uploads, backups, bin]) mkdirSync(dir);
    pgDump('echo dump > "$out"');
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /** A pg_dump that runs `body`, with `$out` set to the file it was asked to write. */
  const pgDump = (body: string) => {
    const path = join(bin, 'pg_dump');
    writeFileSync(
      path,
      `#!/bin/sh\nfor a in "$@"; do case "$a" in --file=*) out="\${a#--file=}";; esac; done\n${body}\n`,
    );
    chmodSync(path, 0o755);
  };
  const receipt = (name: string, content = name) => {
    const path = join(uploads, name.slice(0, 2), name.slice(2, 4), name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return path;
  };
  const copyOf = (name: string) =>
    join(backups, 'uploads', name.slice(0, 2), name.slice(2, 4), name);
  const run = (...args: string[]) =>
    spawnSync('sh', [script, ...(args.length ? args : ['now'])], {
      timeout: 5000,
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        BACKUP_DIR: backups,
        UPLOADS_DIR: uploads,
      },
      encoding: 'utf8',
    });
  const dumps = () => readdirSync(backups).filter((f) => f.endsWith('.dump'));

  it('dumps the database and copies every receipt, keeping its place', () => {
    receipt('aabbccdd', 'one');
    receipt('eeff0011', 'two');
    const result = run();
    expect(result.status).toBe(0);
    expect(dumps()).toHaveLength(1);
    expect(readFileSync(copyOf('aabbccdd'), 'utf8')).toBe('one');
    expect(readFileSync(copyOf('eeff0011'), 'utf8')).toBe('two');
    expect(result.stdout).toMatch(/2 new receipt files/);
  });

  it('only copies what is new next time, and never removes a copy', () => {
    const first = receipt('aabbccdd');
    run();
    rmSync(first);
    receipt('11223344');
    const result = run();
    expect(result.stdout).toMatch(/1 new receipt files/);
    expect(existsSync(copyOf('aabbccdd'))).toBe(true);
    expect(existsSync(copyOf('11223344'))).toBe(true);
  });

  it('leaves half-written uploads alone', () => {
    receipt('aabbccdd.x.partial');
    run();
    expect(existsSync(join(backups, 'uploads'))).toBe(true);
    expect(existsSync(copyOf('aabbccdd.x.partial'))).toBe(false);
  });

  it('copies the files after the dump, so nothing the dump mentions is missed', () => {
    // A receipt that arrives while the database is being dumped.
    pgDump(
      `mkdir -p "${uploads}/99/99" && echo late > "${uploads}/99/99/99999999"; echo d > "$out"`,
    );
    run();
    expect(existsSync(copyOf('99999999'))).toBe(true);
  });

  it('still dumps when there is no uploads folder, and says so', () => {
    rmSync(uploads, { recursive: true });
    const result = run();
    expect(result.status).toBe(0);
    expect(dumps()).toHaveLength(1);
    expect(result.stderr).toMatch(/receipts were not backed up/);
  });

  it('fails when the dump does', () => {
    pgDump('exit 1');
    const result = run();
    expect(result.status).not.toBe(0);
    expect(dumps()).toHaveLength(0);
  });

  it.skipIf(process.getuid?.() === 0)('fails when a receipt cannot be copied', () => {
    chmodSync(receipt('aabbccdd'), 0);
    expect(run().status).not.toBe(0);
    expect(existsSync(copyOf('aabbccdd'))).toBe(false);
  });

  it('refuses a command it does not know, rather than waiting until tonight', () => {
    const result = run('restroe');
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/unknown command "restroe"/);
  });

  it('refuses to restore from a file that is not there, touching nothing', () => {
    const result = run('restore', join(backups, 'missing.dump'));
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/no such backup/);
  });
});
