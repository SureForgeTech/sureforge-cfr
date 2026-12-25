import type { LogFields, Logger, SyncProgress } from './logger.js';

/** The slice of a TTY write stream the terminal logger needs. */
export interface TerminalStream {
  write(chunk: string): unknown;
  /** Current width; read on every draw so a resized window is respected. */
  readonly columns?: number;
}

export interface TerminalLoggerOptions {
  /** Redraw one progress line in place. Off for terminals that cannot (`TERM=dumb`). */
  readonly animate?: boolean;
  readonly now?: () => number;
}

/**
 * Records that say nothing new to a person at a terminal: each is followed
 * by a plain-language line about the same event (the command's own error,
 * the progress summary, or the refresh failure). The JSON log keeps them.
 */
export const REPEATED_RECORDS: ReadonlySet<string> = new Set([
  'eCFR request failed',
  'could not sync configured CFR title',
]);

/**
 * An upstream failure's own `message` field replaces the record's name in
 * the JSON log, so one read back from the refresh worker is known by the
 * request it names. The worker's failure message gives the plain reason.
 */
function repeatsPlainLine(message: string, fields: LogFields = {}): boolean {
  return (
    REPEATED_RECORDS.has(message) ||
    (typeof fields['url'] === 'string' && typeof fields['kind'] === 'string')
  );
}

const BAR_WIDTH = 24;
const TITLES_SHOWN = 8;
/** Above this many titles a download takes minutes, so the reader is told. */
const LONG_SYNC_TITLES = 10;

/** `Title 5`, `Titles 5, 6`, or `Titles 1, 2, … and 41 more`. */
function nameTitles(titles: readonly number[]): string {
  const shown = titles.slice(0, TITLES_SHOWN).join(', ');
  const rest = titles.length - TITLES_SHOWN;
  return `${titles.length === 1 ? 'Title' : 'Titles'} ${shown}${rest > 0 ? ` and ${rest} more` : ''}`;
}

function countTitles(count: number): string {
  return `${count} ${count === 1 ? 'title' : 'titles'}`;
}

function formatElapsed(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** One readable line for a warning or an error, without the JSON envelope. */
function formatRecord(label: string, message: string, fields: LogFields = {}): string {
  const details = ['message', 'detail', 'path', 'advice']
    .map((key) => fields[key])
    .filter((value): value is string => typeof value === 'string' && value !== '');
  const titles = fields['titles'];
  if (Array.isArray(titles) && titles.length > 0) details.push(nameTitles(titles as number[]));
  if (typeof fields['title'] === 'number') details.push(nameTitles([fields['title']]));
  // Plain text must not let a control or invisible formatting character
  // through to the terminal, where it could move the cursor, restyle the
  // screen or reorder the words.
  return `${label}: ${[message, ...details].join(' — ')}`.replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu,
    ' ',
  );
}

/**
 * A logger for a person watching a terminal.
 *
 * Warnings and errors become one plain line each, a sync becomes one
 * progress line, and the routine records are left out. Programs still get
 * the JSON lines from `createLogger`: this one is chosen only when stderr is
 * a terminal and `CFR_LOG_LEVEL` is not set.
 */
export function createTerminalLogger(
  stream: TerminalStream,
  options: TerminalLoggerOptions = {},
): Logger {
  const animate = options.animate ?? true;
  const now = options.now ?? Date.now;
  let line = '';
  let total = 0;
  let done = 0;
  let startedAt = 0;

  const clear = (): void => {
    if (line !== '') stream.write('\r\u001b[2K');
  };
  const print = (text: string): void => {
    clear();
    stream.write(`${text}\n${line}`);
  };
  const draw = (text: string): void => {
    if (!animate) return;
    clear();
    // A line that wraps cannot be cleared with one carriage return. Some
    // pseudo-terminals report no size at all as 0 columns.
    const columns = stream.columns === undefined || stream.columns <= 0 ? 80 : stream.columns;
    line = text.slice(0, columns - 1);
    stream.write(line);
  };

  const syncProgress: SyncProgress = {
    start: (titles, initial) => {
      total = titles;
      done = 0;
      startedAt = now();
      print(
        `${initial ? 'Downloading' : 'Updating'} federal regulations from eCFR.gov (${countTitles(titles)}).` +
          (titles > LONG_SYNC_TITLES
            ? ' This takes a few minutes and about 2 GB of disk space.'
            : ''),
      );
    },
    begin: (title) => {
      const filled = Math.floor((done / total) * BAR_WIDTH);
      done += 1;
      const bar = '#'.repeat(filled) + '-'.repeat(BAR_WIDTH - filled);
      draw(`  [${bar}] ${done} of ${total}  Title ${title}`);
    },
    end: (failed) => {
      clear();
      line = '';
      const succeeded = total - failed.length;
      // Nothing succeeded: the command's own error line says why.
      if (succeeded <= 0) return;
      print(`Done: ${countTitles(succeeded)} ready in ${formatElapsed(now() - startedAt)}.`);
      if (failed.length > 0) print(`Warning: could not update ${nameTitles(failed)}.`);
    },
  };

  const report =
    (label: string) =>
    (message: string, fields?: LogFields): void => {
      if (!repeatsPlainLine(message, fields)) print(formatRecord(label, message, fields));
    };

  return {
    debug: () => undefined,
    info: () => undefined,
    warn: report('Warning'),
    error: report('Error'),
    syncProgress,
  };
}
