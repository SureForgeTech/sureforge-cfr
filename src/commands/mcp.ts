import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { servingTitle, type AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { CFRService } from '../core/service.js';
import { Store } from '../core/store.js';
import { createShutdownController } from '../process-utils.js';
import { buildMcpServer } from '../mcp/server.js';
import {
  ensureIndex,
  createEcfrApi,
  indexCoverage,
  syncInWorker,
  withChosenTitles,
} from './ensure-index.js';
import { prepareIndex, tryBuildLock } from './index-preparation.js';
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
  configured: AppConfig,
  logger: Logger,
  options: { /** Called once the server accepts requests. */ readonly onReady?: () => void } = {},
): Promise<void> {
  // Startup open (issue #383): adopt a supported older schema in place so
  // an upgraded install launches its documented MCP server directly — no
  // manual repair sync first. Adoption is transactional and preserves rows.
  const store = Store.open(configured.indexPath, { allowSchemaUpgrade: true });
  const config = withChosenTitles(store, configured);
  let closed = false;
  const closeStore = (): void => {
    if (!closed) {
      closed = true;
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
    // A client that goes away closes stdin; without this the download would
    // keep the process alive after it.
    const clientGone = new AbortController();
    process.stdin.once('end', () => clientGone.abort());
    const startedAt = Date.now();
    const availability = config.autoSync
      ? prepareIndex({
          coverage: () => indexCoverage(store, config, startedAt),
          build: () =>
            syncInWorker(config, logger, { startupAt: startedAt, stop: clientGone.signal }),
          tryLock: () => tryBuildLock(config.indexPath),
          logger,
        })
      : undefined;
    const service = new CFRService(store, config.maxAgeDays, ecfr, logger, {
      statusTitle: servingTitle(config.titles),
      configuredTitles: config.titles,
      followActiveCatalog: config.syncAllTitles === true,
    });
    const server = buildMcpServer(service, logger, {
      ecfr,
      ...(availability === undefined ? {} : { availability }),
    });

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
          // The titles are read again: one may have been added since.
          await syncInWorker(withChosenTitles(store, configured), logger);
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
