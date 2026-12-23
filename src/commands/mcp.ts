import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { servingTitle, type AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { CFRService } from '../core/service.js';
import { Store } from '../core/store.js';
import { createShutdownController } from '../process-utils.js';
import { buildMcpServer } from '../mcp/server.js';
import { ensureIndex, createEcfrApi, syncInWorker } from './ensure-index.js';
import { startRefreshScheduler, type RefreshScheduler } from './refresh-scheduler.js';

/**
 * `cfr-free mcp` — serve MCP over stdio.
 *
 * stdout carries JSON-RPC only; all logs go to stderr. The process stays
 * alive on the stdin handle and shuts down cleanly on SIGINT/SIGTERM.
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
  const closeStore = (): void => {
    if (!closed) {
      closed = true;
      store.close();
    }
  };
  let scheduler: RefreshScheduler | null = null;

  try {
    // One eCFR client — with its own document memo — serves the startup
    // sync, the diff tool registration and the service's diff facade
    // (batch-7 D2), and the background refresh scheduler shares it too:
    // the memo and the upstream-fetch semaphore bound THIS process, not
    // each caller separately.
    const ecfr = createEcfrApi();
    const freshness = await ensureIndex(store, config, logger, { createEcfr: () => ecfr });
    const service = new CFRService(store, config.maxAgeDays, ecfr, logger, {
      statusTitle: servingTitle(config.titles),
      configuredTitles: config.titles,
      followActiveCatalog: config.syncAllTitles === true,
    });
    const server = buildMcpServer(service, logger, { ecfr });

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
          await syncInWorker(config, logger);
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
    logger.info('mcp server ready', { index: config.indexPath, freshness });
    options.onReady?.();
  } catch (error) {
    scheduler?.dispose();
    closeStore();
    throw error;
  }
}
