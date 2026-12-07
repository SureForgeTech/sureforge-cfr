import { Worker } from 'node:worker_threads';
import { servingTitle, titleSyncOrder, type AppConfig } from '../config.js';
import { HttpClient } from '../core/http-client.js';
import { EcfrApi } from '../core/ecfr.js';
import { CommandError, EXIT } from '../exit-codes.js';
import type { Logger } from '../logger.js';
import type { Store } from '../core/store.js';
import { syncIndex, type SyncDeps, type SyncReport } from '../core/sync.js';
import { CFRService } from '../core/service.js';
import { upstreamFailure } from './upstream-guidance.js';
import { VERSION } from '../version.js';

/** Create the eCFR client with a versioned User-Agent. */
export function createEcfrApi(): EcfrApi {
  // A full-title XML document is buffered whole, and the active catalog
  // outgrew the client's 50 MiB default: measured 2026-12-07 against every
  // active title, Title 40 decompresses to 157 449 785 bytes and Title 26
  // to 87 434 322. 256 MiB covers the measured maximum with margin while
  // still bounding a runaway response.
  return new EcfrApi(
    new HttpClient({ userAgent: `cfr-free/${VERSION}`, maxBytes: 256 * 1024 * 1024 }),
  );
}

/**
 * A sync that cannot reach eCFR, re-thrown as a message the reader can act
 * on.
 *
 * The upstream path stays OUT of the user-facing text: no user action
 * depends on which endpoint failed, and the raw message — "request failed
 * for /api/versioner/v1/titles.json: fetch failed" — is developer-facing.
 * The detail stays in the structured log, where it belongs.
 *
 * Only an upstream failure is rewritten. A parse failure ("eCFR XML format
 * may have changed") says something different and keeps its own message.
 *
 * `nextStep` is the caller's advice, and the two callers are in different
 * places: the `cfr-free sync` command must not be told to run itself, while
 * an automatic sync during `serve` can be.
 */
export async function syncWithGuidance(
  deps: SyncDeps,
  logger: Logger,
  nextStep: string,
): Promise<SyncReport> {
  try {
    return await syncIndex(deps);
  } catch (error) {
    const failure = upstreamFailure(error);
    if (failure === null) throw error;
    logger.error('eCFR request failed', {
      url: failure.url,
      status: failure.status ?? null,
      // The kind is the discriminator the operator needs: a status alone
      // cannot tell an upstream that answered 200 with a page of HTML
      // from one that answered 200 with a body over the cap, and the
      // reader's line already tells them apart.
      kind: failure.kind,
      message: failure.detail,
    });
    const advice = failure.advice === '' ? '' : ` ${failure.advice}`;
    const step = nextStep === '' ? '' : ` ${nextStep}`;
    throw new CommandError(
      `could not build the index from eCFR — ${failure.reason}.${advice}${step}`,
      EXIT.ERROR,
    );
  }
}

export type Freshness = 'fresh' | 'synced' | 'stale';

/** Injectable dependencies (tests supply an offline eCFR client). */
export interface EnsureIndexDeps {
  readonly createEcfr?: () => EcfrApi;
}

/**
 * Sync every configured title sequentially (38 first, then ascending) with
 * one shared eCFR client. A failure in any title propagates to the caller;
 * the earlier titles' commits are already durable, and the failure names
 * the title through the structured log's fields.
 *
 * Exported so the background refresh schedulers (`serve`, `mcp`) refresh the
 * same set of titles the startup sync built — a scheduler that refreshed
 * only Title 38 would silently drop the other configured titles from a
 * periodic refresh.
 */
export async function syncAllTitles(
  store: Store,
  config: AppConfig,
  logger: Logger,
  deps: EnsureIndexDeps = {},
): Promise<void> {
  const createEcfr = deps.createEcfr ?? createEcfrApi;
  const ecfr = createEcfr();
  for (const title of titleSyncOrder(config.titles)) {
    await syncWithGuidance(
      { ecfr, store, logger, title },
      logger,
      'Run `cfr-free sync` to build the index.',
    );
  }
}

/**
 * Run a full multi-title sync in a worker thread (review finding F4).
 *
 * `syncIndex` is synchronous end to end (parse, hash, rebuild), so running
 * a refresh on the serving event loop stalls every request for seconds.
 * The worker opens its OWN SQLite connection to the same file; WAL and the
 * busy timeout make the two connections coexist, meta reads are live per
 * statement, and the serving side sees committed results immediately.
 *
 * `workerUrl` exists so tests can substitute a data-URL worker; production
 * uses the compiled sibling of this module.
 */
export function syncInWorker(
  config: AppConfig,
  logger: Logger,
  options: { workerUrl?: URL } = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(options.workerUrl ?? new URL('./sync-worker.js', import.meta.url), {
      workerData: {
        indexPath: config.indexPath,
        titles: config.titles.join(','),
        logLevel: config.logLevel,
      },
      // Pipe the worker's stderr into the parent's structured log: the
      // worker logs its sync progress there.
      stderr: true,
    });
    worker.stderr?.on('data', (chunk: Buffer) => {
      const line = String(chunk).trim();
      if (line.length > 0) logger.warn('refresh worker', { detail: line });
    });
    worker.on('message', (message: { ok: boolean; message?: string }) => {
      if (!message.ok) {
        logger.error('refresh worker reported failure', { message: message.message ?? null });
      }
    });
    worker.on('error', reject);
    worker.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`refresh worker exited with code ${code}`));
    });
  });
}

/**
 * Guarantee a usable index before serving.
 *
 * Policy (delivery log §10 #2): sync before serving; if a refresh fails but rows
 * exist, serve the stale index with a warning; if there are no rows at all,
 * fail with an actionable error.
 *
 * @throws {CommandError} (exit 3) when the index is empty and auto-sync is
 *   off; `CommandError` (exit 1) when the initial sync fails and the index
 *   is still empty.
 */
export async function ensureIndex(
  store: Store,
  config: AppConfig,
  logger: Logger,
  deps: EnsureIndexDeps = {},
): Promise<Freshness> {
  const service = new CFRService(store, config.maxAgeDays, undefined, undefined, {
    statusTitle: servingTitle(config.titles),
  });
  const status = service.status();

  // Whole-store emptiness, one statement: `status().sections` counts only
  // the status title, so a store indexed for a CFR_TITLES list without 38
  // looked empty and either re-synced every boot or refused to start
  // (review finding F3).
  if (store.storeSummary().provisions === 0) {
    if (!config.autoSync) {
      throw new CommandError(
        `index at ${config.indexPath} is empty — run \`cfr-free sync\` first`,
        EXIT.INDEX_UNAVAILABLE,
      );
    }
    logger.info('index empty, running initial sync', { index: config.indexPath });
    await syncAllTitles(store, config, logger, deps);
    return 'synced';
  }

  if (status.stale && config.autoSync) {
    logger.info('index is stale, refreshing', {
      syncedAt: status.syncedAt,
      maxAgeDays: config.maxAgeDays,
    });
    try {
      await syncAllTitles(store, config, logger, deps);
      return 'synced';
    } catch (error) {
      logger.warn('refresh failed, serving existing index', {
        message: error instanceof Error ? error.message : String(error),
      });
      return 'stale';
    }
  }

  return 'fresh';
}
