import { buildApp } from './app.js';
import { createChainMonitor } from './audit/chain-monitor.js';
import { announceSetup } from './auth/setup.js';
import { runBillSchedule } from './bills/schedule.js';
import { loadConfig } from './config.js';
import { startJobs } from './jobs.js';
import { notifyBills } from './notifications/bills.js';
import { closeVotes } from './projects/voting.js';
import { createDb, createSql } from './db/client.js';

async function main() {
  const config = loadConfig();
  const sql = createSql(config);
  const db = createDb(sql);
  // console.log, not the app logger: the link must show whatever LOG_LEVEL is.
  const setupToken = await announceSetup(db, config.APP_BASE_URL, console.log);
  const monitor = createChainMonitor(db);
  const app = await buildApp({ config, db, setupToken, monitor });

  let stopJobs = () => {};
  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    stopJobs();
    await app.close();
    await sql.end({ timeout: 5 });
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ host: config.HOST, port: config.PORT });

  stopJobs = startJobs({
    timeZone: config.TZ,
    chainTime: config.CHAIN_CHECK_TIME,
    dailyTime: config.DAILY_JOBS_TIME,
    checkChain: () => monitor.check(),
    addBillDates: (today) => runBillSchedule(db, today),
    closeVotes: () => closeVotes(db),
    notifyBills: (today) => notifyBills(db, today),
    log: app.log,
  });
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
