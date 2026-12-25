import { chmodSync, realpathSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Logger } from '../logger.js';
import type { IndexAvailability } from '../mcp/tool-result.js';

/**
 * Prepares the index behind a running MCP server.
 *
 * A first download takes minutes, and an MCP client gives up on a server
 * that has not answered its handshake long before that. So the server
 * connects first, the download runs in a worker thread, and every tool call
 * asks here whether the index can answer yet.
 */

/** What the index holds now, compared with the configured titles. */
export interface IndexCoverage {
  readonly expected: readonly number[];
  /** Configured titles with no rows. */
  readonly missing: readonly number[];
  /** True when any configured title is missing or stale. */
  readonly needsSync: boolean;
  /** True when every active title is configured, not a choice of them. */
  readonly allTitles: boolean;
}

export interface IndexPreparationDeps {
  readonly coverage: () => IndexCoverage;
  /** Downloads whatever is missing or stale, title by title; undefined with auto-sync off. */
  readonly build: (() => Promise<void>) | undefined;
  /** Claims the build for this process; null while another process holds it. */
  readonly tryLock: () => (() => void) | null;
  readonly logger: Logger;
  /** Aborted once the server ends: the store may be closed, so nothing reads it after that. */
  readonly stop?: AbortSignal;
  readonly now?: () => number;
  /** Pause between two looks at a build another process is running. */
  readonly waitForOther?: () => Promise<unknown>;
}

const FIRST_RETRY_MS = 60_000;
const MAX_RETRY_MS = 60 * 60_000;
const OTHER_BUILD_POLL_MS = 2_000;
const SQLITE_BUSY = 5;

/**
 * Claim the build of the index at `indexPath`, or return null when another
 * process has it.
 *
 * The claim is SQLite's own file lock on a small file beside the index, so
 * the operating system drops it when its process dies, however it dies. The
 * index itself stays unlocked and readable. The index must exist: its real
 * path is used, so a symbolic link to it gives the same lock.
 */
export function tryBuildLock(indexPath: string): (() => void) | null {
  const lockPath = `${realpathSync(indexPath)}.build-lock`;
  const lock = new DatabaseSync(lockPath);
  try {
    lock.exec('PRAGMA busy_timeout = 0');
    lock.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    lock.close();
    if ((Number((error as { errcode?: unknown }).errcode) & 0xff) === SQLITE_BUSY) return null;
    throw error;
  }
  try {
    chmodSync(lockPath, 0o600);
  } catch {
    // Some filesystems lack POSIX modes; the file holds no data.
  }
  return () => lock.close();
}

/** Run a scheduled refresh under the build lock; it skips its turn while another process builds. */
export async function withBuildLock(indexPath: string, work: () => Promise<void>): Promise<void> {
  const release = tryBuildLock(indexPath);
  if (release === null) {
    throw new Error('skipped: another cfr-free process is preparing this index');
  }
  try {
    await work();
  } finally {
    release();
  }
}

/**
 * The command that downloads `titles`, for a person to type. It names them,
 * because a terminal does not have the `CFR_TITLES` an MCP app sets, and it
 * goes through npx, because that install puts no `cfr-free` on the PATH.
 */
export function updateCommand(titles: readonly number[], allTitles = false): string {
  const [first, ...others] = titles;
  if (allTitles || first === undefined) return '`npx -y cfr-free update --title all`';
  const rest = others.length === 0 ? '' : ` (then the same for ${others.join(', ')})`;
  return `\`npx -y cfr-free update --title ${first}\`${rest}`;
}

function elapsed(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** Start preparing the index if it needs it; the result says whether it can answer. */
export function prepareIndex(deps: IndexPreparationDeps): () => IndexAvailability {
  const now = deps.now ?? Date.now;
  const waitForOther =
    deps.waitForOther ?? (() => sleep(OTHER_BUILD_POLL_MS, undefined, { ref: false }));
  let running = false;
  // Set once nothing is owed. It only stops further builds: another process may
  // add titles later, and downloads them itself, but they are still reported.
  let complete = false;
  // True while another process holds the build.
  let waiting = false;
  // Rows held before this build are still served, with a notice.
  let heldRows = false;
  let startedAt = 0;
  let endedAt = 0;
  let retryMs = FIRST_RETRY_MS;

  const run = async (): Promise<void> => {
    let release = deps.tryLock();
    while (release === null) {
      waiting = true;
      await waitForOther();
      release = deps.tryLock();
    }
    waiting = false;
    try {
      // The process that held the lock may have finished the work.
      if (deps.stop?.aborted !== true && deps.coverage().needsSync) await deps.build?.();
    } finally {
      release();
    }
  };

  const start = ({ expected, missing }: IndexCoverage): void => {
    running = true;
    heldRows = missing.length < expected.length;
    startedAt = now();
    void run()
      .then(() => {
        if (deps.stop?.aborted === true) return;
        complete = !deps.coverage().needsSync;
        deps.logger.info('index preparation ended', { elapsedMs: now() - startedAt });
      })
      .catch((error: unknown) => {
        if (deps.stop?.aborted === true) return;
        deps.logger.warn('index preparation failed', {
          message: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        running = false;
        endedAt = now();
      });
  };

  const describe = ({ expected, missing, allTitles }: IndexCoverage): IndexAvailability => {
    const ready = expected.length - missing.length;
    const progress = `${ready} of ${expected.length} CFR titles ready`;
    const other = waiting
      ? 'Another cfr-free process is preparing this index; this one goes on when it is done. '
      : '';
    if (running && !heldRows) {
      return {
        kind: 'preparing',
        message:
          `The regulation index is still preparing: ${progress} after ${elapsed(now() - startedAt)}. ` +
          other +
          'This is not a search result. The first download of every title usually takes a few ' +
          'minutes. Tell the user, wait, then call this tool again.',
      };
    }
    // A finished build is not retried, so then say only what is absent.
    if (ready === 0 && !complete) {
      return {
        kind: 'preparing',
        message:
          'The regulation index could not be downloaded, so there is no answer yet. Check the ' +
          'connection to www.ecfr.gov and the free disk space (every title needs about 2 GB), ' +
          'then call this tool again later: cfr-free retries by itself, waiting longer after ' +
          `each failure. Running ${updateCommand(missing, allTitles)} in a terminal shows the ` +
          'reason. If the app sets CFR_INDEX_PATH, set it there too.',
      };
    }
    return {
      kind: 'partial',
      message:
        `INCOMPLETE INDEX: ${progress}. ` +
        (running
          ? `The rest are still being prepared. ${other}`
          : `The rest are not in this index; run ${updateCommand(missing, allTitles)} in a ` +
            'terminal, with CFR_INDEX_PATH set if the app sets it. ') +
        'A provision not found here may still exist. ' +
        `Titles not covered: ${missing.join(', ')}.`,
    };
  };

  const first = deps.coverage();
  if (first.needsSync && deps.build !== undefined) start(first);
  else complete = true;

  return () => {
    const coverage = deps.coverage();
    if (!running && !coverage.needsSync) complete = true;
    if (!running && !complete && now() - endedAt >= retryMs) {
      retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
      start(coverage);
    }
    // Stale rows are served while a refresh is owed: answers carry their own
    // staleness flags.
    return coverage.missing.length === 0 ? { kind: 'ready' } : describe(coverage);
  };
}
