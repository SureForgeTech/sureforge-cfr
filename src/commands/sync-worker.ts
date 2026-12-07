/**
 * Worker-thread entry for a background refresh while serving (review
 * finding F4). `syncIndex` parses, hashes and rebuilds SYNCHRONOUSLY —
 * running it on the serving event loop stalls every request for seconds
 * (measured 839 ms on an 18 MB title, 3.58 s on a 73 MB one, and Title 40
 * is 157 MB). The refresh therefore runs in this worker: it opens its own
 * SQLite connection (WAL tolerates the second connection; meta reads are
 * live per statement, so the serving connection sees committed results
 * immediately) and syncs every configured title.
 *
 * Contract with the parent (see syncInWorker in ensure-index.ts): exit
 * code 0 means every title synced; non-zero (with a best-effort message on
 * the port) means failure.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { loadConfig } from '../config.js';
import { createLogger } from '../logger.js';
import { runSyncCommand } from './sync.js';

interface SyncWorkerData {
  readonly indexPath: string;
  readonly titles: string;
  readonly logLevel?: string;
}

const data = workerData as SyncWorkerData;
const config = loadConfig({
  CFR_INDEX_PATH: data.indexPath,
  CFR_TITLES: data.titles,
  ...(data.logLevel === undefined ? {} : { CFR_LOG_LEVEL: data.logLevel }),
});
// stderr is piped to the parent and forwarded into its structured log.
const logger = createLogger(config.logLevel, process.stderr);

// No Store here: runSyncCommand opens its own (allowSchemaUpgrade) and
// closes it — a module-level handle would sit unused for the whole sync
// and run the schema adoption twice (review P2 on this PR).
void (async () => {
  try {
    const reports = await runSyncCommand(config, logger);
    parentPort?.postMessage({
      ok: true,
      titles: reports.map((report) => report.title),
    });
  } catch (error) {
    parentPort?.postMessage({
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    });
    process.exitCode = 1;
  }
})();
