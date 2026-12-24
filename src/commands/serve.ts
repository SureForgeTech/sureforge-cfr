import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isLoopbackHost, type AppConfig, servingTitle } from '../config.js';
import type { Logger } from '../logger.js';
import { CommandError, EXIT } from '../exit-codes.js';
import { CFRService } from '../core/service.js';
import { Store } from '../core/store.js';
import { createShutdownController } from '../process-utils.js';
import { createHttpServer, type DiskSnapshot } from '../titan/http-server.js';
import { openDemoStore } from '../core/demo-data.js';
import { ensureIndex, createEcfrApi, syncInWorker, withChosenTitles } from './ensure-index.js';
import { startRefreshScheduler } from './refresh-scheduler.js';

function listenErrorMessage(error: unknown, config: AppConfig): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
  if (code === 'EADDRINUSE') return `port ${config.port} is already in use`;
  if (code === 'EACCES') return `permission denied for ${config.host}:${config.port}`;
  return error instanceof Error ? error.message : String(error);
}

/** Bind failures are environment issues: exit 4 so scripts can react. */
function listenExitCode(error: unknown): number {
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
  return code === 'EADDRINUSE' || code === 'EACCES' ? EXIT.ADDRESS_IN_USE : EXIT.ERROR;
}

/**
 * `cfr-free serve` — run the Titan HTTP API until SIGINT/SIGTERM.
 *
 * @returns the process exit code to use after shutdown completes.
 */
export interface ServeOptions {
  /** Called with the URL once the server is listening. */
  readonly onListening?: ((url: string) => void) | undefined;
  /** Stops the server when the signal aborts; the process signals are the default. */
  readonly stop?: AbortSignal | undefined;
  /** Boot in instant demo mode using curated offline provisions without network sync. */
  readonly demo?: boolean | undefined;
}

export async function runServeCommand(
  configured: AppConfig,
  logger: Logger,
  options: ServeOptions = {},
): Promise<number> {
  // Startup open (issue #383): adopt a supported older schema in place;
  // see runMcpCommand. Demo mode never touches the on-disk index.
  const store =
    options.demo === true
      ? openDemoStore()
      : Store.open(configured.indexPath, { allowSchemaUpgrade: true });
  const config = withChosenTitles(store, configured);
  try {
    // ONE eCFR client serves the whole process — the startup sync, the
    // diff facade, /api/v1/diff and the background refresh scheduler all
    // use it — so the document memo and the upstream-fetch semaphore bound
    // THIS process, not each caller separately. The diff facade and
    // /api/v1/diff need a live client; it is the same one.
    const ecfr = createEcfrApi();
    let freshness: string | undefined;
    if (options.demo !== true) {
      freshness = await ensureIndex(store, config, logger, { createEcfr: () => ecfr });
    } else {
      freshness = 'demo';
    }
    const service = new CFRService(store, config.maxAgeDays, ecfr, logger, {
      statusTitle: servingTitle(config.titles),
      configuredTitles: config.titles,
      followActiveCatalog: config.syncAllTitles === true,
      demo: options.demo === true,
    });

    // Disk capacity for /health and /metrics (delivery log §13 #22): probed once at
    // boot and re-probed after every refresh attempt — success or failure,
    // because the capacity signal must not depend on sync health. The HTTP
    // layer reads this cell per request through an accessor, so it never
    // serves a value older than the last probe. A failed probe keeps the
    // last known snapshot (null only if none was ever captured): an honest
    // stale reading beats an erased one.
    let diskSnapshot: DiskSnapshot | null = null;
    const probeDisk = async (): Promise<void> => {
      if (options.demo === true) {
        diskSnapshot = { freeBytes: 1024 * 1024 * 1024, totalBytes: 1024 * 1024 * 2048 };
        return;
      }
      try {
        const stats = await fs.statfs(path.dirname(config.indexPath));
        diskSnapshot = {
          freeBytes: stats.bavail * stats.bsize,
          totalBytes: stats.blocks * stats.bsize,
        };
      } catch {
        // Keep whatever was last captured — see the note above.
      }
    };
    await probeDisk();

    const server = createHttpServer(service, logger, {
      // A per-peer budget only for deliberately exposed deployments: the
      // unauthenticated API needs a coarse DoS guard when it leaves
      // loopback, while local tooling must never throttle itself.
      ...(config.allowRemote ? { rateLimit: { capacity: 60, refillPerSec: 10 } } : {}),
      disk: () => diskSnapshot,
      trustedProxies: config.trustedProxies,
      // A loopback bind is only as private as the browsers on this machine:
      // any web page can aim a name it controls at 127.0.0.1. Insist on a
      // loopback Host (see HttpServerOptions).
      // A remote bind (the container image) is guarded too once the operator
      // has named its hosts in CFR_ALLOWED_HOSTS: then the names are known.
      // Guarded binds also return 403 for Sec-Fetch-Site: cross-site.
      ...(isLoopbackHost(config.host) || config.allowedHosts.length > 0
        ? { localOnly: true, allowedHosts: config.allowedHosts }
        : {}),
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', (error) =>
        reject(new CommandError(listenErrorMessage(error, config), listenExitCode(error))),
      );
      server.listen(config.port, config.host, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    const url = `http://${config.host}:${config.port}`;
    logger.info('http api listening', { url, freshness });
    // The plain-language line: where the server actually ended up, for the
    // person who started it.
    options.onListening?.(url);

    // Opt-in background refresh (CFR_REFRESH_HOURS): armed only after a
    // successful bind, so a failed listen exits with no timer left behind.
    const scheduler =
      !options.demo && config.refreshHours > 0
        ? startRefreshScheduler({
            refreshHours: config.refreshHours,
            logger,
            refresh: async () => {
              try {
                // Every configured title, in the same order the startup
                // sync used: a refresh that covered only Title 38 would
                // leave the other titles stale. The sync runs in a WORKER
                // THREAD — its parse, hash and rebuild are synchronous and
                // would otherwise stall every request for seconds (review
                // finding F4). The serving store is untouched: the worker
                // commits through its own connection and this store reads
                // live per statement. The titles are read again: one may
                // have been added since the start.
                await syncInWorker(withChosenTitles(store, configured), logger);
              } finally {
                // Re-stat the volume regardless of the sync outcome: capacity
                // visibility must not hinge on sync success. probeDisk never
                // rejects, so the original sync error still propagates.
                await probeDisk();
              }
            },
          })
        : null;
    scheduler?.schedule();

    const cleanup = async (): Promise<void> => {
      scheduler?.dispose();
      await new Promise<void>((done) => {
        server.close(() => {
          store.close();
          done();
        });
        server.closeAllConnections();
      });
    };

    return await new Promise<number>((resolve) => {
      const shutdown = createShutdownController(cleanup, { exit: (code) => resolve(code), logger });
      process.once('SIGINT', () => void shutdown.handle('SIGINT'));
      process.once('SIGTERM', () => void shutdown.handle('SIGTERM'));
      // An abort is a shutdown reason of its own: it is how a caller that
      // is not a process (a test, an embedder) stops the server without
      // raising a signal at the whole process group.
      options.stop?.addEventListener('abort', () => void shutdown.handle('abort'));
    });
  } catch (error) {
    store.close();
    throw error;
  }
}
