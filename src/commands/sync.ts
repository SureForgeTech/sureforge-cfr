import { titleSyncOrder, type AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { Store, type TitleScope } from '../core/store.js';
import type { SyncDeps, SyncReport } from '../core/sync.js';
import {
  createEcfrApi,
  describeFailures,
  syncWithGuidance,
  warnUnsavedTitles,
  withChosenTitles,
  withUpstreamGuidance,
  type EnsureIndexDeps,
  type TitleSyncFailure,
} from './ensure-index.js';

/** An all-titles sync may commit some titles even when others failed. */
export class SyncBatchError extends Error {
  override readonly name = 'SyncBatchError';
  constructor(
    readonly reports: readonly SyncReport[],
    readonly failures: readonly TitleSyncFailure[],
  ) {
    super(`some CFR titles failed to sync: ${describeFailures(failures)}`);
  }
}

/** Sync each title in turn; one title's failure does not stop the next. */
async function syncTitles(
  titles: readonly number[],
  deps: Omit<SyncDeps, 'title'>,
): Promise<{ reports: SyncReport[]; failures: TitleSyncFailure[] }> {
  const reports: SyncReport[] = [];
  const failures: TitleSyncFailure[] = [];
  for (const title of titles) {
    deps.logger.syncProgress?.begin(title);
    // No next step: the reader IS `cfr-free update`, so telling them to run
    // `cfr-free update` again would be circular. The advice that comes with
    // the failure says what to do instead.
    try {
      reports.push(await syncWithGuidance({ ...deps, title }, deps.logger, ''));
    } catch (error) {
      failures.push({ title, error });
    }
  }
  return { reports, failures };
}

/**
 * `cfr-free update` — force a full rebuild of the local index.
 *
 * Every `config.titles` entry is synced SEQUENTIALLY, in ascending order: each sync commits its own title's rows
 * and meta in one transaction before the next title starts, so a failure
 * in a later title leaves the earlier titles' fresh rows committed. One
 * shared eCFR client serves all titles — its document memo is keyed by
 * title+date, so no document is fetched twice.
 */
export async function runSyncCommand(
  config: AppConfig,
  logger: Logger,
  deps: EnsureIndexDeps = {},
  scope?: TitleScope,
): Promise<SyncReport[]> {
  const ecfr = (deps.createEcfr ?? createEcfrApi)();
  // allowSchemaUpgrade: sync adopts an older on-disk schema in place
  // (transactionally, rows preserved) and then wholesale-rebuilds every
  // row, instead of refusing to open the very file it exists to rebuild.
  // Downgrades still fail inside open().
  const store = Store.open(config.indexPath, { allowSchemaUpgrade: true });
  try {
    const { titles: configured, syncAllTitles } = withChosenTitles(store, config);
    const selected = scope ?? (syncAllTitles === true ? 'all' : undefined);
    let titles: readonly number[];
    if (selected === 'all') {
      const catalog = await withUpstreamGuidance(() => ecfr.getSyncTitles(), logger, '');
      titles = catalog.active;
      for (const title of catalog.reserved) logger.info('skipping reserved CFR title', { title });
      store.saveActiveTitleCatalog(titles);
    } else {
      titles = selected === undefined ? configured : [selected];
    }
    const ordered = titleSyncOrder(titles, selected === 'all');
    logger.syncProgress?.start(ordered.length, store.storeSummary().provisions === 0);
    const { reports, failures } = await syncTitles(ordered, { ecfr, store, logger });
    const failed = failures.map((failure) => failure.title);
    logger.syncProgress?.end(failed);
    warnUnsavedTitles(store, logger, failed);
    const [first] = failures;
    if (first === undefined) return reports;
    if (selected !== 'all' && titles.length === 1) throw first.error;
    throw new SyncBatchError(reports, failures);
  } finally {
    store.close();
  }
}
