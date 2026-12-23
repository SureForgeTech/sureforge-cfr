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
    await ensureIndex(store, config, logger, deps);
    const { provisions, titles } = store.storeSummary();
    // Titles can sit on different issue dates; the oldest is the only one
    // that is true of all of them.
    const oldest = titles
      .map(
        (title) =>
          store.getMeta(`title.${title}.issue_date`) ??
          // An index from before the per-title keys has only this one.
          (title === DEFAULT_TITLE ? store.getMeta('issue_date') : null),
      )
      .filter((date) => date !== null)
      .sort()[0];
    const dated = oldest === undefined ? '' : `, current through ${oldest}`;
    out(
      `Ready: ${count(provisions, 'provision')} in ${count(titles.length, 'title')}${dated}.\n\n`,
    );
    out(NEXT_STEPS);
  } finally {
    store.close();
  }
}
