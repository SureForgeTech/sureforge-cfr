import {
  listClause,
  shareWords,
  shortWords,
  startsEntry,
  type ListedClause,
} from './clause-entry.js';
import { findNumbers, type FoundNumber } from './clause-number.js';
import {
  clipWords,
  formatClauseDate,
  hasWords,
  namesVersion,
  saysChanged,
} from './clause-words.js';

/**
 * Read the rows of a table or a CSV file. The first clause number in a row is
 * the row's entry. Every other cell counts as words listed for it, unless the
 * header names a column that is about something else.
 */

export interface TableRow {
  readonly line: number;
  readonly cells: readonly string[];
}

/** Where a table's header says things are; -1 when it does not. */
interface TableColumns {
  readonly title: number;
  readonly date: number;
  readonly alternate: number;
  readonly alternateDate: number;
  readonly deviation: number;
  /** Columns that say nothing about which version of the clause is meant. */
  readonly aside: ReadonlySet<number>;
}

const NO_COLUMNS: TableColumns = {
  ...{ title: -1, date: -1, alternate: -1, alternateDate: -1, deviation: -1 },
  aside: new Set(),
};

const ASIDE_RE =
  /^(?:#|line|item|row|no|no\.|s\/n|seq|section|ucf section|page|type|link|url|prescribed (?:in|by|at)|prescription|ibr|by reference|incorporated by reference|full text|provision or clause|p or c)(?:| no| no\.| number)$/i;

/** Read a header row; null when no cell of the row names a column. */
function columnsOf(header: readonly string[]): TableColumns | null {
  const at = (name: RegExp, not?: RegExp): number =>
    header.findIndex((cell) => name.test(cell) && not?.test(cell) !== true);
  const columns = {
    title: at(/title|name|description|subject/i, /\balt|deviation/i),
    date: at(/date|effective/i, /\balt|deviation/i),
    alternate: at(/\balt/i, /date|effective/i),
    alternateDate: at(/\balt.{0,20}(?:date|effective)|(?:date|effective).{0,20}\balt/i),
    deviation: at(/deviation/i),
    aside: new Set(header.flatMap((cell, index) => (ASIDE_RE.test(cell) ? [index] : []))),
  };
  const { aside, ...named } = columns;
  return aside.size > 0 || Object.values(named).some((index) => index >= 0) ? columns : null;
}

/** A cell that says there is nothing to say. */
const EMPTY_RE = /^(?:\W*|\W*(?:n\/a|na|none|no|n|basic)\W*)$/i;

/** Excel's own number for a day, 30000 (1982) to 59999 (2064), as the month and year it shows. */
function dateCell(cell: string): string {
  if (!/^[345]\d{4}$/.test(cell)) return EMPTY_RE.test(cell) ? '' : cell;
  const day = new Date(Date.UTC(1899, 11, 30) + Number(cell) * 86_400_000);
  return formatClauseDate({ month: day.getUTCMonth() + 1, year: day.getUTCFullYear() });
}

function alternateCell(cell: string): string {
  if (EMPTY_RE.test(cell)) return '';
  return /\balt/i.test(cell) ? cell : `Alternate ${cell}`;
}

function deviationCell(cell: string): string {
  if (EMPTY_RE.test(cell)) return '';
  return /^\W*(?:x|y|yes|true)\W*$/i.test(cell) ? 'deviation' : `deviation ${cell}`;
}

/** The cell without a number the row already has: some lists repeat it before the title. */
function withoutNumber(cell: string, found: readonly FoundNumber[], number: string): string {
  let kept = '';
  let from = 0;
  for (const item of found) {
    if (item.number !== number) continue;
    kept += cell.slice(from, item.start);
    from = item.end;
  }
  return kept + cell.slice(from);
}

/** The words of a row beside the cell its number stands in, in the order they are read. */
function wordsBeside(cells: readonly string[], home: number, columns: TableColumns): string {
  const take = (column: number): string => (column === home ? '' : (cells[column] ?? ''));
  const alternateDate = dateCell(take(columns.alternateDate));
  const alternate = alternateCell(take(columns.alternate));
  const dated =
    alternateDate === '' ? '' : `${alternate === '' ? 'an alternate' : ''} (${alternateDate})`;
  const named = [
    take(columns.title),
    dateCell(take(columns.date)),
    alternate + dated,
    deviationCell(take(columns.deviation)),
  ];
  const { title, date, alternateDate: second, deviation } = columns;
  const read = new Set([home, title, date, columns.alternate, second, deviation]);
  const others = cells.filter((cell, index) => {
    if (read.has(index) || (index < home && startsEntry(cell))) return false;
    return !columns.aside.has(index) || saysChanged(cell) || namesVersion(cell);
  });
  // A date cell belongs to the clause, so it is read before an alternate's cell.
  const isAlternate = (cell: string): boolean => /^\W*alt/i.test(cell);
  const ordered = [...others.filter((cell) => !isAlternate(cell)), ...others.filter(isAlternate)];
  return clipWords([...named, ...ordered].join(' | '));
}

/** `DFARS` in a cell of its own before a number of the FAR. */
function conflictBeside(cell: string | undefined, { number }: FoundNumber): string | null {
  if (cell === undefined || !/^d?fars?$/i.test(cell)) return null;
  return findNumbers(`${cell} ${number}`)[0]?.conflict ?? null;
}

function readRow({ cells, line }: TableRow, columns: TableColumns): ListedClause[] {
  const numbers = cells.map(findNumbers);
  const home = numbers.findIndex((found) => found.length > 0);
  const first = numbers[home]?.[0];
  if (first === undefined) return [];
  const plain = cells.map((cell, index) =>
    index === home ? cell : withoutNumber(cell, numbers[index] ?? [], first.number),
  );
  const beside = wordsBeside(plain, home, columns);
  const besideOthers = shortWords(beside);
  return numbers.flatMap((found, index) => {
    const shares = shareWords(cells[index] ?? '', found);
    return found.flatMap((item, at) => {
      const share = shares[at];
      if (share === undefined || (index !== home && item.number === first.number)) return [];
      if (index !== home) return [listClause(item, line, share)];
      const words = `${share.words} | ${at === 0 ? beside : besideOthers}`;
      // Two numbers in one cell: the rest of the row may be about either.
      const named = { ...item, conflict: item.conflict ?? conflictBeside(cells[home - 1], item) };
      return [listClause(named, line, { words, entry: share.entry && at === 0, mention: false })];
    });
  });
}

/** True when a row without a number goes on with the row above it. */
function continues(cells: readonly string[], home: number): boolean {
  const text = cells.join(' | ');
  return hasWords(text) && ((cells[home] ?? '') === '' || namesVersion(text));
}

/** One entry of a table: its row, and the rows that go on with it. */
interface TableEntry {
  readonly rows: TableRow[];
  /** The cell its number stands in. */
  readonly home: number;
  readonly columns: TableColumns;
}

/** Bring the rows of an entry into one, cell by cell. */
function mergeRows({ rows }: TableEntry): TableRow {
  const merged: string[][] = [];
  for (const { cells } of rows) {
    for (const [index, cell] of cells.entries()) {
      const above = (merged[index] ??= []);
      if (cell !== '') above.push(cell);
    }
  }
  return { line: rows[0]?.line ?? 0, cells: merged.map((parts) => parts.join('\n')) };
}

/** Read every row, with or without a header; `after` is a line under the table that goes with it. */
export function readTable(rows: readonly TableRow[], after = ''): ListedClause[] {
  const entries: TableEntry[] = [];
  let columns = NO_COLUMNS;
  for (const row of rows) {
    const home = row.cells.findIndex((cell) => findNumbers(cell).length > 0);
    const last = entries.at(-1);
    if (home >= 0) {
      entries.push({ rows: [row], home, columns });
    } else if (last !== undefined && continues(row.cells, last.home)) {
      // A long title, or a deviation, on a row of its own.
      last.rows.push(row);
    } else if (row.cells.some(hasWords)) {
      columns = columnsOf(row.cells) ?? columns;
    }
  }
  return entries.flatMap((entry, at) => {
    const { line, cells } = mergeRows(entry);
    const more = at === entries.length - 1 && after !== '' ? [after] : [];
    return readRow({ line, cells: [...cells, ...more] }, entry.columns);
  });
}
