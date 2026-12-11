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
import { loadConfig, type AppConfig } from '../config.js';
import { createLogger, type Logger } from '../logger.js';
import { runSyncCommand } from './sync.js';

interface SyncWorkerData {
  readonly indexPath: string;
  readonly titles: string;
  readonly logLevel?: string;
}

/** What the worker posts to its parent; see the contract above. */
export type SyncWorkerMessage =
  | { readonly ok: true; readonly titles: number[] }
  | { readonly ok: false; readonly message: string };

/**
 * The worker's outward effects, taken as parameters so the body can run
 * in-process under test (a main-thread import never starts a sync — the
 * bootstrap below only fires inside an actual worker).
 */
export interface SyncWorkerIo {
  /** The sync to run; `runSyncCommand` satisfies it, tests substitute a fake. */
  readonly runSync: (
    config: AppConfig,
    logger: Logger,
  ) => Promise<readonly { readonly title: number }[]>;
  readonly post: (message: SyncWorkerMessage) => void;
  readonly onFailure: () => void;
}

export async function runSyncWorker(data: SyncWorkerData, io: SyncWorkerIo): Promise<void> {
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
  try {
    const reports = await io.runSync(config, logger);
    io.post({ ok: true, titles: reports.map((report) => report.title) });
  } catch (error) {
    io.post({ ok: false, message: error instanceof Error ? error.message : String(error) });
    io.onFailure();
  }
}

// Real worker entry: `parentPort` is null on the main thread, so importing
// this module (as the tests do) never reaches a sync — only a worker does.
if (parentPort !== null) {
  void runSyncWorker(workerData as SyncWorkerData, {
    runSync: runSyncCommand,
    post: (message) => parentPort?.postMessage(message),
    onFailure: () => {
      process.exitCode = 1;
    },
  });
}
