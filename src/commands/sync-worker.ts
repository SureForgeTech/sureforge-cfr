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
 * Contract with the parent (see syncInWorker in ensure-index.ts): non-zero
 * (with a best-effort message on the port) means failure. For a refresh, exit
 * code 0 means every title synced. For a startup build it means only that the
 * index holds rows to serve: a title may have failed to sync, which is logged
 * as a warning, and the parent reads the index to see what is still owed.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { loadConfig, type AppConfig } from '../config.js';
import { createLogger, type Logger } from '../logger.js';
import { Store } from '../core/store.js';
import { ensureIndex, type EnsureIndexDeps } from './ensure-index.js';
import { runSyncCommand } from './sync.js';

interface SyncWorkerData {
  readonly indexPath: string;
  readonly titles: string;
  readonly logLevel?: string;
  /** Set for a startup build: sync only titles missing, or older than this at `at`. */
  readonly startup?: { readonly maxAgeDays: number; readonly at: number };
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
    ...(data.startup === undefined ? {} : { CFR_MAX_AGE_DAYS: String(data.startup.maxAgeDays) }),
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

/** The startup build: the same readiness sync `search` and `serve` run in place. */
export async function runStartupSync(
  config: AppConfig,
  logger: Logger,
  deps: EnsureIndexDeps = {},
): Promise<[]> {
  const store = Store.open(config.indexPath, { allowSchemaUpgrade: true });
  try {
    await ensureIndex(store, config, logger, deps);
    return [];
  } finally {
    store.close();
  }
}

/** The sync `data` asks for: a startup build, or a refresh of every title. */
export function syncFor(data: SyncWorkerData, deps: EnsureIndexDeps = {}): SyncWorkerIo['runSync'] {
  const { startup } = data;
  if (startup === undefined) return runSyncCommand;
  // A retry judges ages when the server started, so what it has finished stays finished.
  return (config, logger) => runStartupSync(config, logger, { ...deps, asOf: startup.at });
}

/** The slice of a worker port the bootstrap needs. */
export interface SyncWorkerPort {
  postMessage(message: SyncWorkerMessage): void;
}

/**
 * Adapt a real worker port + the actual sync to `runSyncWorker`: outcomes
 * are posted to the parent, and a failure sets a non-zero exit code so the
 * parent's exit listener rejects even if the message is lost. Exported so
 * the wiring itself is testable in-process; the bootstrap below is only
 * the three-line dispatch that hands it the real port and sync.
 */
export function startSyncWorker(
  port: SyncWorkerPort,
  data: SyncWorkerData,
  runSync: SyncWorkerIo['runSync'],
): void {
  void runSyncWorker(data, {
    runSync,
    post: (message) => port.postMessage(message),
    onFailure: () => {
      process.exitCode = 1;
    },
  });
}

// Real worker entry: `parentPort` is null on the main thread, so importing
// this module (as the tests do) never reaches a sync — only a worker does.
if (parentPort !== null) {
  const data = workerData as SyncWorkerData;
  startSyncWorker(parentPort, data, syncFor(data));
}
