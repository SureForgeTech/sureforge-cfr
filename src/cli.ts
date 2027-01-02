#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ConfigError, loadConfig, type AppConfig } from './config.js';
import { runMcpCommand } from './commands/mcp.js';
import { runMcpInstallCommand } from './commands/mcp-install.js';
import { runServeCommand } from './commands/serve.js';
import { runSyncCommand, SyncBatchError } from './commands/sync.js';
import { normalizePartNumber, PART_NUMBER_PATTERN } from './core/part-number.js';
import { ARCHIVE_FLOOR } from './core/archive.js';
import { formatExportReport, runExportCommand } from './commands/export.js';
import { formatSnapshotComparison, runCompareCommand } from './commands/compare.js';
import { formatCiteCheckReport, runCiteCheckCommand } from './commands/cite-check.js';
import { formatClauseReport, runClausesCommand, type ClausesFormat } from './commands/clauses.js';
import { formatRefsGraph, runRefsCommand } from './commands/refs.js';
import { formatDoctorReport, runDoctorCommand } from './commands/doctor.js';
import { formatIssueDiff, runDiffCommand } from './commands/diff.js';
import { formatSectionRedline, runRedlineCommand } from './commands/redline.js';
import { formatHistoricalSection, runHistoricalCommand } from './commands/historical.js';
import { formatGetSection, runGetCommand, type GetFormat } from './commands/get.js';
import { generateVibePrompt, generateVibeRules } from './commands/vibe.js';
import { runWelcomeCommand } from './commands/welcome.js';
import { runVibeUiCommand } from './commands/vibe-ui.js';
import { calculateCombinedRating, formatCombineResult } from './core/va-math.js';
import {
  formatSearchResults,
  formatSearchResultsJson,
  runSearchCommand,
} from './commands/search.js';
import { upstreamFailure } from './commands/upstream-guidance.js';
import { formatVerifyReport, runVerifyCommand } from './commands/verify.js';
import {
  SEARCH_QUERY_MAX_LENGTH,
  SEARCH_QUERY_MIN_LENGTH,
  validateSearchInput,
} from './core/service.js';
import { ServiceError } from './core/errors.js';
import type { SyncReport } from './core/sync.js';
import { CommandError, EXIT } from './exit-codes.js';
import { createLogger, type Logger } from './logger.js';
import { createTerminalLogger, type TerminalStream } from './terminal-logger.js';
import { VERSION } from './version.js';

/** The release that drops `sync`, the old name of `update` (owner, 2026-12-23). */
export const SYNC_REMOVED_IN = '0.2.8';

/** CLI usage text. */
export const USAGE = `cfr-free ${VERSION} — self-hosted Code of Federal Regulations research

Usage:
  cfr-free                Prepare the index and show what to do next (at a terminal)
  cfr-free [mcp]          Start the MCP server on stdio (default without a terminal)
  cfr-free mcp install    Configure MCP server in Cursor, Claude Desktop, Windsurf or VS Code
                            Options: --client <cursor|claude|windsurf|vscode|all>, --workspace, --print
  cfr-free vibe <subcommand> Developer & agent tooling suite (rules, prompt, ui, combine, playground)
                            Subcommands:
                              rules [--format cursor|claude|markdown] [--write]
                              prompt <adjudicator|researcher|ratings>
                              ui <rating-card|search-bar|citation-badge|evaluator> [--framework react|html] [--write] [--list]
                              combine <ratings...> (38 C.F.R. § 4.25 VA math)
                              playground (launch instant visual developer sandbox)
  cfr-free update [--title N|all] [--preset contractor]  Get the latest regulations (all active
                            titles, or your choice). --preset contractor chooses Titles 2, 32 and
                            48 in one step: the same list CFR_TITLES=2,32,48 names, kept for later
                            commands until a full-catalog sync ends that choice. If --preset and
                            CFR_TITLES are both set they must name the same titles.
  cfr-free sync [--title N|all] [--preset contractor]  Old name for update; will be removed in
                            ${SYNC_REMOVED_IN}
  cfr-free diff <from> [to] [--title N]  Show provision changes between two eCFR issue dates
                             (to defaults to the selected title's indexed issue date)
  cfr-free compare <from_snapshot> <to_snapshot>  Offline comparison of two stored
                             index snapshots (typically 'cfr-free export' copies)
                             Options: --part P, --title N
  cfr-free redline <from> <to> <citation> [--title N]  Line-level redline of one provision
                                           between two eCFR issue dates
  cfr-free historical <at> <citation> [--title N]  One provision as it stood at a date
                                     (this tool reports a point-in-time floor of ${ARCHIVE_FLOOR};
                                     eCFR's archive coverage varies by title)
  cfr-free search <query>  Ranked provisions from the local index
                             Options: --json, --page N, --per-page N,
                             --part P, --kind section|appendix, --chapter C,
                             --title N|all, --demo, --semantic
  cfr-free serve          Start the Titan HTTP API (default http://127.0.0.1:8787; --demo for sample data)
  cfr-free demo           Instant offline demo server with sample VA, CMMC and
                            contract clauses (Titles 38, 32 and 48)
  cfr-free export <path> [jsonl|md]  Snapshot the index (sqlite default;
                                     jsonl/md for pipeline ingestion)
                                     Filters (jsonl/md only): --title N, --part P,
                                     --citation C[,C...]
  cfr-free verify [snapshot] [--title N|all]  Verify the index or a stored snapshot: schema
                              check, provision counts, issue date, corpus receipt
  cfr-free get <citation> [--title N] [--format md|text|json] [--refs] [--cited-by] [--demo]
                          Read one indexed CFR provision directly from the terminal
  cfr-free refs <citation> [--title N] [--json] [--demo]
                          Show outgoing, cross-title, incoming, and statutory citation links
  cfr-free cite-check (<path> | --text "...") [--title N] [--json] [--demo]
                          Verify CFR citations in text or a file against the local index
  cfr-free clauses <file> [--format table|csv|json]
                          Check a solicitation's FAR/DFARS clause list against the local
                          index: number, listed title and date, indexed heading and date,
                          any alternate named, and one plain status. Reads text, Markdown
                          and CSV, not PDF or Word. The file stays on this computer.
                          The JSON and CSV reports hold every line of the list; the table
                          shows the first 100 lines that were not read, and says how many
                          it did not show; --format csv and --format json show every one
  cfr-free doctor [--json]
                          Check Node version, index health, permissions, and MCP client config
  cfr-free help           Show this help
  cfr-free version        Show the version

Environment:
  CFR_TITLES         Titles to sync (comma-separated numbers, or all; default: the titles
                     chosen before, else all active titles)
  CFR_INDEX_PATH     SQLite index path      (default ~/.cfr-free/index.sqlite)
  CFR_MAX_AGE_DAYS   Staleness threshold    (default 7)
  CFR_AUTO_SYNC      Sync at startup: 1|0   (default 1)
  CFR_REFRESH_HOURS  Hours between background refreshes while serving (default 0 = off)
  CFR_HOST/CFR_PORT  HTTP bind              (default 127.0.0.1:8787)
  CFR_ALLOW_REMOTE   Permit non-loopback: 1 (no auth built in)
  CFR_LOG_LEVEL      debug|info|warn|error  (default info; setting it also
                     shows the JSON log at a terminal instead of plain text)

Exit codes:
  0 success   1 error   2 usage/config   3 index unavailable   4 port in use   5 refused to overwrite
`;

/**
 * The sections of the usage text: a heading and the lines under it.
 *
 * The usage text is one block, and the per-command help is DERIVED from it
 * rather than written out a second time — so the two can never disagree
 * about a synopsis, and a change to the block reaches every command's help.
 */
function usageSections(): readonly {
  readonly heading: string;
  readonly lines: readonly string[];
}[] {
  const sections: { heading: string; lines: string[] }[] = [];
  let current: { heading: string; lines: string[] } | null = null;
  for (const line of USAGE.split('\n')) {
    if (line !== '' && !line.startsWith(' ')) {
      current = { heading: line, lines: [] };
      sections.push(current);
      continue;
    }
    if (current !== null) current.lines.push(line);
  }
  return sections;
}

/**
 * The usage entry for one command: its line, and the continuation lines
 * that belong to it (they are indented deeper than the entry itself).
 */
function usageEntry(lines: readonly string[], wanted: string): readonly string[] {
  const entry: string[] = [];
  let collecting = false;
  for (const line of lines) {
    if (line.trim() === '') break;
    if (line.startsWith(`  ${wanted}`)) {
      collecting = true;
      entry.push(line);
      continue;
    }
    if (!collecting) continue;
    if (!line.startsWith('   ')) break;
    entry.push(line);
  }
  return entry;
}

/** Aliases that share the `cfr-free vibe <subcommand>` usage entry. */
const VIBE_SUBCOMMAND_ALIASES = new Set(['vibe-rules', 'vibe-prompt', 'vibe-ui']);

/**
 * The usage text for one command: its own entry, plus the sections every
 * command shares (the environment variables and the exit codes).
 *
 * `cfr-free search --help` used to be an error ("unknown option for
 * search: --help"): the only usage text was the global block, so the one
 * thing a user asks for when they have got a command wrong was the one
 * thing the tool refused to say.
 */
export function commandUsage(command: string): string {
  const canonical = VIBE_SUBCOMMAND_ALIASES.has(command) ? 'vibe' : command;
  const wanted =
    canonical === 'mcp'
      ? 'cfr-free [mcp]'
      : canonical === 'mcp-install'
        ? 'cfr-free mcp install'
        : `cfr-free ${canonical}`;
  const picked: string[] = [];
  for (const section of usageSections()) {
    if (section.heading === 'Usage:') {
      const entry = usageEntry(section.lines, wanted);
      if (entry.length > 0) picked.push('Usage:', ...entry);
      continue;
    }
    if (section.heading === 'Environment:' || section.heading === 'Exit codes:') {
      picked.push('', section.heading, ...section.lines.filter((line) => line.trim() !== ''));
    }
  }
  return `${picked.join('\n')}\n`;
}

/** `--help` or `-h` among the arguments: the user is asking about the command. */
function asksForHelp(args: readonly string[]): boolean {
  return args.some((arg) => arg === '--help' || arg === '-h');
}

/** Raised for bad CLI usage (exit code 2). */
export class CliError extends CommandError {
  override readonly name = 'CliError';
  constructor(message: string) {
    super(message, EXIT.USAGE);
  }
}

export type Command =
  | 'mcp'
  | 'mcp-install'
  | 'vibe-rules'
  | 'vibe-prompt'
  | 'vibe-ui'
  | 'vibe-combine'
  | 'update'
  | 'diff'
  | 'compare'
  | 'redline'
  | 'historical'
  | 'search'
  | 'get'
  | 'refs'
  | 'doctor'
  | 'cite-check'
  | 'clauses'
  | 'serve'
  | 'export'
  | 'verify'
  | 'help'
  | 'version';

/** Parsed argv: positional commands carry their arguments. */
export type ParsedCommand =
  | {
      readonly command: 'mcp-install';
      readonly client?: string | undefined;
      readonly workspace?: boolean | undefined;
      readonly print?: boolean | undefined;
    }
  | {
      readonly command: 'vibe-rules';
      readonly format?: 'cursor' | 'claude' | 'markdown' | undefined;
      readonly write?: boolean | undefined;
    }
  | {
      readonly command: 'vibe-prompt';
      readonly preset: 'adjudicator' | 'researcher' | 'ratings';
    }
  | {
      readonly command: 'vibe-ui';
      readonly component?: string | undefined;
      readonly framework?: 'react' | 'html' | undefined;
      readonly write?: string | undefined;
      readonly list?: boolean | undefined;
    }
  | {
      readonly command: 'vibe-combine';
      readonly ratings: readonly number[];
    }
  | {
      readonly command: 'get';
      readonly citation: string;
      readonly title?: number | undefined;
      readonly format: GetFormat;
      readonly refs: boolean;
      readonly citedBy: boolean;
      readonly demo?: boolean | undefined;
    }
  | {
      readonly command: 'refs';
      readonly citation: string;
      readonly title?: number | undefined;
      readonly json: boolean;
      readonly demo?: boolean | undefined;
    }
  | {
      readonly command: 'doctor';
      readonly json: boolean;
    }
  | {
      readonly command: 'cite-check';
      readonly filePath?: string | undefined;
      readonly text?: string | undefined;
      readonly title?: number | undefined;
      readonly json: boolean;
      readonly demo?: boolean | undefined;
    }
  | {
      readonly command: 'clauses';
      readonly filePath: string;
      readonly format: ClausesFormat;
    }
  | {
      readonly command: 'serve';
      readonly demo?: boolean | undefined;
    }
  | {
      readonly command: 'export';
      readonly exportPath: string;
      readonly exportFormat?: 'jsonl' | 'md';
      readonly title?: number | undefined;
      readonly part?: string | undefined;
      readonly citations?: readonly string[] | undefined;
    }
  | {
      readonly command: 'verify';
      readonly snapshot?: string | undefined;
      readonly title?: number | 'all' | undefined;
    }
  | {
      readonly command: 'diff';
      readonly fromDate: string;
      readonly toDate?: string;
      readonly title?: number | undefined;
    }
  | {
      readonly command: 'compare';
      readonly fromPath: string;
      readonly toPath: string;
      readonly part?: string | undefined;
      readonly title?: number | undefined;
    }
  | {
      readonly command: 'historical';
      readonly atDate: string;
      readonly citation: string;
      readonly title?: number | undefined;
    }
  | {
      readonly command: 'redline';
      readonly fromDate: string;
      readonly toDate: string;
      readonly citation: string;
      readonly title?: number | undefined;
    }
  | {
      readonly command: 'search';
      readonly query: string;
      /** Emit the response as JSON, for a script to read. */
      readonly json: boolean;
      readonly page?: number | undefined;
      readonly perPage?: number | undefined;
      readonly part?: string | undefined;
      readonly kind?: 'section' | 'appendix' | undefined;
      readonly chapter?: string | undefined;
      /**
       * The CFR title to search in: a title number, or `all` (every stored
       * title — search only). Absent means all stored titles.
       */
      readonly title?: number | 'all' | undefined;
      readonly demo?: boolean | undefined;
      readonly semantic?: boolean | undefined;
    }
  | {
      readonly command: 'update';
      readonly title?: number | 'all';
      /** A preset name from {@link UPDATE_PRESETS}, resolved to titles when the config loads. */
      readonly preset?: string;
    }
  | { readonly command: 'help'; readonly topic?: string }
  | {
      readonly command: Exclude<
        Command,
        | 'export'
        | 'update'
        | 'diff'
        | 'compare'
        | 'redline'
        | 'historical'
        | 'search'
        | 'get'
        | 'refs'
        | 'doctor'
        | 'cite-check'
        | 'clauses'
        | 'help'
        | 'mcp-install'
        | 'verify'
        | 'vibe-rules'
        | 'vibe-prompt'
        | 'vibe-ui'
        | 'vibe-combine'
        | 'serve'
      >;
    };

function applyExportFlag(
  name: string,
  val: string | undefined,
  fromNext: boolean,
  state: { title?: number; part?: string; citations: string[] },
): void {
  if (name === '--title') {
    if (val === undefined || (fromNext && val.startsWith('-'))) {
      throw new CliError('--title requires a CFR title number (1-50)');
    }
    state.title = parseCfrTitleNumber(val);
    return;
  }
  if (name === '--part') {
    if (val === undefined || !PART_NUMBER_PATTERN.test(val)) {
      throw new CliError('--part requires a CFR part number (e.g. --part 4)');
    }
    state.part = normalizePartNumber(val);
    return;
  }
  if (val === undefined || (fromNext && val.startsWith('-'))) {
    throw new CliError('--citation requires one or more comma-separated citations');
  }
  const items = val
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.replace(/^§+\s*/, '') !== '');
  if (items.length === 0) {
    throw new CliError('--citation requires one or more comma-separated citations');
  }
  state.citations.push(...items);
}

function parseExportFlag(
  arg: string,
  next: string | undefined,
  state: { title?: number; part?: string; citations: string[] },
): number {
  const eq = arg.indexOf('=');
  const name = eq === -1 ? arg : arg.slice(0, eq);
  if (name !== '--title' && name !== '--part' && name !== '--citation') {
    throw new CliError(
      'export requires exactly one target path (e.g. `cfr-free export ./backup.sqlite`)',
    );
  }
  const attached = eq === -1 ? undefined : arg.slice(eq + 1);
  applyExportFlag(name, attached ?? next, attached === undefined, state);
  return attached === undefined ? 2 : 1;
}

/** Validate `export`'s required target path, optional output format, and optional filters. */
function parseExportTarget(rest: readonly string[]): ParsedCommand {
  const positionals: string[] = [];
  const state: { title?: number; part?: string; citations: string[] } = { citations: [] };
  for (let index = 0; index < rest.length;) {
    const arg = rest[index] as string;
    if (arg.startsWith('-')) {
      index += parseExportFlag(arg, rest[index + 1], state);
      continue;
    }
    positionals.push(arg);
    index += 1;
  }
  const target = positionals[0];
  const format = positionals[1];
  if (positionals.length < 1 || positionals.length > 2 || target === undefined) {
    throw new CliError(
      'export requires exactly one target path (e.g. `cfr-free export ./backup.sqlite`)',
    );
  }
  if (format !== undefined && format !== 'jsonl' && format !== 'md') {
    throw new CliError(
      'export format must be `jsonl` or `md` (e.g. `cfr-free export ./backup.sqlite jsonl`)',
    );
  }
  return {
    command: 'export',
    exportPath: target,
    ...(format === undefined ? {} : { exportFormat: format as 'jsonl' | 'md' }),
    ...(state.title === undefined ? {} : { title: state.title }),
    ...(state.part === undefined ? {} : { part: state.part }),
    ...(state.citations.length === 0 ? {} : { citations: state.citations }),
  };
}

/** Validate `verify`'s optional snapshot path. */
function parseVerifyArgs(rest: readonly string[]): ParsedCommand {
  const positionals: string[] = [];
  let title: number | 'all' | undefined;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index] as string;
    if (arg === '--title') {
      const value = rest[index + 1];
      if (value === undefined || value.startsWith('-')) {
        throw new CliError('--title requires a CFR title number (1-50) or `all`');
      }
      title = value === 'all' ? 'all' : parseCfrTitleNumber(value);
      index += 1;
      continue;
    }
    if (arg.startsWith('--title=')) {
      const value = arg.slice('--title='.length);
      title = value === 'all' ? 'all' : parseCfrTitleNumber(value);
      continue;
    }
    if (arg.startsWith('-')) {
      throw new CliError(
        'verify takes at most one snapshot path (e.g. `cfr-free verify ./backup.sqlite`)',
      );
    }
    positionals.push(arg);
  }
  const snapshot = positionals[0];
  if (positionals.length > 1) {
    throw new CliError(
      'verify takes at most one snapshot path (e.g. `cfr-free verify ./backup.sqlite`)',
    );
  }
  return {
    command: 'verify',
    ...(snapshot === undefined ? {} : { snapshot }),
    ...(title === undefined ? {} : { title }),
  };
}

/** Validate `diff`'s required from-date and optional to-date. */
function parseDiffArgs(rest: readonly string[]): ParsedCommand {
  const { args, title } = takeTitleArg(rest);
  const [from, to] = args;
  if (
    args.length < 1 ||
    args.length > 2 ||
    from === undefined ||
    from.startsWith('-') ||
    (to !== undefined && to.startsWith('-'))
  ) {
    throw new CliError(
      'diff requires a from-date and an optional to-date (e.g. `cfr-free diff 2026-01-01 2026-06-01`)',
    );
  }
  const base =
    to === undefined
      ? { command: 'diff' as const, fromDate: from }
      : { command: 'diff' as const, fromDate: from, toDate: to };
  return title === undefined ? base : { ...base, title };
}

/** A CFR part number, checked before any snapshot is opened. */
function parseComparePart(raw: string): string {
  if (!PART_NUMBER_PATTERN.test(raw)) {
    throw new CliError(`compare --part must be a CFR part number such as 4, got: ${raw}`);
  }
  // The canonical spelling, like the search's: "04" names part 4.
  return normalizePartNumber(raw);
}

function parseCfrTitleNumber(raw: string): number {
  if (!/^[0-9]+$/.test(raw)) {
    throw new CliError(`--title must be a CFR title number (1-50), got: ${raw}`);
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 50) {
    throw new CliError(`--title must be a CFR title number (1-50), got: ${raw}`);
  }
  return n;
}

/** Pull an optional `--title N` / `--title=N` out of an argv slice. */
function takeTitleArg(rest: readonly string[]): { args: string[]; title?: number } {
  const args: string[] = [];
  let title: number | undefined;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index] as string;
    if (arg === '--title') {
      const value = rest[index + 1];
      if (value === undefined || value.startsWith('-')) {
        throw new CliError('--title requires a CFR title number (1-50)');
      }
      title = parseCfrTitleNumber(value);
      index += 1;
      continue;
    }
    if (arg.startsWith('--title=')) {
      title = parseCfrTitleNumber(arg.slice('--title='.length));
      continue;
    }
    args.push(arg);
  }
  return title === undefined ? { args } : { args, title };
}

/** Parse `compare <from_snapshot> <to_snapshot> [--part P] [--title N]`. */
function parseCompareArgs(rest: readonly string[]): ParsedCommand {
  const paths: string[] = [];
  let part: string | undefined;
  let title: number | undefined;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index] as string;
    if (arg === '--part') {
      const value = rest[index + 1];
      if (value === undefined || value.startsWith('-')) {
        throw new CliError(
          '--part requires a CFR part number (e.g. `cfr-free compare a.sqlite b.sqlite --part 4`)',
        );
      }
      part = parseComparePart(value);
      index += 1;
      continue;
    }
    if (arg.startsWith('--part=')) {
      part = parseComparePart(arg.slice(7));
      continue;
    }
    if (arg === '--title') {
      const value = rest[index + 1];
      if (value === undefined || value.startsWith('-')) {
        throw new CliError('--title requires a CFR title number (1-50)');
      }
      title = parseCfrTitleNumber(value);
      index += 1;
      continue;
    }
    if (arg.startsWith('--title=')) {
      title = parseCfrTitleNumber(arg.slice('--title='.length));
      continue;
    }
    if (arg.startsWith('-')) throw new CliError(`unknown option for compare: ${arg}`);
    paths.push(arg);
  }
  if (paths.length !== 2) {
    throw new CliError(
      'compare requires a from-snapshot and a to-snapshot (e.g. `cfr-free compare old.sqlite new.sqlite`)',
    );
  }
  const [fromPath, toPath] = paths as [string, string];
  return {
    command: 'compare',
    fromPath,
    toPath,
    ...(part === undefined ? {} : { part }),
    ...(title === undefined ? {} : { title }),
  };
}

/** Parse `redline`'s three required positionals: from-date, to-date, citation. */
function parseRedlineArgs(rest: readonly string[]): ParsedCommand {
  const { args, title } = takeTitleArg(rest);
  const [from, to, citation] = args;
  if (
    args.length !== 3 ||
    from === undefined ||
    to === undefined ||
    citation === undefined ||
    from.startsWith('-') ||
    to.startsWith('-') ||
    citation.startsWith('-')
  ) {
    throw new CliError(
      'redline requires a from-date, a to-date and a citation ' +
        '(usage: `cfr-free redline <from> <to> <citation>`)',
    );
  }
  return title === undefined
    ? { command: 'redline', fromDate: from, toDate: to, citation }
    : { command: 'redline', fromDate: from, toDate: to, citation, title };
}

/**
 * `historical <at> <citation>` — exactly two positionals; a dash-prefixed
 * or wrong-arity invocation is a usage error.
 */
function parseHistoricalArgs(rest: readonly string[]): ParsedCommand {
  const { args, title } = takeTitleArg(rest);
  const [atDate, citation] = args;
  if (
    args.length !== 2 ||
    atDate === undefined ||
    citation === undefined ||
    atDate.startsWith('-') ||
    citation.startsWith('-')
  ) {
    throw new CliError(
      'historical requires a date and a citation (e.g. `cfr-free historical <at> <citation>`)',
    );
  }
  return title === undefined
    ? { command: 'historical', atDate, citation }
    : { command: 'historical', atDate, citation, title };
}

/** Parse `mcp install` arguments. */
function parseMcpInstallArgs(rest: readonly string[]): ParsedCommand {
  let client: string | undefined;
  let workspace: boolean | undefined;
  let print = false;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i] as string;
    if (arg === '--print') {
      print = true;
    } else if (arg === '--workspace') {
      workspace = true;
    } else if (arg.startsWith('--client=')) {
      const val = arg.slice(9).toLowerCase();
      const allowed = ['cursor', 'claude', 'windsurf', 'vscode', 'all'];
      if (!allowed.includes(val)) {
        throw new CliError(`client must be one of: ${allowed.join(', ')}`);
      }
      client = val;
    } else if (arg === '--client') {
      const next = rest[i + 1];
      if (next === undefined || next.startsWith('-')) {
        throw new CliError(
          '--client requires a client name (e.g. cursor, claude, windsurf, vscode, all)',
        );
      }
      const val = next.toLowerCase();
      const allowed = ['cursor', 'claude', 'windsurf', 'vscode', 'all'];
      if (!allowed.includes(val)) {
        throw new CliError(`client must be one of: ${allowed.join(', ')}`);
      }
      client = val;
      i += 1;
    } else {
      throw new CliError(`unknown option for mcp install: ${arg}`);
    }
  }
  return { command: 'mcp-install', client, workspace, print };
}

function parseVibeRulesArgs(args: readonly string[]): ParsedCommand {
  let format: 'cursor' | 'claude' | 'markdown' | undefined;
  let write = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string;
    if (arg === '--write') {
      write = true;
    } else if (arg.startsWith('--format=')) {
      const val = arg.slice(9);
      if (val !== 'cursor' && val !== 'claude' && val !== 'markdown') {
        throw new CliError(`format must be cursor, claude, or markdown, got: ${val}`);
      }
      format = val;
    } else if (arg === '--format') {
      const val = args[i + 1];
      if (val !== 'cursor' && val !== 'claude' && val !== 'markdown') {
        throw new CliError(`format must be cursor, claude, or markdown, got: ${val ?? 'missing'}`);
      }
      format = val;
      i += 1;
    } else {
      throw new CliError(`unknown option for vibe rules: ${arg}`);
    }
  }
  return { command: 'vibe-rules', format, write };
}

function parseVibePromptArgs(args: readonly string[]): ParsedCommand {
  const preset = args[0];
  if (preset !== 'adjudicator' && preset !== 'researcher' && preset !== 'ratings') {
    throw new CliError(
      `vibe prompt requires a valid preset (adjudicator, researcher, ratings), got: ${preset ?? 'none'}`,
    );
  }
  if (args.length > 1) {
    throw new CliError(
      `unexpected arguments after 'vibe prompt ${preset}': ${args.slice(1).join(' ')}`,
    );
  }
  return { command: 'vibe-prompt', preset };
}

function parseFrameworkOption(val: string | undefined): 'react' | 'html' {
  const lower = val?.toLowerCase();
  if (lower !== 'react' && lower !== 'html') {
    throw new CliError(`framework must be react or html, got: ${val ?? 'missing'}`);
  }
  return lower;
}

function parseVibeUiArgs(args: readonly string[]): ParsedCommand {
  let component: string | undefined;
  let framework: 'react' | 'html' | undefined;
  let write: string | undefined;
  let list = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string;
    if (arg === '--list') {
      list = true;
    } else if (arg.startsWith('--framework=')) {
      framework = parseFrameworkOption(arg.slice(12));
    } else if (arg === '--framework') {
      framework = parseFrameworkOption(args[i + 1]);
      i += 1;
    } else if (arg.startsWith('--write=')) {
      write = arg.slice(8);
    } else if (arg === '--write') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) throw new CliError('--write requires a file path');
      write = next;
      i += 1;
    } else if (!arg.startsWith('-') && !component) {
      component = arg;
    } else {
      throw new CliError(`unknown option for vibe ui: ${arg}`);
    }
  }

  return { command: 'vibe-ui', component, framework, write, list };
}

function parseVibeCombineArgs(args: readonly string[]): ParsedCommand {
  const ratings: number[] = [];
  for (const arg of args) {
    const n = Number(arg);
    if (Number.isNaN(n) || n < 0 || n > 100) {
      throw new CliError(`rating must be a number between 0 and 100, got: ${arg}`);
    }
    ratings.push(n);
  }
  if (ratings.length === 0) {
    throw new CliError(
      'vibe combine requires at least one rating percentage (e.g. `cfr-free vibe combine 50 30 10`)',
    );
  }
  return { command: 'vibe-combine', ratings };
}

/** Parse `vibe` arguments: `vibe rules`, `vibe prompt`, `vibe ui`, `vibe combine`, or `vibe playground`. */
function parseVibeArgs(rest: readonly string[]): ParsedCommand {
  const sub = rest[0];
  if (sub === 'rules') return parseVibeRulesArgs(rest.slice(1));
  if (sub === 'prompt') return parseVibePromptArgs(rest.slice(1));
  if (sub === 'ui') return parseVibeUiArgs(rest.slice(1));
  if (sub === 'combine') return parseVibeCombineArgs(rest.slice(1));
  if (sub === 'playground') return { command: 'serve', demo: true };
  throw new CliError(
    `vibe requires a subcommand: 'rules', 'prompt', 'ui', 'combine', or 'playground'`,
  );
}

/**
 * The `search` flags, and whether each takes a value.
 *
 * The names mirror the HTTP query parameters, so the CLI and the API cannot
 * drift: `--per-page` is `per_page`, `--kind` is `kind`.
 */
const SEARCH_FLAGS: Readonly<Record<string, boolean>> = {
  '--json': false,
  '--page': true,
  '--per-page': true,
  '--part': true,
  '--kind': true,
  '--chapter': true,
  '--title': true,
  '--demo': false,
  '--semantic': false,
};

/** The search arguments, split into query words, value flags and switches. */
interface SearchArgs {
  readonly words: readonly string[];
  /** The flags that take a value, by name. */
  readonly values: Readonly<Record<string, string>>;
  /** The flags that take no value, by name. */
  readonly switches: ReadonlySet<string>;
}

/**
 * Split the search arguments into query words and flags.
 *
 * A flag may carry its value with `=` or take the next argument, and a flag
 * may sit before or after the query words. An unknown option is refused
 * rather than ignored: a typo that silently searched for the wrong thing
 * is worse than a refusal.
 */
function splitSearchArgs(rest: readonly string[]): SearchArgs {
  const words: string[] = [];
  const values: Record<string, string> = {};
  const switches = new Set<string>();
  let index = 0;
  while (index < rest.length) {
    const arg = rest[index] as string;
    if (!arg.startsWith('-')) {
      words.push(arg);
      index += 1;
      continue;
    }
    const equals = arg.indexOf('=');
    const name = equals === -1 ? arg : arg.slice(0, equals);
    const attached = equals === -1 ? undefined : arg.slice(equals + 1);
    const takesValue = SEARCH_FLAGS[name];
    if (takesValue === undefined) throw new CliError(`unknown option for search: ${name}`);
    if (!takesValue) {
      if (attached !== undefined) throw new CliError(`${name} takes no value`);
      switches.add(name);
      index += 1;
      continue;
    }
    const value = attached ?? rest[index + 1];
    if (value === undefined) throw new CliError(`${name} needs a value`);
    values[name] = value;
    index += attached === undefined ? 2 : 1;
  }
  return { words, values, switches };
}

/**
 * A page number or a page size, as a number.
 *
 * The schema owns the RANGE; the CLI owns the TYPE, because a value that is
 * not a number at all cannot be handed to the schema, and the schema's range
 * hint would then answer a question nobody asked.
 */
function wholeNumber(name: string, raw: string): number {
  if (!/^\d+$/.test(raw)) throw new CliError(`${name} must be a whole number, got: ${raw}`);
  return Number(raw);
}

/**
 * `search <query…>` — the words are the query, the flags are the HTTP
 * query parameters.
 *
 * The query is checked HERE, before the index is opened. The service
 * enforces the same rule, but it runs after `ensureIndex`, which may pull
 * a 2-3 MB sync — a rejected query must not cost the user a download.
 *
 * The flags are checked here for the same reason: a rejected flag is the
 * reader's mistake, and it must not cost a download either. The service's
 * own validator owns the wording, so the CLI and the API cannot drift in
 * what they say about a rejected search.
 */
function parseSearchArgs(rest: readonly string[]): ParsedCommand {
  const { words, values, switches } = splitSearchArgs(rest);
  const query = words.join(' ').trim();
  if (query.length === 0) {
    // A flag that takes a value swallows the word after it, so
    // `--page PTSD` leaves no query behind. The usual advice then
    // reproduces the command that just failed and points at the wrong
    // thing, so it says what happened instead.
    const takers = Object.keys(values);
    throw new CliError(
      takers.length === 0
        ? 'search requires a query (e.g. `cfr-free search PTSD`)'
        : `search requires a query — ${takers.join(' and ')} took the word; ` +
            'put the query first, or write the flag as --flag=value',
    );
  }
  if (query.length < SEARCH_QUERY_MIN_LENGTH)
    throw new CliError(
      `the search query needs at least ${SEARCH_QUERY_MIN_LENGTH} characters ` +
        '(e.g. `cfr-free search PTSD`)',
    );
  if (query.length > SEARCH_QUERY_MAX_LENGTH)
    throw new CliError(`the search query may be at most ${SEARCH_QUERY_MAX_LENGTH} characters`);

  const page = values['--page'];
  const perPage = values['--per-page'];
  const part = values['--part'];
  const chapter = values['--chapter'];
  const kind = values['--kind'];
  const title = values['--title'];

  const input = validateSearchInput({
    query,
    ...(page === undefined ? {} : { page: wholeNumber('--page', page) }),
    ...(perPage === undefined ? {} : { perPage: wholeNumber('--per-page', perPage) }),
    ...(part === undefined ? {} : { part }),
    // The kind is handed over as it was typed. The SERVICE owns the rule
    // and the wording — it rejects what it does not accept, and says so in
    // its own words — so the cast only says "this is the shape the service
    // checks", and the service is what decides.
    ...(kind === undefined ? {} : { kind: kind as 'section' | 'appendix' }),
    ...(chapter === undefined ? {} : { chapter }),
    // The title is handed over as it was typed, for the same reason: the
    // service accepts a title number or `all`, and rejects anything else
    // in its own words (a rejected flag is a usage error — exit 2).
    ...(title === undefined ? {} : { title }),
  });

  return {
    command: 'search',
    query: input.query,
    json: switches.has('--json'),
    page: input.page,
    perPage: input.perPage,
    part: input.part,
    kind: input.kind,
    chapter: input.chapter,
    ...(input.title === undefined ? {} : { title: input.title }),
    ...(switches.has('--demo') ? { demo: true } : {}),
    ...(switches.has('--semantic') ? { semantic: true } : {}),
  };
}

/**
 * The words and flags that select a command on their own.
 *
 * A Map, not a plain object: `parseArgs(['toString'])` must still fall
 * through to "unknown command" — object literals inherit prototype keys,
 * Maps don't.
 */
const GLOBAL_COMMANDS = new Map<string, ParsedCommand>([
  ['help', { command: 'help' }],
  ['-h', { command: 'help' }],
  ['--help', { command: 'help' }],
  ['version', { command: 'version' }],
  ['-v', { command: 'version' }],
  ['--version', { command: 'version' }],
]);

function parseMcpCommandArgs(rest: readonly string[]): ParsedCommand {
  if (rest.length > 0) {
    if (rest[0] === 'install') return parseMcpInstallArgs(rest.slice(1));
    throw new CliError(`unexpected arguments after 'mcp': ${rest.join(' ')}`);
  }
  return { command: 'mcp' };
}

function parseServeCommandArgs(rest: readonly string[]): ParsedCommand {
  if (rest.length === 0) return { command: 'serve' };
  if (rest.length === 1 && rest[0] === '--demo') return { command: 'serve', demo: true };
  throw new CliError(`unexpected arguments after 'serve': ${rest.join(' ')}`);
}

/**
 * The preset names `update --preset` accepts, each as the `CFR_TITLES`
 * list it chooses.
 *
 * A preset is a NAME over the existing setting, not a second way to choose
 * titles: it resolves to the list `CFR_TITLES` would parse, so the sync
 * scope, the saved choice (`titles_chosen`) and every later command follow
 * the one path they already follow.
 */
const UPDATE_PRESETS = new Map<string, string>([['contractor', '2,32,48']]);

/** The known preset names, for the messages that must list them. */
function knownPresets(): string {
  return [...UPDATE_PRESETS.keys()].join(', ');
}

/**
 * The `CFR_TITLES` list a preset name chooses.
 *
 * @throws {CliError} for a name the preset table does not have: a typo
 *   must fail clearly instead of quietly falling back to every title.
 */
function presetTitleList(name: string): string {
  const list = UPDATE_PRESETS.get(name);
  if (list === undefined) {
    throw new CliError(`unknown --preset "${name}" (known: ${knownPresets()})`);
  }
  return list;
}

/** Two title lists as `parseTitles` produces them: sorted, deduplicated. */
function sameTitles(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((title, index) => title === b[index]);
}

/**
 * The configuration a parsed command runs with.
 *
 * `update --preset N` runs with `CFR_TITLES` set to the preset's list, so
 * the preset reaches the index through the ONE title-parsing and
 * saved-choice path an explicit `CFR_TITLES` already uses: same titles,
 * same `titles_chosen` record, same behaviour for later commands. A
 * `CFR_TITLES` that names DIFFERENT titles is refused rather than guessed:
 * two settings that disagree must not silently pick one.
 *
 * A blank `CFR_TITLES` names no titles (the compose `${X:-}` case) and so
 * never disagrees; an invalid one fails inside `loadConfig`, as it always
 * has.
 *
 * @throws {CliError} when the preset is unknown or the two disagree (exit 2).
 */
export function loadConfigForCommand(env: NodeJS.ProcessEnv, parsed: ParsedCommand): AppConfig {
  const preset = parsed.command === 'update' ? parsed.preset : undefined;
  if (preset === undefined) return loadConfig(env);
  const list = presetTitleList(preset);
  const chosen = loadConfig(env);
  const withPreset = loadConfig({ ...env, CFR_TITLES: list });
  const raw = env.CFR_TITLES?.trim();
  if (raw !== undefined && raw !== '' && !sameTitles(chosen.titles, withPreset.titles)) {
    throw new CliError(
      `--preset ${preset} chooses CFR titles ${list.split(',').join(', ')}, but CFR_TITLES=${raw} ` +
        `names ${chosen.syncAllTitles === true ? 'every active title' : chosen.titles.join(', ')} — ` +
        'set only one of them, or make them name the same titles',
    );
  }
  return withPreset;
}

/**
 * Read one value flag (`--name value` or `--name=value`) at `rest[index]`.
 *
 * `null` says the argument is not this flag; otherwise the value — which
 * is absent when a space form ends the command — and the index after it.
 */
function readValueFlag(
  arg: string,
  flag: string,
  rest: readonly string[],
  index: number,
): { readonly value: string | undefined; readonly next: number } | null {
  if (arg === flag) return { value: rest[index + 1], next: index + 1 };
  if (arg.startsWith(`${flag}=`)) return { value: arg.slice(flag.length + 1), next: index };
  return null;
}

/**
 * `update [--title N|all] [--preset name]`.
 *
 * `--title` scopes THIS run to one title; `--preset` names the title set
 * the index is kept to (resolved by {@link loadConfigForCommand}).
 * Everything else — a positional, a repeated flag, an option this command
 * does not take — is the usage error `update` has always given.
 */
function parseUpdateCommandArgs(rest: readonly string[], name = 'update'): ParsedCommand {
  const unexpected = (): CliError =>
    new CliError(
      `unexpected arguments after '${name}': expected an optional --title N|all or --preset <name>`,
    );
  let title: number | 'all' | undefined;
  let preset: string | undefined;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index] as string;
    const titleFlag = readValueFlag(arg, '--title', rest, index);
    if (titleFlag !== null) {
      if (title !== undefined) throw unexpected();
      index = titleFlag.next;
      if (titleFlag.value === undefined) throw unexpected();
      title = titleFlag.value === 'all' ? titleFlag.value : parseCfrTitleNumber(titleFlag.value);
      continue;
    }
    const presetFlag = readValueFlag(arg, '--preset', rest, index);
    if (presetFlag !== null) {
      if (preset !== undefined) throw unexpected();
      const value = presetFlag.value;
      if (value === undefined || value.startsWith('-')) {
        throw new CliError(`--preset requires a preset name (known: ${knownPresets()})`);
      }
      presetTitleList(value);
      preset = value;
      index = presetFlag.next;
      continue;
    }
    throw unexpected();
  }
  return {
    command: 'update',
    ...(title === undefined ? {} : { title }),
    ...(preset === undefined ? {} : { preset }),
  };
}

function parseDemoCommandArgs(rest: readonly string[]): ParsedCommand {
  if (rest.length > 0) throw new CliError(`unexpected arguments after 'demo': ${rest.join(' ')}`);
  return { command: 'serve', demo: true };
}

function parseGetFlag(
  arg: string,
  next: string | undefined,
  values: Record<string, string>,
  switches: Set<string>,
): number {
  const eq = arg.indexOf('=');
  const name = eq === -1 ? arg : arg.slice(0, eq);
  const attached = eq === -1 ? undefined : arg.slice(eq + 1);
  if (name === '--refs' || name === '--cited-by' || name === '--demo') {
    if (attached !== undefined) throw new CliError(`${name} takes no value`);
    switches.add(name);
    return 1;
  }
  if (name === '--title' || name === '--format') {
    const val = attached ?? next;
    if (val === undefined) throw new CliError(`${name} needs a value`);
    values[name] = val;
    return attached === undefined ? 2 : 1;
  }
  throw new CliError(`unknown option for get: ${name}`);
}

function parseGetArgs(rest: readonly string[]): ParsedCommand {
  const values: Record<string, string> = {};
  const switches = new Set<string>();
  const words: string[] = [];
  for (let i = 0; i < rest.length;) {
    const arg = rest[i] as string;
    if (!arg.startsWith('-')) {
      words.push(arg);
      i += 1;
      continue;
    }
    i += parseGetFlag(arg, rest[i + 1], values, switches);
  }
  const citation = words.join(' ').trim();
  if (citation === '') {
    throw new CliError('get requires a citation (e.g. `cfr-free get "38 CFR 3.303"`)');
  }
  const rawFormat = values['--format'] ?? 'md';
  if (rawFormat !== 'md' && rawFormat !== 'text' && rawFormat !== 'json') {
    throw new CliError(`--format must be md, text, or json, got: ${rawFormat}`);
  }
  const title =
    values['--title'] === undefined ? undefined : parseCfrTitleNumber(values['--title']);
  return {
    command: 'get',
    citation,
    ...(title === undefined ? {} : { title }),
    format: rawFormat,
    refs: switches.has('--refs'),
    citedBy: switches.has('--cited-by'),
    ...(switches.has('--demo') ? { demo: true } : {}),
  };
}

function parseCiteCheckFlag(
  arg: string,
  next: string | undefined,
  values: Record<string, string>,
  switches: Set<string>,
): number {
  const eq = arg.indexOf('=');
  const name = eq === -1 ? arg : arg.slice(0, eq);
  const attached = eq === -1 ? undefined : arg.slice(eq + 1);
  if (name === '--json' || name === '--demo') {
    if (attached !== undefined) throw new CliError(`${name} takes no value`);
    switches.add(name);
    return 1;
  }
  if (name === '--text' || name === '--title') {
    const val = attached ?? next;
    if (val === undefined) throw new CliError(`${name} needs a value`);
    values[name] = val;
    return attached === undefined ? 2 : 1;
  }
  throw new CliError(`unknown option for cite-check: ${name}`);
}

function parseCiteCheckArgs(rest: readonly string[]): ParsedCommand {
  const values: Record<string, string> = {};
  const switches = new Set<string>();
  const positionals: string[] = [];
  for (let i = 0; i < rest.length;) {
    const arg = rest[i] as string;
    if (!arg.startsWith('-')) {
      positionals.push(arg);
      i += 1;
      continue;
    }
    i += parseCiteCheckFlag(arg, rest[i + 1], values, switches);
  }
  if (positionals.length > 1) throw new CliError('cite-check accepts at most one input file path');
  const filePath = positionals[0];
  const text = values['--text'];
  if ((filePath === undefined) === (text === undefined)) {
    throw new CliError('cite-check requires either a file path or --text "..." (not both)');
  }
  const title =
    values['--title'] === undefined ? undefined : parseCfrTitleNumber(values['--title']);
  return {
    command: 'cite-check',
    ...(filePath === undefined ? {} : { filePath }),
    ...(text === undefined ? {} : { text }),
    ...(title === undefined ? {} : { title }),
    json: switches.has('--json'),
    ...(switches.has('--demo') ? { demo: true } : {}),
  };
}

function parseClausesArgs(rest: readonly string[]): ParsedCommand {
  let format = 'table';
  const files: string[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i] as string;
    if (arg === '--format') {
      i += 1;
      format = rest[i] ?? '';
    } else if (arg.startsWith('--format=')) {
      format = arg.slice('--format='.length);
    } else if (arg.startsWith('-')) {
      throw new CliError(`unknown option for clauses: ${arg}`);
    } else {
      files.push(arg);
    }
  }
  if (format !== 'table' && format !== 'csv' && format !== 'json') {
    throw new CliError('--format must be table, csv or json');
  }
  const [filePath, ...extra] = files;
  if (filePath === undefined || extra.length > 0) {
    throw new CliError('clauses requires one file (e.g. `cfr-free clauses clause-list.csv`)');
  }
  return { command: 'clauses', filePath, format };
}

function parseRefsFlag(
  arg: string,
  next: string | undefined,
  values: Record<string, string>,
  switches: Set<string>,
): number {
  const eq = arg.indexOf('=');
  const name = eq === -1 ? arg : arg.slice(0, eq);
  const attached = eq === -1 ? undefined : arg.slice(eq + 1);
  if (name === '--json' || name === '--demo') {
    if (attached !== undefined) throw new CliError(`${name} takes no value`);
    switches.add(name);
    return 1;
  }
  if (name === '--title') {
    const val = attached ?? next;
    if (val === undefined) throw new CliError('--title needs a value');
    values[name] = val;
    return attached === undefined ? 2 : 1;
  }
  throw new CliError(`unknown option for refs: ${name}`);
}

function parseRefsArgs(rest: readonly string[]): ParsedCommand {
  const values: Record<string, string> = {};
  const switches = new Set<string>();
  const words: string[] = [];
  for (let i = 0; i < rest.length;) {
    const arg = rest[i] as string;
    if (!arg.startsWith('-')) {
      words.push(arg);
      i += 1;
      continue;
    }
    i += parseRefsFlag(arg, rest[i + 1], values, switches);
  }
  const citation = words.join(' ').trim();
  if (citation === '') {
    throw new CliError('refs requires a citation (e.g. `cfr-free refs "38 CFR 3.303"`)');
  }
  const title =
    values['--title'] === undefined ? undefined : parseCfrTitleNumber(values['--title']);
  return {
    command: 'refs',
    citation,
    ...(title === undefined ? {} : { title }),
    json: switches.has('--json'),
    ...(switches.has('--demo') ? { demo: true } : {}),
  };
}

function parseDoctorArgs(rest: readonly string[]): ParsedCommand {
  if (rest.length === 0) return { command: 'doctor', json: false };
  if (rest.length === 1 && rest[0] === '--json') return { command: 'doctor', json: true };
  throw new CliError(`unknown option for doctor: ${rest.join(' ')}`);
}

const ARG_PARSERS = new Map<string, (rest: readonly string[]) => ParsedCommand>([
  ['doctor', parseDoctorArgs],
  ['get', parseGetArgs],
  ['refs', parseRefsArgs],
  ['cite-check', parseCiteCheckArgs],
  ['clauses', parseClausesArgs],
  ['export', parseExportTarget],
  ['diff', parseDiffArgs],
  ['compare', parseCompareArgs],
  ['redline', parseRedlineArgs],
  ['historical', parseHistoricalArgs],
  ['search', parseSearchArgs],
  ['mcp', parseMcpCommandArgs],
  ['mcp-install', parseMcpInstallArgs],
  ['vibe', parseVibeArgs],
  ['vibe-rules', (rest) => parseVibeArgs(['rules', ...rest])],
  ['vibe-prompt', (rest) => parseVibeArgs(['prompt', ...rest])],
  ['serve', parseServeCommandArgs],
  ['update', (rest) => parseUpdateCommandArgs(rest)],
  ['sync', (rest) => parseUpdateCommandArgs(rest, 'sync')],
  ['verify', parseVerifyArgs],
  ['demo', parseDemoCommandArgs],
]);

/** Every command name the argument parser accepts. */
export const COMMAND_NAMES: readonly string[] = [...ARG_PARSERS.keys()];

/** Parse argv (without node/script) into a command. Default: `mcp`. */
export function parseArgs(argv: readonly string[]): ParsedCommand {
  const [first, ...rest] = argv;
  if (first === undefined) return { command: 'mcp' };
  const global = GLOBAL_COMMANDS.get(first);
  if (global !== undefined) return { ...global };
  // Checking the parser map itself keeps --help available for every command
  // that exists, instead of a second hand-maintained list that can drift.
  if (asksForHelp(rest)) {
    if (first === 'mcp' && rest.includes('install'))
      return { command: 'help', topic: 'mcp-install' };
    if (ARG_PARSERS.has(first)) return { command: 'help', topic: first };
  }
  const parseArgv = ARG_PARSERS.get(first);
  if (parseArgv !== undefined) return parseArgv(rest);
  if (first.startsWith('-')) throw new CliError(`unknown option: ${first} (try --help)`);
  throw new CliError(`unknown command: ${first} (try --help)`);
}

export interface MainIO {
  out(chunk: string): void;
  err(chunk: string): void;
  env: NodeJS.ProcessEnv;
  /**
   * Where the structured log goes.
   *
   * Defaults to stderr (the CLI's own log sink). Tests inject a capture so
   * they can assert that a failure's developer-facing detail reaches the
   * log without letting it near the user's line.
   */
  logger?: Logger;
  /**
   * Stops a long-running command. `serve` waits for a process signal by
   * default; a caller that is not a process (a test, an embedder) aborts
   * this instead.
   */
  stop?: AbortSignal;
  /**
   * Which standard streams are a terminal, i.e. have a person on the other
   * end. Absent for pipes, services, tests and MCP clients, which keep the
   * JSON log and the full `update` summary lines.
   */
  terminal?: Terminal;
}

/** The standard streams that are a terminal; see {@link MainIO.terminal}. */
export interface Terminal {
  readonly stdin: boolean;
  readonly stdout: boolean;
  readonly stderr?: TerminalStream;
}

/** Read which of a process's standard streams are a terminal. */
export function detectTerminal(streams: {
  readonly stdin: { readonly isTTY?: boolean };
  readonly stdout: { readonly isTTY?: boolean };
  readonly stderr: TerminalStream & { readonly isTTY?: boolean };
}): Terminal {
  return {
    stdin: streams.stdin.isTTY === true,
    stdout: streams.stdout.isTTY === true,
    ...(streams.stderr.isTTY === true ? { stderr: streams.stderr } : {}),
  };
}

/** Plain text for a person at a terminal, JSON lines for everything else. */
function defaultLogger(config: AppConfig, io: MainIO): Logger {
  const stream = io.terminal?.stderr;
  // Naming a level is asking for the log itself.
  if (stream === undefined || io.env['CFR_LOG_LEVEL'] !== undefined) {
    return createLogger(config.logLevel);
  }
  return createTerminalLogger(stream, { animate: io.env['TERM'] !== 'dumb' });
}

/** Commands that read one provision across eCFR revisions (`historical`, `redline`). */
const PROVISION_READ_COMMANDS: ReadonlySet<Command> = new Set<Command>(['historical', 'redline']);

async function runProvisionRead(
  parsed: ParsedCommand,
  logger: Logger,
  io: MainIO,
): Promise<number> {
  if (parsed.command === 'historical') {
    // A historical read that succeeds is a success (exit 0) whatever the
    // text says; a bad date, an unknown citation or a date outside
    // eCFR's archive surfaces as a throw.
    const section = await runHistoricalCommand(
      logger,
      parsed.atDate,
      parsed.citation,
      parsed.title,
    );
    io.out(formatHistoricalSection(section));
    return 0;
  }
  if (parsed.command === 'redline') {
    // A redline WITH changes is a success: exit 0 regardless of content
    // (same policy as `diff`). Validation/lookup errors surface as throws.
    const report = await runRedlineCommand(
      logger,
      parsed.fromDate,
      parsed.toDate,
      parsed.citation,
      parsed.title,
    );
    io.out(formatSectionRedline(report));
    return 0;
  }
  return EXIT.ERROR;
}

/**
 * What a failure says to the user.
 *
 * An upstream failure is rewritten: the raw message names the endpoint
 * that failed, which no user action depends on, and the advice names the
 * thing the user can fix. The detail stays in the structured log.
 *
 * The advice is status-aware: eCFR answering at all means the request got
 * through, so a status-bearing failure is never blamed on the reader's
 * network.
 */
export function failureMessage(error: unknown): string {
  const failure = upstreamFailure(error);
  if (failure !== null) {
    return failure.advice === '' ? failure.reason : `${failure.reason} — ${failure.advice}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * The exit code a failure maps to.
 *
 * An invalid input is a usage mistake, not a service failure. The README's
 * exit-code table gives code 2 to usage errors, and a script that retries
 * on 1 would otherwise retry a typo forever.
 *
 * Only `invalid_input` is a usage mistake. `unavailable` is a DEPLOYMENT
 * fault — the service was wired without the client it needs — so it exits 1
 * with every other service failure: a script must not retry a misconfigured
 * server as if the reader had made a typo.
 *
 * Exported so the mapping can be pinned on its own; `main()` only reaches
 * it through a throw.
 */
export function exitCodeFor(error: unknown): number {
  if (error instanceof CommandError) return error.exitCode;
  if (error instanceof ServiceError && error.code === 'invalid_input') return EXIT.USAGE;
  return error instanceof ConfigError ? EXIT.USAGE : EXIT.ERROR;
}

/**
 * The answer a USAGE command gives: the general usage, the usage of one
 * command, or the version. Undefined for every other command.
 *
 * It is its own function so the entry point keeps room for the commands
 * that DO work: the complexity limit is the repo's own, and a command
 * dispatch that answers `--help` inline spends the budget it needs for
 * the commands that read the index.
 */
function usageAnswer(parsed: ParsedCommand): string | undefined {
  if (parsed.command === 'help') {
    return parsed.topic === undefined ? USAGE : commandUsage(parsed.topic);
  }
  if (parsed.command === 'version') return `${VERSION}\n`;
  return undefined;
}

function runStandaloneCommand(parsed: ParsedCommand, io: MainIO): boolean {
  if (parsed.command === 'mcp-install') {
    const report = runMcpInstallCommand({
      client: parsed.client,
      workspace: parsed.workspace,
      print: parsed.print,
    });
    io.out(report.output);
    return true;
  }
  if (parsed.command === 'vibe-rules') {
    const report = generateVibeRules({
      format: parsed.format,
      write: parsed.write,
    });
    if (report.writtenPath) {
      io.out(`✓ Wrote agent rules to ${report.writtenPath}\n`);
    } else {
      io.out(report.content + '\n');
    }
    return true;
  }
  if (parsed.command === 'vibe-prompt') {
    const prompt = generateVibePrompt(parsed.preset);
    io.out(prompt + '\n');
    return true;
  }
  if (parsed.command === 'vibe-ui') {
    const report = runVibeUiCommand({
      component: parsed.component,
      framework: parsed.framework,
      write: parsed.write,
      list: parsed.list,
    });
    io.out(report.output);
    return true;
  }
  if (parsed.command === 'vibe-combine') {
    const result = calculateCombinedRating(parsed.ratings);
    io.out(formatCombineResult(result));
    return true;
  }
  if (parsed.command === 'compare') {
    // The comparison needs only the process log level, not the local index:
    // both inputs are the snapshot paths the reader named.
    const config = loadConfig(io.env);
    const logger = io.logger ?? defaultLogger(config, io);
    // An offline snapshot comparison WITH results is a success: exit 0
    // whether or not anything changed. Missing/invalid snapshots are
    // invalid-input failures from the core comparison path.
    const report = runCompareCommand(logger, parsed.fromPath, parsed.toPath, {
      part: parsed.part,
      title: parsed.title,
    });
    io.out(formatSnapshotComparison(report));
    return true;
  }
  return false;
}

/**
 * The `update` command's summary line: what the rebuild changed, and the
 * receipt it recorded.
 *
 * The wording lives in one function of the report, so the command dispatch
 * stays a dispatch.
 */
function formatSyncSummary(report: SyncReport, multi: boolean): string {
  const { changed, added, removed } = report.changes;
  const changes =
    changed + added + removed > 0
      ? `${changed} changed, ${added} added, ${removed} removed`
      : 'no provision changes';
  // Provisions with eCFR graphics (the rating tables) are NOT textually
  // complete — the count is stated so a matching section count never
  // reads as complete coverage (review finding P1-01).
  const images =
    report.imageContentSections > 0
      ? `; ${report.imageContentSections} provisions contain image content not included`
      : '';
  // eCFR publishes some provisions under one citation in several places
  // (Title 14's SFARs): byte-identical repeats collapsed, content kept once.
  const duplicates =
    report.collapsedDuplicates > 0
      ? `; ${report.collapsedDuplicates} duplicate repeats collapsed`
      : '';
  // One citation naming different texts in different parts (Title 14's
  // SFAR No. 97, Title 47's Alphabetical Index): both kept, part-scoped.
  const disambiguated =
    report.partDisambiguated > 0
      ? `; ${report.partDisambiguated} citations disambiguated by part`
      : '';
  return (
    (multi ? `title ${report.title}: ` : '') +
    `synced ${report.sections} sections + ${report.appendices} appendices ` +
    `(issue date ${report.issueDate}; ${changes}${images}${duplicates}${disambiguated}; ${report.durationMs} ms; ` +
    `corpus hash ${report.corpusHash})`
  );
}

/**
 * A multi-title sync summed up for a person: the totals, then only the
 * titles whose provisions changed. Piped output keeps one full line per
 * title, receipts included. After a partly failed run (`partial`) every
 * rebuilt title is named, changed or not.
 */
function formatSyncOverview(reports: readonly SyncReport[], partial: boolean): string {
  const total = (pick: (report: SyncReport) => number, one: string, many: string): string => {
    const sum = reports.reduce((running, report) => running + pick(report), 0);
    return `${sum.toLocaleString('en-US')} ${sum === 1 ? one : many}`;
  };
  const dates = [...new Set(reports.map((report) => report.issueDate))].sort();
  const lines = [
    `${total((report) => report.sections, 'section', 'sections')} and ` +
      `${total((report) => report.appendices, 'appendix', 'appendices')} ` +
      `in ${reports.length} ${reports.length === 1 ? 'title' : 'titles'} (eCFR issue date ${dates.join(', ')})`,
  ];
  if (partial) {
    const names = reports.map((report) => report.title).join(', ');
    lines.push(`Updated: ${reports.length === 1 ? 'Title' : 'Titles'} ${names}`);
  }
  // Stated for the same reason as in formatSyncSummary (review finding P1-01).
  if (reports.some((report) => report.imageContentSections > 0)) {
    const images = total((report) => report.imageContentSections, 'provision', 'provisions');
    lines.push(`Images are not included: ${images} affected`);
  }
  if (reports.some((report) => report.collapsedDuplicates > 0)) {
    const repeats = total((report) => report.collapsedDuplicates, 'repeat', 'repeats');
    lines.push(`Duplicates: ${repeats} collapsed`);
  }
  if (reports.some((report) => report.partDisambiguated > 0)) {
    const shared = total((report) => report.partDisambiguated, 'citation', 'citations');
    lines.push(`Same citation in several parts: ${shared} told apart by part`);
  }
  for (const { title, changes } of reports) {
    const { changed, added, removed } = changes;
    if (changed + added + removed > 0) {
      lines.push(`  Title ${title}: ${changed} changed, ${added} added, ${removed} removed`);
    }
  }
  return lines.join('\n');
}

/** What `update` prints on stdout for the titles that were rebuilt. */
function formatSyncReports(
  reports: readonly SyncReport[],
  multi: boolean,
  io: MainIO,
  partial = false,
): string {
  if (reports.length === 0) return '';
  const text =
    multi && io.terminal?.stdout === true
      ? formatSyncOverview(reports, partial)
      : reports.map((report) => formatSyncSummary(report, multi)).join('\n');
  return `${text}\n`;
}

/**
 * The `verify` command: verify the index (or the named snapshot) and
 * report what it found.
 *
 * A readable index is a success (exit 0) INCLUDING an absent receipt — the
 * report says plainly that the rows' provenance cannot be concluded. A
 * recorded receipt that MISMATCHES the current rows is the command's
 * finding ("this is not the copy the receipt describes"): the report is
 * still printed, and the exit code is 1 (EXIT.ERROR — no new exit code).
 */
function runVerifyDispatch(
  snapshot: string | undefined,
  config: AppConfig,
  logger: Logger,
  io: MainIO,
  title?: number | 'all',
): number {
  const reports = runVerifyCommand(config, logger, snapshot, title);
  io.out(formatVerifyReport(reports));
  return reports.some((report) => report.receipt === 'mismatch') ? EXIT.ERROR : EXIT.OK;
}

async function runGetDispatch(
  parsed: Extract<ParsedCommand, { readonly command: 'get' }>,
  config: AppConfig,
  logger: Logger,
  io: MainIO,
): Promise<number> {
  const section = await runGetCommand(config, logger, parsed.citation, {
    title: parsed.title,
    demo: parsed.demo,
  });
  io.out(
    formatGetSection(section, {
      format: parsed.format,
      refs: parsed.refs,
      citedBy: parsed.citedBy,
    }),
  );
  return EXIT.OK;
}

async function runRefsDispatch(
  parsed: Extract<ParsedCommand, { readonly command: 'refs' }>,
  config: AppConfig,
  logger: Logger,
  io: MainIO,
): Promise<number> {
  const graph = await runRefsCommand(config, logger, parsed.citation, {
    title: parsed.title,
    demo: parsed.demo,
  });
  io.out(parsed.json ? `${JSON.stringify(graph, null, 2)}\n` : formatRefsGraph(graph));
  return EXIT.OK;
}

async function runCiteCheckDispatch(
  parsed: Extract<ParsedCommand, { readonly command: 'cite-check' }>,
  config: AppConfig,
  logger: Logger,
  io: MainIO,
): Promise<number> {
  const report = await runCiteCheckCommand(config, logger, {
    filePath: parsed.filePath,
    text: parsed.text,
    title: parsed.title,
    demo: parsed.demo,
  });
  io.out(parsed.json ? `${JSON.stringify(report, null, 2)}\n` : formatCiteCheckReport(report));
  const mismatched = report.citations.some((entry) => entry.status === 'mismatch');
  return report.summary.missing === 0 && report.summary.ambiguous === 0 && !mismatched
    ? EXIT.OK
    : EXIT.ERROR;
}

function runDoctorDispatch(
  parsed: Extract<ParsedCommand, { command: 'doctor' }>,
  config: AppConfig,
  io: MainIO,
): number {
  const report = runDoctorCommand(config);
  io.out(parsed.json ? `${JSON.stringify(report, null, 2)}\n` : formatDoctorReport(report));
  return report.ok ? EXIT.OK : EXIT.ERROR;
}

async function runSearchDispatch(
  parsed: Extract<ParsedCommand, { command: 'search' }>,
  config: AppConfig,
  logger: Logger,
  io: MainIO,
): Promise<number> {
  const result = await runSearchCommand(config, logger, parsed.query, {
    page: parsed.page,
    perPage: parsed.perPage,
    part: parsed.part,
    kind: parsed.kind,
    chapter: parsed.chapter,
    ...(parsed.title === undefined ? {} : { title: parsed.title }),
    demo: parsed.demo,
    semantic: parsed.semantic,
  });
  io.out(parsed.json ? formatSearchResultsJson(result) : formatSearchResults(result));
  return 0;
}

async function dispatchConfigCommand(
  parsed: ParsedCommand,
  config: AppConfig,
  logger: Logger,
  io: MainIO,
): Promise<number> {
  const command = parsed.command;
  if (command === 'update') {
    const reports = await runSyncCommand(config, logger, {}, parsed.title);
    io.out(formatSyncReports(reports, reports.length > 1, io));
    return 0;
  }
  if (command === 'export') {
    const report = runExportCommand(config, parsed.exportPath, logger, parsed.exportFormat, {
      title: parsed.title,
      part: parsed.part,
      citations: parsed.citations,
    });
    io.out(formatExportReport(report));
    return 0;
  }
  if (command === 'verify') {
    return runVerifyDispatch(parsed.snapshot, config, logger, io, parsed.title);
  }
  if (command === 'diff') {
    const report = await runDiffCommand(
      config,
      logger,
      parsed.fromDate,
      parsed.toDate,
      parsed.title,
    );
    io.out(formatIssueDiff(report));
    return 0;
  }
  if (command === 'get') return await runGetDispatch(parsed, config, logger, io);
  if (command === 'doctor') return runDoctorDispatch(parsed, config, io);
  if (command === 'refs') return await runRefsDispatch(parsed, config, logger, io);
  if (command === 'cite-check') return await runCiteCheckDispatch(parsed, config, logger, io);
  if (command === 'clauses') {
    io.out(formatClauseReport(runClausesCommand(config, parsed.filePath), parsed.format));
    return EXIT.OK;
  }
  if (command === 'search') return await runSearchDispatch(parsed, config, logger, io);
  if (PROVISION_READ_COMMANDS.has(command)) {
    return await runProvisionRead(parsed, logger, io);
  }
  if (command === 'serve') {
    return await runServeCommand(config, logger, {
      demo: parsed.demo,
      onListening: (url) => {
        const mode = parsed.demo ? ' (demo mode)' : '';
        io.out(`Serving on ${url}${mode}\n`);
      },
      ...(io.stop === undefined ? {} : { stop: io.stop }),
    });
  }
  await runMcpCommand(config, logger, {
    onReady: () => {
      // A person who typed this would otherwise watch a silent cursor.
      if (io.terminal?.stdin === true && io.terminal.stderr !== undefined) {
        io.err('MCP server running, waiting for an AI app to connect. Press Ctrl+C to stop.\n');
      }
    },
  });
  return 0;
}

/** CLI entry point. Returns the process exit code. */
export async function main(argv: readonly string[], io: MainIO): Promise<number> {
  // The logger is created from the config, which is loaded inside the try: a
  // config error must still reach the catch with its own exit code. The
  // handle is hoisted so the catch can record an upstream failure's detail.
  let logger = io.logger;
  try {
    const parsed = parseArgs(argv);
    const usage = usageAnswer(parsed);
    if (usage !== undefined) {
      io.out(usage);
      return 0;
    }

    if (runStandaloneCommand(parsed, io)) return 0;

    if (argv[0] === 'sync') {
      io.err(
        `cfr-free: 'sync' is now 'update'; the old name stops working in version ${SYNC_REMOVED_IN}\n`,
      );
    }

    // A preset is resolved here, at the one place config is loaded, so the
    // rest of the run (and every later command reading the saved choice)
    // sees an ordinary `CFR_TITLES` configuration and no second path.
    const config = loadConfigForCommand(io.env, parsed);
    logger ??= defaultLogger(config, io);
    if (argv.length === 0 && io.terminal?.stdin === true && io.terminal.stdout) {
      await runWelcomeCommand(config, logger, (chunk) => io.out(chunk));
      return EXIT.OK;
    }
    return await dispatchConfigCommand(parsed, config, logger, io);
  } catch (error) {
    return reportFailure(error, logger, io);
  }
}

/**
 * Report a failure: to the reader, to the log, and as an exit code.
 *
 * An upstream failure carries the endpoint and the status: both are
 * developer-facing, so neither belongs on the reader's line, but neither may
 * vanish either — the structured log is where they belong. Without that
 * record the raw detail the reader used to see is simply gone.
 */
function reportFailure(error: unknown, logger: Logger | undefined, io: MainIO): number {
  if (error instanceof SyncBatchError) {
    io.out(formatSyncReports(error.reports, true, io, true));
    for (const failure of error.failures) {
      io.err(`cfr-free: Title ${failure.title}: ${failureMessage(failure.error)}\n`);
    }
    return EXIT.ERROR;
  }
  const failure = upstreamFailure(error);
  if (failure !== null) {
    (logger ?? createLogger('error')).error('eCFR request failed', {
      url: failure.url,
      status: failure.status ?? null,
      kind: failure.kind,
      message: failure.detail,
    });
  }
  io.err(`cfr-free: ${failureMessage(error)}\n`);
  return exitCodeFor(error);
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const io: MainIO = {
    out: (chunk) => void process.stdout.write(chunk),
    err: (chunk) => void process.stderr.write(chunk),
    env: process.env,
    terminal: detectTerminal(process),
  };
  main(process.argv.slice(2), io).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(
        `cfr-free: fatal: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    },
  );
}
