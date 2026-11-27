/**
 * `verify-audit` inside the app container: checks downloaded files like tools/verify-audit.mjs,
 * and with --db checks the database directly.
 */
import { readFile } from 'node:fs/promises';
import { runVerifyCli } from '@hha/shared';
import { databaseReport } from './audit/read.js';
import { loadDbConfig } from './config.js';
import { createDb, createSql } from './db/client.js';

process.exitCode = await runVerifyCli(process.argv.slice(2), {
  readFile: (path) => readFile(path, 'utf8'),
  out: (line) => console.log(line),
  checkDatabase: async () => {
    const sql = createSql(loadDbConfig(), { max: 1 });
    try {
      return await databaseReport(createDb(sql));
    } finally {
      await sql.end({ timeout: 5 });
    }
  },
});
