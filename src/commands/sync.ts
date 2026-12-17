import { titleSyncOrder, type AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { Store, type TitleScope } from '../core/store.js';
import type { SyncReport } from '../core/sync.js';
import { createEcfrApi, syncWithGuidance, type EnsureIndexDeps } from './ensure-index.js';

interface TitleSyncFailure {
  readonly title: number;
  readonly error: unknown;
}

/** An all-titles sync may commit some titles even when others failed. */
export class SyncBatchError extends Error {
  override readonly name = 'SyncBatchError';
  constructor(
    readonly reports: readonly SyncReport[],
    readonly failures: readonly TitleSyncFailure[],
  ) {
    super('some CFR titles failed to sync');
  }
}

/**
 * `cfr-free sync` — force a full rebuild of the local index.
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
  // allowSchemaUpgrade: sync's whole job is a wholesale rebuild, so it may
  // adopt an older on-disk schema version (syncIndex repopulates every row,
  // including the section_references edges) instead of refusing to open the
  // very file it exists to rebuild. Downgrades still fail inside open().
  const store = Store.open(config.indexPath, { allowSchemaUpgrade: true });
  try {
    if (selected === 'all') store.saveActiveTitleCatalog(titles);
    const reports: SyncReport[] = [];
    const failures: TitleSyncFailure[] = [];
    for (const title of titleSyncOrder(titles, selected === 'all')) {
      // No next step: the reader IS `cfr-free sync`, so telling them to run
      // `cfr-free sync` again would be circular. The advice that comes with
      // the failure says what to do instead.
      try {
        reports.push(await syncWithGuidance({ ecfr, store, logger, title }, logger, ''));
      } catch (error) {
        if (selected !== 'all' && titles.length === 1) throw error;
        failures.push({ title, error });
      }
    }
    if (failures.length > 0) throw new SyncBatchError(reports, failures);
    return reports;
  } finally {
    store.close();
  }
}
