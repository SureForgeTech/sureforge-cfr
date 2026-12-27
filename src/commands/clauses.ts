import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import { parseClauseCsv, parseClauseText } from '../core/clause-list.js';
import {
  checkClauses,
  CLAUSE_STATUSES,
  CLAUSE_STATUS_TEXT,
  CLAUSE_TITLE,
  storeIndex,
  type ClauseReport,
  type ClauseRow,
} from '../core/clause-report.js';
import { csvRow } from '../core/csv.js';
import { ServiceError } from '../core/errors.js';
import { Store } from '../core/store.js';
import { CommandError, EXIT } from '../exit-codes.js';

export type ClausesFormat = 'table' | 'csv' | 'json';

/** A larger file is refused whole; a list is never cut short. */
const MAX_FILE_BYTES = 5 * 1024 * 1024;

/** Run one step of reading a file; a refusal by the system is told as an input that cannot be read. */
function openFile<T>(filePath: string, step: () => T): T {
  try {
    return step();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'unknown error';
    const denied = code === 'EACCES' || code === 'EPERM';
    const reason = denied ? 'you do not have permission to read it' : code;
    throw new ServiceError(visible(`cannot read ${filePath}: ${reason}`), 'invalid_input');
  }
}

/** Decode UTF-8, Excel's UTF-16 "Unicode text", or what Word saves as plain text on Windows. */
function decode(bytes: Buffer): string {
  // Decoding drops the mark a UTF-16 or UTF-8 file starts with.
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Read the list as text, or say plainly why this file cannot be read. */
function readListFile(filePath: string): string {
  const stat = openFile(filePath, () => statSync(filePath, { throwIfNoEntry: false }));
  if (stat === undefined || !stat.isFile()) {
    throw new ServiceError(visible(`${filePath} is not a file`), 'invalid_input');
  }
  if (stat.size > MAX_FILE_BYTES) {
    throw new ServiceError(
      visible(`${filePath} is over 5 MB — save only the clause list to a file`),
      'invalid_input',
    );
  }
  const text = decode(openFile(filePath, () => readFileSync(filePath)));
  // A PDF announces itself; Word, Excel and other binary files hold NUL characters.
  if (text.startsWith('%PDF-') || text.includes('\0')) {
    throw new ServiceError(
      visible(
        `${filePath} is not a text file — PDF and Word files are not supported, ` +
          'so save the clause list as text, Markdown or CSV',
      ),
      'invalid_input',
    );
  }
  return text;
}

/**
 * `cfr-free clauses <file>` — check a solicitation's clause list.
 *
 * The file and the index are both read on this computer. Unlike `cite-check`,
 * this command never refreshes the index, a stale one included: it makes no
 * network request at all, and the report carries the index date instead.
 *
 * @throws {CommandError} (exit 3) when the index, or Title 48 in it, is missing.
 * @throws {ServiceError} (`invalid_input`) for a file that cannot be read as
 *   text, or that lists no clause.
 */
export function runClausesCommand(config: AppConfig, filePath: string): ClauseReport {
  const text = readListFile(filePath);
  const missing = (what: string): CommandError =>
    new CommandError(
      `${what} — run \`cfr-free update --title ${CLAUSE_TITLE}\` first`,
      EXIT.INDEX_UNAVAILABLE,
    );
  // Opening creates a missing file, so the check comes first (as in `diff`).
  if (!existsSync(config.indexPath)) throw missing(visible(`no index at ${config.indexPath}`));
  const store = Store.open(config.indexPath);
  try {
    // One snapshot of the index: the title check, the clauses and the issue
    // date all describe the same revision of Title 48, even when another
    // process syncs the index while this command reads it.
    return store.readSnapshot(() => {
      if (!store.holdsTitle(CLAUSE_TITLE)) {
        throw missing(`Title ${CLAUSE_TITLE} (FAR and DFARS) is not in the local index`);
      }
      const index = storeIndex(store);
      const listed =
        path.extname(filePath).toLowerCase() === '.csv'
          ? parseClauseCsv(text, index)
          : parseClauseText(text, index);
      if (listed.clauses.length === 0) {
        throw new ServiceError(
          visible(`no clause number such as 52.204-21 or 252.204-7012 found in ${filePath}`),
          'invalid_input',
        );
      }
      return checkClauses(listed, store.getMeta(`title.${CLAUSE_TITLE}.issue_date`));
    });
  } finally {
    store.close();
  }
}

/** The CSV columns, in order: one per field of a row, and the index date on every row. */
const CSV_COLUMNS: readonly (readonly [string, (row: ClauseRow) => string | number | null])[] = [
  ['status', (row) => row.status],
  ['clause', (row) => row.clause],
  ['text', (row) => row.text],
  ['listed_title', (row) => row.listedTitle],
  ['listed_date', (row) => row.listedDate],
  ['indexed_title', (row) => row.indexedTitle],
  ['indexed_date', (row) => row.indexedDate],
  ['alternate', (row) => row.alternate],
  ['mark', (row) => row.mark],
  ['regulation', (row) => row.regulation],
  ['link', (row) => row.link],
  ['note', (row) => row.note],
  ['line', (row) => row.line],
  ['other_lines', (row) => row.otherLines.join(' ')],
];

/**
 * How many of the lines that were not read the table shows. The table is read
 * on a terminal, and it is the only report that stops: the CSV and the JSON
 * report hold every one of them.
 */
const MAX_LINES_SHOWN = 100;

/**
 * The text of a list file, with its control characters shown as text. A list
 * must not be able to write on the terminal: the escape, the carriage return
 * and the bidirectional override are shown, not obeyed. The JSON report
 * escapes them already, and the CSV report writes them as the file holds them.
 *
 * The name of the file and the error texts that name it go through this as
 * well: a name that carries an escape must not write on the terminal either.
 */
function visible(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    const control =
      code < 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069);
    if (!control) {
      out += char;
      continue;
    }
    if (code === 0x09) {
      out += '\\t';
      continue;
    }
    if (code === 0x0a) {
      out += '\\n';
      continue;
    }
    if (code === 0x0d) {
      out += '\\r';
      continue;
    }
    const hex = code.toString(16);
    out += code > 0x7f ? `\\u${hex.padStart(4, '0')}` : `\\x${hex.padStart(2, '0')}`;
  }
  return out;
}

/**
 * The lines that were not read, as the table shows them: the first hundred,
 * and then a line that says how many are not shown, and which report shows
 * every one of them.
 */
function tableLinesNotRead(report: ClauseReport): readonly string[] {
  const { total, lines } = report.linesNotRead;
  const shown = lines.slice(0, MAX_LINES_SHOWN);
  const more = total - shown.length;
  const out = shown.map(({ line, text }) => `    line ${line}: ${visible(text)}`);
  if (more > 0) {
    out.push(
      `    and ${more} more lines are not shown here; --format csv or --format json shows every one of them`,
    );
  }
  return out;
}

function formatCsv(report: ClauseReport): string {
  const date = report.indexDate ?? 'unknown';
  const names = CSV_COLUMNS.map(([name]) => name);
  const rows = report.clauses.map((row) =>
    csvRow([...CSV_COLUMNS.map(([, read]) => String(read(row) ?? '')), date]),
  );
  // A spreadsheet has one table, so a line that was not read is a row with its own status.
  for (const { line, text } of report.linesNotRead.lines) {
    const cells = new Map([
      ['status', 'line not read'],
      ['text', text],
      ['line', String(line)],
    ]);
    rows.push(csvRow([...names.map((name) => cells.get(name) ?? ''), date]));
  }
  return [csvRow([...names, 'index_date']), ...rows].join('');
}

function tableCells(row: readonly string[]): string {
  const columns = [22, 14, 10, 10, 6].map((width, index) => (row[index] ?? '').padEnd(width));
  return `${columns.join('  ')}  ${row[5] ?? ''}`;
}

/** One clause of the table: its row, and under it the line it was read from. */
function tableRow(row: ClauseRow): string[] {
  const lines = [
    tableCells([
      row.status,
      row.clause,
      row.listedDate ?? '-',
      row.indexedDate ?? '-',
      String(row.line),
      '',
    ]),
    `    list: ${visible(row.text)}`,
  ];
  if (row.listedTitle !== null && row.listedTitle !== row.indexedTitle) {
    lines.push(`    listed title: ${visible(row.listedTitle)}`);
    if (row.indexedTitle !== null) lines.push(`    indexed title: ${visible(row.indexedTitle)}`);
  }
  if (row.listedDate !== null && row.listedDate !== row.indexedDate) {
    lines.push(`    listed date: ${row.listedDate}`);
    if (row.indexedDate !== null) lines.push(`    indexed date: ${row.indexedDate}`);
  }
  if (row.alternate !== null) lines.push(`    alternate: ${visible(row.alternate)}`);
  if (row.note !== null) lines.push(`    ${row.note}`);
  if (row.otherLines.length > 0) lines.push(`    also on line ${row.otherLines.join(', ')}`);
  if (row.link !== null) lines.push(`    ${row.link}`);
  return lines;
}

function formatTable(report: ClauseReport): string {
  const counts = CLAUSE_STATUSES.map((status) => `${report.counts[status]} ${status}`).join(', ');
  const { total } = report.linesNotRead;
  // What the report does and does not say comes first, and it is said once.
  const legend = CLAUSE_STATUSES.filter((status) => report.counts[status] > 0).map(
    (status) => `${status}: ${CLAUSE_STATUS_TEXT[status]}`,
  );
  const lines = [
    report.notice,
    '',
    ...legend,
    '',
    `Checked ${report.total} clause(s) against Title ${report.title}, index date ${report.indexDate ?? 'unknown'}: ${counts}; ${total} line(s) not read`,
    '',
    tableCells(['STATUS', 'CLAUSE', 'LISTED', 'INDEXED', 'LINE']),
    ...report.clauses.flatMap(tableRow),
  ];
  if (total > 0) {
    lines.push('', 'LINES NOT READ (no clause was found in them; look at them)');
  }
  lines.push(...tableLinesNotRead(report));
  return `${lines.join('\n')}\n`;
}

/** Render a clause report as a table to read, CSV for a spreadsheet, or JSON. */
export function formatClauseReport(report: ClauseReport, format: ClausesFormat): string {
  if (format === 'json') return `${JSON.stringify(report, null, 2)}\n`;
  return format === 'csv' ? formatCsv(report) : formatTable(report);
}
