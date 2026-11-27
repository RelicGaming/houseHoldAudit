/** `reset-two-factor <username>` inside the app container. */
import { loadDbConfig } from './config.js';
import { createDb, createSql } from './db/client.js';
import { recoverTwoFactor, runResetCli } from './users/two-factor-reset.js';

process.exitCode = await runResetCli(process.argv.slice(2), {
  out: (line) => console.log(line),
  recover: async (username) => {
    const sql = createSql(loadDbConfig(), { max: 1 });
    try {
      return await recoverTwoFactor(createDb(sql), username);
    } finally {
      await sql.end({ timeout: 5 });
    }
  },
});
