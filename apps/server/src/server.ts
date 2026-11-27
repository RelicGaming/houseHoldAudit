import { todayIn } from '@hha/shared';
import { buildApp } from './app.js';
import { createChainMonitor, msUntilLocalTime, scheduleDaily } from './audit/chain-monitor.js';
import { announceSetup } from './auth/setup.js';
import { runBillSchedule } from './bills/schedule.js';
import { loadConfig } from './config.js';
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

  let stopNightlyCheck = () => {};
  let stopDailyJobs = () => {};
  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    stopNightlyCheck();
    stopDailyJobs();
    await app.close();
    await sql.end({ timeout: 5 });
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ host: config.HOST, port: config.PORT });

  // The whole audit chain is verified now and every night.
  void monitor.check();
  stopNightlyCheck = scheduleDaily(
    () => monitor.check(),
    () => msUntilLocalTime(new Date(), config.TZ, 3, 30),
  );

  // Now and just after midnight: bill dates coming into view are added, and votes whose
  // closing date has passed are settled.
  const daily = async () => {
    await runBillSchedule(db, todayIn(config.TZ)).catch((err: unknown) =>
      app.log.error({ err }, 'adding bill dates failed'),
    );
    await closeVotes(db).catch((err: unknown) => app.log.error({ err }, 'closing votes failed'));
  };
  void daily();
  stopDailyJobs = scheduleDaily(daily, () => msUntilLocalTime(new Date(), config.TZ, 0, 10));
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
