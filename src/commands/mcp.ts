import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import type { AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { CFRService } from '../core/service.js';
import { Store } from '../core/store.js';
import { createShutdownController } from '../process-utils.js';
import { buildMcpServer } from '../mcp/server.js';
import {
  createEcfrApi,
  currentTitles,
  ensureIndex,
  indexCoverage,
  syncInWorker,
  withChosenTitles,
} from './ensure-index.js';
import { prepareIndex, tryBuildLock, withBuildLock } from './index-preparation.js';
import { startRefreshScheduler, type RefreshScheduler } from './refresh-scheduler.js';

/**
 * `cfr-free mcp` — serve MCP over stdio.
 *
 * stdout carries JSON-RPC only; all logs go to stderr. The process stays
 * alive on the stdin handle and shuts down cleanly on SIGINT/SIGTERM.
 *
 * The handshake never waits for a download: a missing or stale index is
 * prepared in a worker, and tools say so until it can answer. It does wait
 * for the store to open, which checks the whole file: seconds on a full index.
 */
export async function runMcpCommand(
  config: AppConfig,
  logger: Logger,
  options: { /** Called once the server accepts requests. */ readonly onReady?: () => void } = {},
): Promise<void> {
  // Startup open (issue #383): adopt a supported older schema in place so
  // an upgraded install launches its documented MCP server directly — no
  // manual repair sync first. Adoption is transactional and preserves rows.
  const store = Store.open(config.indexPath, { allowSchemaUpgrade: true });
  let closed = false;
  // Ends the downloads: one would keep the process alive after its client, or
  // read the store after it is closed.
  const stopping = new AbortController();
  const closeStore = (): void => {
    if (!closed) {
      closed = true;
      stopping.abort();
      store.close();
    }
  };
  let scheduler: RefreshScheduler | null = null;

  try {
    // One eCFR client — with its own document memo — serves the diff tool
    // registration and the service's diff facade (batch-7 D2). Index builds
    // run in a worker, which has its own.
    const ecfr = createEcfrApi();
    // With auto-sync off nothing is downloaded: this reports the gaps, or
    // refuses to start on an empty index.
    if (!config.autoSync) await ensureIndex(store, config, logger);
    // A client that goes away closes stdin.
    process.stdin.once('end', () => stopping.abort());
    const startedAt = Date.now();
    const stop = stopping.signal;
    const build = (): Promise<void> =>
      syncInWorker(withChosenTitles(store, config), logger, { startupAt: startedAt, stop });
    const availability = prepareIndex({
      coverage: () => indexCoverage(store, config, startedAt),
      build: config.autoSync ? build : undefined,
      tryLock: () => tryBuildLock(config.indexPath),
      logger,
      stop,
    });
    const service = new CFRService(store, config.maxAgeDays, ecfr, logger, {
      expectedTitles: () => currentTitles(store, config),
    });
    const server = buildMcpServer(service, logger, { ecfr, availability });

    // Opt-in background refresh (CFR_REFRESH_HOURS); disposed on every
    // shutdown path below so no timer outlives the process lifecycle.
    if (config.refreshHours > 0) {
      scheduler = startRefreshScheduler({
        refreshHours: config.refreshHours,
        logger,
        refresh: async () => {
          // Every configured title, in the same order the startup sync used:
          // a refresh that covered only Title 38 would leave the other
          // titles stale. Runs in a worker thread: the sync is synchronous
          // and would stall the stdio loop for seconds (review finding F4).
          await withBuildLock(config.indexPath, () =>
            syncInWorker(withChosenTitles(store, config), logger, { stop }),
          );
        },
      });
      scheduler.schedule();
    }

    const shutdown = createShutdownController(
      async () => {
        scheduler?.dispose();
        await server.close();
        closeStore();
      },
      { exit: (code) => process.exit(code), logger },
    );
    process.once('SIGINT', () => void shutdown.handle('SIGINT'));
    process.once('SIGTERM', () => void shutdown.handle('SIGTERM'));
    process.once('exit', closeStore);

    await server.connect(new StdioServerTransport());
    logger.info('mcp server ready', { index: config.indexPath });
    options.onReady?.();
  } catch (error) {
    scheduler?.dispose();
    closeStore();
    throw error;
  }
}
