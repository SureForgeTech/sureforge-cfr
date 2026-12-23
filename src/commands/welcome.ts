import type { AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { DEFAULT_TITLE, Store } from '../core/store.js';
import { VERSION } from '../version.js';
import { ensureIndex, type EnsureIndexDeps } from './ensure-index.js';

const NEXT_STEPS = `What you can do now:
  cfr-free serve                  Search and read in your web browser
  cfr-free search "sick leave"    Search here in the terminal
  cfr-free mcp install            Connect to Claude, Cursor, Windsurf or VS Code
  cfr-free update                 Get the latest regulations
  cfr-free help                   See every command
`;

/** `1 provision`, `227,000 provisions`. */
function count(value: number, noun: string): string {
  return `${value.toLocaleString('en-US')} ${noun}${value === 1 ? '' : 's'}`;
}

/**
 * The oldest issue date among the held titles: titles can sit on different
 * dates, and the oldest is the only one that is true of all of them.
 */
function oldestIssueDate(store: Store, titles: readonly number[]): string | undefined {
  return titles
    .map(
      (title) =>
        store.getMeta(`title.${title}.issue_date`) ??
        // An index from before the per-title keys has only this one.
        (title === DEFAULT_TITLE ? store.getMeta('issue_date') : null),
    )
    .filter((date) => date !== null)
    .sort()[0];
}

/**
 * Bare `cfr-free` typed by a person at a terminal: prepare the index, say
 * what is ready and what to do next, then exit.
 *
 * An MCP client talks over pipes, so it never reaches this command: without
 * a terminal, bare `cfr-free` is still the MCP server.
 */
export async function runWelcomeCommand(
  config: AppConfig,
  logger: Logger,
  out: (chunk: string) => void,
  deps: EnsureIndexDeps = {},
): Promise<void> {
  out(`cfr-free ${VERSION} — U.S. federal regulations, searchable on this computer\n\n`);
  const store = Store.open(config.indexPath, { allowSchemaUpgrade: true });
  try {
    const freshness = await ensureIndex(store, config, logger, deps);
    // One snapshot: a refresh in another process commits rows and dates
    // together, and the count must not sit beside the next revision's date.
    const { provisions, titles, oldest } = store.readSnapshot(() => {
      const summary = store.storeSummary();
      return { ...summary, oldest: oldestIssueDate(store, summary.titles) };
    });
    const dated = oldest === undefined ? '' : `, current through ${oldest}`;
    const held = `${count(provisions, 'provision')} in ${count(titles.length, 'title')}${dated}`;
    out(
      freshness === 'stale'
        ? `Usable, but some titles are missing or out of date: ${held}.\n` +
            'Run `cfr-free update` to finish.\n\n'
        : `Ready: ${held}.\n\n`,
    );
    out(NEXT_STEPS);
  } finally {
    store.close();
  }
}
