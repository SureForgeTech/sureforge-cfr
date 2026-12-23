import { titleSyncOrder, type AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { Store, type TitleScope } from '../core/store.js';
import type { SyncDeps, SyncReport } from '../core/sync.js';
import { createEcfrApi, syncWithGuidance, type EnsureIndexDeps } from './ensure-index.js';

interface TitleSyncFailure {
  readonly title: number;
  readonly error: unknown;
}

/** The failed titles grouped by reason, so one outage reads as one reason. */
function describeFailures(failures: readonly TitleSyncFailure[]): string {
  const byReason = new Map<string, number[]>();
  for (const { title, error } of failures) {
    const reason = error instanceof Error ? error.message : String(error);
    byReason.set(reason, [...(byReason.get(reason) ?? []), title]);
  }
  return [...byReason]
    .map(([reason, titles]) => `Title ${titles.join(', ')}: ${reason}`)
    .join('; ');
}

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
  const selected = scope ?? (config.syncAllTitles === true ? 'all' : undefined);
  let titles: readonly number[];
  if (selected === 'all') {
    const catalog = await ecfr.getSyncTitles();
    titles = catalog.active;
    for (const title of catalog.reserved) logger.info('skipping reserved CFR title', { title });
  } else {
    titles = selected === undefined ? config.titles : [selected];
  }
  // allowSchemaUpgrade: sync adopts an older on-disk schema in place
  // (transactionally, rows preserved) and then wholesale-rebuilds every
  // row, instead of refusing to open the very file it exists to rebuild.
  // Downgrades still fail inside open().
  const store = Store.open(config.indexPath, { allowSchemaUpgrade: true });
  try {
    if (selected === 'all') store.saveActiveTitleCatalog(titles);
    const ordered = titleSyncOrder(titles, selected === 'all');
    logger.syncProgress?.start(ordered.length, store.storeSummary().provisions === 0);
    const { reports, failures } = await syncTitles(ordered, { ecfr, store, logger });
    logger.syncProgress?.end(failures.map((failure) => failure.title));
    const [first] = failures;
    if (first === undefined) return reports;
    if (selected !== 'all' && titles.length === 1) throw first.error;
    throw new SyncBatchError(reports, failures);
  } finally {
    store.close();
  }
}
