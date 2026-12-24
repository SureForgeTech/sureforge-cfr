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
  /** Downloads whatever is missing or stale, one committed title at a time. */
  readonly build: () => Promise<void>;
  readonly logger: Logger;
  readonly now?: () => number;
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
  const first = deps.coverage();
  if (!first.needsSync) return () => ({ kind: 'ready' });

  // Rows held before this build are still served, with a notice.
  const heldRows = first.missing.length < first.expected.length;
  const startedAt = now();
  let running = true;
  void deps
    .build()
    .catch((error: unknown) => {
      deps.logger.warn('index preparation failed', {
        message: error instanceof Error ? error.message : String(error),
      });
    })
    .finally(() => {
      running = false;
    });

  return () => {
    const { expected, missing, allTitles } = deps.coverage();
    if (missing.length === 0) return { kind: 'ready' };
    const ready = expected.length - missing.length;
    const progress = `${ready} of ${expected.length} CFR titles ready`;
    if (running && !heldRows) {
      return {
        kind: 'preparing',
        message:
          `The regulation index is still preparing: ${progress} after ${elapsed(now() - startedAt)}. ` +
          'This is not a search result. The first download of every title usually takes a few ' +
          'minutes. Tell the user, wait, then call this tool again.',
      };
    }
    if (ready === 0) {
      return {
        kind: 'preparing',
        message:
          'The regulation index could not be downloaded, so there is no answer. Check the ' +
          'connection to www.ecfr.gov and the free disk space (every title needs about 2 GB), ' +
          `then run ${updateCommand(missing, allTitles)} in a terminal: it shows the reason. ` +
          'If the app sets CFR_INDEX_PATH, set it there too.',
      };
    }
    return {
      kind: 'partial',
      message:
        `INCOMPLETE INDEX: ${progress}. ` +
        (running
          ? 'The rest are still downloading. '
          : `The rest could not be downloaded; run ${updateCommand(missing, allTitles)} in a ` +
            'terminal, with CFR_INDEX_PATH set if the app sets it. ') +
        'A provision not found here may still exist. ' +
        `Titles not covered: ${missing.join(', ')}.`,
    };
  };
}
