import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import { Worker } from 'node:worker_threads';
import { titleSyncOrder, type AppConfig } from '../config.js';
import type { IndexCoverage } from './index-preparation.js';
import { HttpClient } from '../core/http-client.js';
import { EcfrApi } from '../core/ecfr.js';
import { CommandError, EXIT } from '../exit-codes.js';
import type { Logger } from '../logger.js';
import { DEFAULT_TITLE, type Store } from '../core/store.js';
import { renewIfUnchanged, syncIndex, type SyncDeps, type SyncReport } from '../core/sync.js';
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
 * places: the `cfr-free update` command must not be told to run itself, while
 * an automatic sync during `serve` can be.
 */
export async function syncWithGuidance(
  deps: SyncDeps,
  logger: Logger,
  nextStep: string,
): Promise<SyncReport> {
  const report = await withUpstreamGuidance(() => syncIndex(deps), logger, nextStep);
  // Not before: a title that cannot be synced must not become part of the
  // choice. A full sync has saved its catalog by now, so this changes nothing.
  deps.store.markTitlesChosen();
  return report;
}

/** Run one eCFR-backed step of a sync with the {@link syncWithGuidance} error contract. */
export async function withUpstreamGuidance<T>(
  step: () => Promise<T>,
  logger: Logger,
  nextStep: string,
): Promise<T> {
  try {
    return await step();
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
    const next = nextStep === '' ? '' : ` ${nextStep}`;
    throw new CommandError(
      `could not build the index from eCFR — ${failure.reason}.${advice}${next}`,
      EXIT.ERROR,
    );
  }
}

/**
 * What startup did about the CONFIGURED titles' readiness.
 *
 * - `fresh` — every configured title is present locally and no sync was
 *   needed or attempted. Age alone never flips this: with auto-sync off a
 *   complete-but-stale index still starts as `fresh`.
 * - `synced` — startup ran a sync (an initial build, or a refresh of the
 *   configured titles that were missing or stale) and it succeeded.
 * - `stale` — startup serves an existing index that does NOT cover every
 *   configured title: a title is missing and auto-sync is off, or the
 *   startup sync failed. The warning names the titles, unless eCFR's title
 *   list itself could not be read.
 */
export type Freshness = 'fresh' | 'synced' | 'stale';

const SYNC_NEXT_STEP = 'Run `cfr-free update` to build the index.';

/** One title a multi-title sync could not rebuild, and why. */
export interface TitleSyncFailure {
  readonly title: number;
  readonly error: unknown;
}

/**
 * A failure's reason without its own title number, so the same fault in
 * every title reads as one reason. The caller names the titles.
 */
function reasonWithoutTitle({ title, error }: TitleSyncFailure): string {
  const reason = error instanceof Error ? error.message : String(error);
  return reason.replace(/\btitle (\d+)\b/g, (text, number: string) =>
    Number(number) === title ? 'the title' : text,
  );
}

/** The failed titles grouped by reason, so one outage reads as one reason. */
export function describeFailures(failures: readonly TitleSyncFailure[]): string {
  const byReason = new Map<string, number[]>();
  for (const failure of failures) {
    const reason = reasonWithoutTitle(failure);
    byReason.set(reason, [...(byReason.get(reason) ?? []), failure.title]);
  }
  return [...byReason]
    .map(([reason, titles]) => {
      const sentence = reason.endsWith('.') ? reason : `${reason}.`;
      return `${titles.length === 1 ? 'Title' : 'Titles'} ${titles.join(', ')}: ${sentence}`;
    })
    .join(' ');
}

/** A startup sync of several titles in which some, or all, failed. */
class StartupSyncError extends CommandError {
  readonly failedTitles: readonly number[];

  constructor(failures: readonly TitleSyncFailure[], attempted: number) {
    // The next step is the same for every title, so it is said once, and
    // only for a failure to reach eCFR: running the update again does not
    // help with a document this version cannot read.
    const retry = failures.some(({ error }) => error instanceof CommandError);
    const [shared, ...others] = new Set(failures.map(reasonWithoutTitle));
    let text = describeFailures(failures);
    if (shared !== undefined && others.length === 0) {
      // One shared reason needs no list of numbers: either it was every
      // title, or the startup warning's `titles` field carries them.
      const everyTitle = attempted > 1 && failures.length === attempted;
      text = everyTitle ? `all ${attempted} titles failed: ${shared}` : shared;
    }
    super(`${text}${retry ? ` ${SYNC_NEXT_STEP}` : ''}`, EXIT.ERROR);
    this.failedTitles = failures.map(({ title }) => title);
  }
}

/** Injectable dependencies (tests supply an offline eCFR client). */
export interface EnsureIndexDeps {
  readonly createEcfr?: () => EcfrApi;
  /** The moment ages are judged at; now by default. See {@link indexCoverage}. */
  readonly asOf?: number;
}

/**
 * Keep an index built for chosen titles at those titles while `CFR_TITLES`
 * is not set. Without this, one plain search would download all the others.
 */
export function withChosenTitles(store: Store, config: AppConfig): AppConfig {
  const chosen = config.titlesUnset === true ? store.chosenTitles() : undefined;
  return chosen === undefined ? config : { ...config, titles: chosen, syncAllTitles: false };
}

/**
 * Say what a failed title means for later commands: only titles that were
 * synced become part of the remembered choice. It names the arguments, not a
 * whole command: the index may be in a container or at a `CFR_INDEX_PATH`.
 */
export function warnUnsavedTitles(store: Store, logger: Logger, failed: readonly number[]): void {
  const unsaved = failed.filter((title) => store.countSections(title) === 0);
  if (unsaved.length === 0 || store.activeTitleCatalog() !== undefined) return;
  const effect =
    store.chosenTitles() === undefined
      ? 'no choice of titles is saved, so commands without CFR_TITLES cover all titles (about 2 GB)'
      : `commands without CFR_TITLES leave out Title ${unsaved.join(', ')}, which did not download`;
  const updates = unsaved.map((title) => `\`update --title ${title}\``).join(', then ');
  logger.warn(
    `${effect}. To add what is missing, run cfr-free again the same way with ${updates}, ` +
      'and the same CFR_INDEX_PATH or container',
  );
}

/** Renew the titles eCFR has not changed; returns the ones to download. */
async function changedTitles(
  store: Store,
  logger: Logger,
  ecfr: EcfrApi,
  titles: readonly number[],
): Promise<readonly number[]> {
  if (titles.every((title) => store.countSections(title) === 0)) return titles;
  try {
    const latest = await ecfr.getLatestIssueDates();
    const changed = titles.filter((title) => !renewIfUnchanged(store, title, latest.get(title)));
    logger.info('checked titles for changes', { checked: titles.length, changed: changed.length });
    return changed;
  } catch {
    // The sync that follows makes the same request and reports its failure.
    return titles;
  }
}

/** The titles one startup sync covers, in sync order; see {@link syncAllTitles}. */
async function titlesToSync(
  store: Store,
  config: AppConfig,
  logger: Logger,
  ecfr: EcfrApi,
  onlyThese?: readonly number[],
  asOf?: number,
): Promise<readonly number[]> {
  let only = onlyThese;
  let selected = config.titles;
  if (config.syncAllTitles === true) {
    selected = (await withUpstreamGuidance(() => ecfr.getSyncTitles(), logger, SYNC_NEXT_STEP))
      .active;
    store.saveActiveTitleCatalog(selected);
    if (only !== undefined) {
      only = titleReadiness(store, config, asOf)
        .filter((entry) => entry.needsSync)
        .map((entry) => entry.title);
    }
  }
  const ordered = titleSyncOrder(selected, config.syncAllTitles === true);
  return only === undefined ? ordered : ordered.filter((title) => only.includes(title));
}

/**
 * Sync configured titles sequentially with one shared eCFR client. The full
 * catalog runs in ascending order. Explicit lists put Title 38 first when
 * included. A multi-title run attempts the remaining titles after a failure,
 * then throws one error naming each failed title and its reason. Successful
 * titles stay committed.
 *
 * `options.only` narrows the run to a subset — the startup readiness path
 * syncs exactly the titles that are missing or stale, so a fresh Title 38
 * is not re-downloaded to prepare a missing Title 32 (issue #314) — and
 * defaults to every configured title.
 *
 * Module-private on purpose: the only callers are the two `ensureIndex`
 * call sites in this file — the initial sync of an empty store, and the
 * readiness refresh that narrows to the missing or stale titles. The
 * background refresh schedulers (`serve`, `mcp`) do NOT call this function;
 * they go through `syncInWorker`, which runs `runSyncCommand` in a worker
 * thread over the same `config.titles` in the same `titleSyncOrder`, so the
 * periodic refresh already covers every configured title.
 */
async function syncAllTitles(
  store: Store,
  config: AppConfig,
  logger: Logger,
  deps: EnsureIndexDeps = {},
  options: { readonly only?: readonly number[] } = {},
): Promise<void> {
  const ecfr = (deps.createEcfr ?? createEcfrApi)();
  const covered = await titlesToSync(store, config, logger, ecfr, options.only, deps.asOf);
  const single = config.syncAllTitles !== true && covered.length === 1;
  const titles = await changedTitles(store, logger, ecfr, covered);
  if (titles.length === 0) return;
  const failures: TitleSyncFailure[] = [];
  logger.syncProgress?.start(titles.length, store.storeSummary().provisions === 0);
  try {
    for (const title of titles) {
      logger.syncProgress?.begin(title);
      try {
        const nextStep = single ? SYNC_NEXT_STEP : '';
        await syncWithGuidance({ ecfr, store, logger, title }, logger, nextStep);
      } catch (error) {
        failures.push({ title, error });
        if (single) throw error;
        logger.warn('could not sync configured CFR title', { title });
      }
    }
  } finally {
    const failed = failures.map((failure) => failure.title);
    logger.syncProgress?.end(failed);
    warnUnsavedTitles(store, logger, failed);
  }
  if (failures.length > 0) throw new StartupSyncError(failures, titles.length);
}

/**
 * The titles a failed refresh warning names: only those that failed. When
 * the title list itself could not be read, no title was attempted, so none
 * is named.
 */
function failedTitles(
  error: unknown,
  config: AppConfig,
  attempted: readonly number[],
): { titles?: readonly number[] } {
  if (error instanceof StartupSyncError) return { titles: error.failedTitles };
  return config.syncAllTitles === true ? {} : { titles: attempted };
}

/** One JSON log line's fields, or null for anything else (a crash trace, say). */
function parseLogLine(line: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(line);
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Pass a refresh worker's stderr on to the parent's log.
 *
 * The JSON log wraps the output as it arrives. A person at a terminal gets
 * each warning and error as if the parent had raised it, so a refresh that
 * succeeds with provisions missing still says so; routine records are left
 * out there, as everywhere else.
 */
function forwardWorkerLog(stderr: Readable, logger: Logger): void {
  if (logger.syncProgress === undefined) {
    stderr.on('data', (chunk: Buffer) => {
      const line = String(chunk).trim();
      if (line.length === 0) return;
      // An error stays an error, or CFR_LOG_LEVEL=error would drop the only
      // record of which request failed.
      const isError = line.split('\n').some((entry) => parseLogLine(entry)?.['level'] === 'error');
      logger[isError ? 'error' : 'warn']('refresh worker', { detail: line });
    });
    return;
  }
  createInterface({ input: stderr }).on('line', (line) => {
    if (line.trim() === '') return;
    const record = parseLogLine(line);
    if (record === null || typeof record['message'] !== 'string') {
      logger.warn('refresh worker', { detail: line });
      return;
    }
    const { level, message, ...fields } = record;
    if (level === 'warn' || level === 'error') logger[level](message as string, fields);
  });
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
 * `startupAt` prepares only the titles that are missing, or were stale at that
 * moment, as startup does. `stop` ends the worker early: titles already committed stay, and the
 * one in progress rolls back. If it was given before the call, no worker starts.
 *
 * `workerUrl` exists so tests can substitute a data-URL worker; production
 * uses the compiled sibling of this module.
 */
export function syncInWorker(
  config: AppConfig,
  logger: Logger,
  options: { workerUrl?: URL; startupAt?: number; stop?: AbortSignal } = {},
): Promise<void> {
  const { startupAt, stop } = options;
  // An abort that has already happened fires no event.
  if (stop?.aborted === true) return Promise.reject(new Error('refresh stopped before it started'));
  return new Promise((resolve, reject) => {
    const worker = new Worker(options.workerUrl ?? new URL('./sync-worker.js', import.meta.url), {
      workerData: {
        indexPath: config.indexPath,
        titles: config.syncAllTitles === true ? 'all' : config.titles.join(','),
        logLevel: config.logLevel,
        ...(startupAt === undefined
          ? {}
          : { startup: { maxAgeDays: config.maxAgeDays, at: startupAt } }),
      },
      // Pipe the worker's stderr into the parent's structured log: the
      // worker logs its sync progress there.
      stderr: true,
    });
    if (worker.stderr !== null) forwardWorkerLog(worker.stderr, logger);
    const end = (): void => void worker.terminate();
    stop?.addEventListener('abort', end, { once: true });
    worker.on('message', (message: { ok: boolean; message?: string }) => {
      if (!message.ok) {
        logger.error('refresh worker reported failure', { message: message.message ?? null });
      }
    });
    worker.on('error', reject);
    worker.on('exit', (code) => {
      stop?.removeEventListener('abort', end);
      if (code === 0) resolve();
      else reject(new Error(`refresh worker exited with code ${code}`));
    });
  });
}

/**
 * The titles the index should hold now. A server keeps only the user's
 * settings and asks this at each use, because another process may change
 * what the index records while it runs. An explicit `CFR_TITLES` never moves.
 */
export function currentTitles(store: Store, config: AppConfig): readonly number[] {
  const { titles, syncAllTitles } = withChosenTitles(store, config);
  return syncAllTitles === true ? (store.activeTitleCatalog() ?? titles) : titles;
}

/** One configured title's startup readiness facts. */
interface TitleReadiness {
  /** The configured title number. */
  readonly title: number;
  /** True when the title has rows; false means it was never indexed. */
  readonly held: boolean;
  /** True when the title has no rows, or its freshness record is missing or aged past `maxAgeDays`. */
  readonly needsSync: boolean;
}

/**
 * Readiness facts for every CONFIGURED title, from the per-title metadata
 * and rows the sync already maintains — no new schema (issue #314).
 *
 * The freshness record read is `title.<N>.synced_at`, or the legacy
 * unprefixed `synced_at` for Title 38 — the exact key rule
 * `CFRService.indexFreshness` uses, so startup and the status surfaces can
 * never disagree about one title's age. A title with no rows needs a sync
 * whether or not a record survived for it.
 */
function titleReadiness(store: Store, config: AppConfig, now = Date.now()): TitleReadiness[] {
  const maxAgeMs = config.maxAgeDays * 24 * 60 * 60 * 1000;
  return currentTitles(store, config).map((title) => {
    const held = store.holdsTitle(title);
    const syncedAt = store.getMeta(
      (title === DEFAULT_TITLE ? '' : `title.${title}.`) + 'synced_at',
    );
    const ageMs = syncedAt === null ? Number.NaN : now - Date.parse(syncedAt);
    const stale = syncedAt === null || !Number.isFinite(ageMs) || ageMs > maxAgeMs;
    return { title, held, needsSync: !held || stale };
  });
}

/**
 * The same readiness facts, as coverage of the configured titles.
 *
 * `asOf` is the moment ages are judged at. A startup build passes its own
 * start, so a title it has just synced counts as current even with
 * `CFR_MAX_AGE_DAYS=0`; otherwise that build would never be finished.
 */
export function indexCoverage(store: Store, config: AppConfig, asOf?: number): IndexCoverage {
  const readiness = titleReadiness(store, config, asOf);
  return {
    expected: readiness.map((entry) => entry.title),
    missing: readiness.filter((entry) => !entry.held).map((entry) => entry.title),
    needsSync: readiness.some((entry) => entry.needsSync),
    allTitles: withChosenTitles(store, config).syncAllTitles === true,
  };
}

/**
 * Guarantee a usable index before serving.
 *
 * Readiness is decided PER CONFIGURED TITLE (`CFR_TITLES`), never from the
 * serving title's status alone: a fresh Title 38 must not mask a configured
 * Title 32 that was never indexed (issue #314).
 *
 * Policy (delivery log §10 #2, extended by #314): sync before serving — with
 * auto-sync on, every configured title that is missing or stale is synced
 * (only those titles, in `titleSyncOrder`); if a refresh fails but rows
 * exist, serve the stale index with a warning; with auto-sync off, never
 * invent data — a missing configured title is reported by a warning that
 * names it, and the store still starts because it holds rows; if there are
 * no rows at all, fail with an actionable error.
 *
 * @throws {CommandError} (exit 3) when the index is empty and auto-sync is
 *   off; `CommandError` (exit 1) when the initial sync fails and the index
 *   is still empty.
 */
export async function ensureIndex(
  store: Store,
  configured: AppConfig,
  logger: Logger,
  deps: EnsureIndexDeps = {},
): Promise<Freshness> {
  const config = withChosenTitles(store, configured);
  // Whole-store emptiness, one statement: a title-scoped count would call a
  // store indexed for a CFR_TITLES list without 38 empty and either
  // re-sync every boot or refuse to start (review finding F3).
  if (store.storeSummary().provisions === 0) {
    if (!config.autoSync) {
      throw new CommandError(
        `index at ${config.indexPath} is empty — run \`cfr-free update\` first`,
        EXIT.INDEX_UNAVAILABLE,
      );
    }
    logger.info('index empty, running initial sync', { index: config.indexPath });
    try {
      await syncAllTitles(store, config, logger, deps);
      return 'synced';
    } catch (error) {
      if (store.storeSummary().provisions === 0) throw error;
      logger.warn('initial sync incomplete, serving indexed titles', {
        message: error instanceof Error ? error.message : String(error),
        ...(error instanceof StartupSyncError ? { titles: error.failedTitles } : {}),
      });
      return 'stale';
    }
  }

  // Per-configured-title readiness (issue #314): the serving title's own
  // status used to be the WHOLE decision, so a fresh Title 38 reported
  // `fresh` while a configured Title 32 had no rows and no freshness
  // record — and was never prepared. The facts come from the per-title
  // metadata the sync already writes and the per-title row counts.
  const readiness = titleReadiness(store, config, deps.asOf);
  const missing = readiness.filter((entry) => !entry.held).map((entry) => entry.title);
  const needsSync = readiness.filter((entry) => entry.needsSync).map((entry) => entry.title);

  if (config.autoSync && needsSync.length > 0) {
    logger.info('configured titles missing or stale, refreshing', {
      titles: needsSync,
      maxAgeDays: config.maxAgeDays,
    });
    try {
      await syncAllTitles(store, config, logger, deps, { only: needsSync });
      return 'synced';
    } catch (error) {
      logger.warn('refresh failed, serving existing index', {
        message: error instanceof Error ? error.message : String(error),
        ...failedTitles(error, config, needsSync),
      });
      return 'stale';
    }
  }

  if (missing.length > 0) {
    // Auto-sync is off: report the gap honestly without inventing data and
    // without calling the rest of the store empty — the titles that ARE
    // indexed stay served, and the warning names exactly the ones that are
    // not. A stale-but-complete index keeps starting `fresh` (unchanged
    // contract); only an absent configured title changes the verdict.
    logger.warn('configured titles are missing from the index', {
      titles: missing,
      index: config.indexPath,
      advice: 'run `cfr-free update` to build them',
    });
    return 'stale';
  }

  return 'fresh';
}
