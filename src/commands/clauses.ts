import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import { parseClauseCsv, parseClauseText } from '../core/clause-list.js';
import {
  checkClauses,
  CLAUSE_STATUSES,
  CLAUSE_TITLE,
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

/** Read the list as text, or say plainly why this file cannot be read. */
function readListFile(filePath: string): string {
  const stat = statSync(filePath, { throwIfNoEntry: false });
  if (stat === undefined || !stat.isFile()) {
    throw new ServiceError(`${filePath} is not a file`, 'invalid_input');
  }
  if (stat.size > MAX_FILE_BYTES) {
    throw new ServiceError(
      `${filePath} is over 5 MB — save only the clause list to a file`,
      'invalid_input',
    );
  }
  const bytes = readFileSync(filePath);
  // Excel's "Unicode text" is UTF-16 with this mark. Decoding drops either mark.
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
  const text = new TextDecoder(utf16 ? 'utf-16le' : 'utf-8').decode(bytes);
  // A PDF announces itself; Word, Excel and other binary files hold NUL characters.
  if (text.startsWith('%PDF-') || text.includes('\0')) {
    throw new ServiceError(
      `${filePath} is not a text file — PDF and Word files are not supported, ` +
        'so save the clause list as text, Markdown or CSV',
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
  const listed =
    path.extname(filePath).toLowerCase() === '.csv' ? parseClauseCsv(text) : parseClauseText(text);
  if (listed.length === 0) {
    throw new ServiceError(
      `no clause number such as 52.204-21 or 252.204-7012 found in ${filePath}`,
      'invalid_input',
    );
  }
  const missing = (what: string): CommandError =>
    new CommandError(
      `${what} — run \`cfr-free update --title ${CLAUSE_TITLE}\` first`,
      EXIT.INDEX_UNAVAILABLE,
    );
  // Opening creates a missing file, so the check comes first (as in `diff`).
  if (!existsSync(config.indexPath)) throw missing(`no index at ${config.indexPath}`);
  const store = Store.open(config.indexPath);
  try {
    if (!store.holdsTitle(CLAUSE_TITLE)) {
      throw missing(`Title ${CLAUSE_TITLE} (FAR and DFARS) is not in the local index`);
    }
    return checkClauses(store, listed);
  } finally {
    store.close();
  }
}

/** The CSV columns, in order: one per field of a row, and the index date on every row. */
const CSV_COLUMNS: readonly (readonly [string, (row: ClauseRow) => string | number | null])[] = [
  ['status', (row) => row.status],
  ['clause', (row) => row.clause],
  ['listed_title', (row) => row.listedTitle],
  ['indexed_heading', (row) => row.indexedHeading],
  ['listed_date', (row) => row.listedDate],
  ['indexed_date', (row) => row.indexedDate],
  ['alternate', (row) => row.alternate],
  ['alternate_listed_date', (row) => row.alternateListedDate],
  ['alternate_indexed_date', (row) => row.alternateIndexedDate],
  ['link', (row) => row.link],
  ['note', (row) => row.note],
  ['line', (row) => row.line],
];

function formatCsv(report: ClauseReport): string {
  const rows = report.clauses.map((row) =>
    csvRow([
      ...CSV_COLUMNS.map(([, read]) => String(read(row) ?? '')),
      report.indexDate ?? 'unknown',
    ]),
  );
  return [csvRow([...CSV_COLUMNS.map(([name]) => name), 'index_date']), ...rows].join('');
}

function formatTable(report: ClauseReport): string {
  const counts = CLAUSE_STATUSES.map((status) => `${report.counts[status]} ${status}`).join(', ');
  const cells = (row: readonly string[]): string =>
    [22, 14, 8, 8].map((width, index) => (row[index] ?? '').padEnd(width)).join('  ') +
    `  ${row[4] ?? ''}`;
  const lines = [
    `Checked ${report.total} clause(s) against Title ${report.title}, index date ${report.indexDate ?? 'unknown'}: ${counts}`,
    '',
    cells(['STATUS', 'CLAUSE', 'LISTED', 'INDEXED', 'TITLE']),
  ];
  for (const row of report.clauses) {
    const title = row.indexedHeading ?? row.listedTitle ?? '';
    lines.push(
      cells([row.status, row.clause, row.listedDate ?? '-', row.indexedDate ?? '-', title]),
    );
    if (row.status === 'title differs') lines.push(`    listed title: ${row.listedTitle ?? ''}`);
    if (row.alternate !== null) {
      const listed = row.alternateListedDate ?? '-';
      lines.push(
        `    ${row.alternate}: listed ${listed}, indexed ${row.alternateIndexedDate ?? '-'}`,
      );
    }
    if (row.note !== null) lines.push(`    ${row.note}`);
    if (row.link !== null) lines.push(`    ${row.link}`);
  }
  return `${[...lines, '', report.notice].join('\n')}\n`;
}

/** Render a clause report as a table to read, CSV for a spreadsheet, or JSON. */
export function formatClauseReport(report: ClauseReport, format: ClausesFormat): string {
  if (format === 'json') return `${JSON.stringify(report, null, 2)}\n`;
  return format === 'csv' ? formatCsv(report) : formatTable(report);
}
