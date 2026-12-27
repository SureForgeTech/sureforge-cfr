import { clauseNumberOf, findNumbers } from './clause-number.js';
import {
  readDateCell,
  readNumberCell,
  regulationFits,
  sameDate,
  sameTitle,
  splitClauseLine,
  type ClauseDate,
  type ClauseRecord,
} from './clause-pattern.js';
import { splitCsvRows } from './csv.js';

/**
 * Read the clause list out of a solicitation: plain text, Markdown or CSV.
 *
 * Every non-empty line of the file gets a place: it is a clause, it is a row
 * of a table, or it is a line that was not read. Nothing is taken out of a
 * line: a line is read only when it holds the number, the title and the date
 * in one piece, and then the parts are compared with the index as plain text.
 */

/** The index the reader reads from. */
export interface ClauseIndex {
  /** The index's own record of a clause, or null when the index does not hold it. */
  record(number: string): ClauseRecord | null;
}

/** One plain status for every row of the list. */
export type ClauseStatus =
  'same_as_index' | 'date differs' | 'title differs' | 'not found' | 'needs a person to look';

/** One listed clause, with the line it was read from. */
export interface ListedClause {
  /** The clause number as the index spells it, or as the line wrote it. */
  readonly number: string;
  /** 1-based line (in CSV, the row) the clause stands on. */
  readonly line: number;
  /** The line or row as it was written, word for word. */
  readonly text: string;
  readonly status: ClauseStatus;
  /** The list mark of the line, or an empty string when it has none. */
  readonly mark: string;
  /** The name of the regulation the line gave, or an empty string. */
  readonly regulation: string;
  /** The title as the line wrote it, when the line holds one. */
  readonly listedTitle: string | null;
  /** The date as the line wrote it, when the line holds one. */
  readonly listedDate: ClauseDate | null;
  /** The index's title of the clause, when the index holds it. */
  readonly indexedTitle: string | null;
  /** The index's date of the clause, when the index holds it. */
  readonly indexedDate: ClauseDate | null;
  /** The alternate the line names, when it names one. */
  readonly alternate: string | null;
  /** True when the number was read as a clause number. */
  readonly readable: boolean;
  /** Why a person has to look at it; null when the row says what it says. */
  readonly note: string | null;
}

/** A line of the list that holds no clause. */
export interface UnreadLine {
  readonly line: number;
  readonly text: string;
}

export interface ClauseList {
  readonly clauses: readonly ListedClause[];
  readonly notRead: readonly UnreadLine[];
}

/** What a column of a table holds. */
export type HeaderRole = 'number' | 'title' | 'date';

/**
 * The column headers the reader understands. Every other header names a column
 * the reader cannot read, and then every row of that table goes to a person.
 *
 * The names are held in a map, so that only the names the reader knows are
 * found: a header cell that carries a name the map inherits from elsewhere
 * (`constructor`) names no column the reader knows.
 */
const HEADER_ROLES = new Map<string, HeaderRole>([
  ['number', 'number'],
  ['no', 'number'],
  ['clause', 'number'],
  ['clause no', 'number'],
  ['clause number', 'number'],
  ['provision', 'number'],
  ['provision no', 'number'],
  ['provision number', 'number'],
  ['title', 'title'],
  ['clause title', 'title'],
  ['name', 'title'],
  ['date', 'date'],
  ['effective date', 'date'],
  ['date effective', 'date'],
  ['month/year', 'date'],
  ['month and year', 'date'],
]);

/** What a column header says the column holds, or null when the reader does not know it. */
export function headerRole(cell: string): HeaderRole | null {
  return HEADER_ROLES.get(headerName(cell)) ?? null;
}

/**
 * The name of a column, as the header writes it: without the marks at its
 * front, without the spaces at its end, without the full stop or the colon at
 * its end, and with the runs of spaces inside it made one space.
 *
 * The text is read step by step. An expression that scans the same run of
 * spaces from every position is slow on a long cell, and a header cell may be
 * as long as the row that holds it.
 */
function headerName(cell: string): string {
  let text = cell.replace(/^[#\s]+/, '');
  text = stripTrailingWhitespace(text);
  const last = text.charAt(text.length - 1);
  if (last === ':' || last === '\uFF1A') text = text.slice(0, -1);
  let end = text.length;
  while (end > 0) {
    const char = text.charAt(end - 1);
    if (char !== '.' && char !== ':') break;
    end -= 1;
  }
  text = text.slice(0, end);
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** The text without the whitespace at its end, read by a backward scan. */
function stripTrailingWhitespace(text: string): string {
  let end = text.length;
  while (end > 0 && isWhitespace(text.charAt(end - 1))) end -= 1;
  return end === text.length ? text : text.slice(0, end);
}

/** Whether a character is whitespace. */
function isWhitespace(char: string): boolean {
  return char !== '' && /\s/.test(char);
}

/**
 * The columns of a header row, or null when one of them is not known. A table
 * that names no number, no title or no date is not read.
 */
function readHeader(cells: readonly string[]): readonly HeaderRole[] | null {
  if (cells.length < 2) return null;
  const roles = cells.map((cell) => headerRole(cell));
  if (roles.some((role) => role === null)) return null;
  const columns = roles as readonly HeaderRole[];
  if (!columns.includes('number')) return null;
  if (!columns.includes('title')) return null;
  if (!columns.includes('date')) return null;
  // A header that names the same column twice is a header the reader cannot
  // read: one of the columns it names would never be compared, and a row of
  // the table that holds fewer cells than the header would be judged without
  // that column.
  if (new Set(columns).size !== columns.length) return null;
  return columns;
}

const MORE_THAN_ONE = 'more than one clause number on this line';
const UNREADABLE = 'looks like a clause number, but cannot be read as one';
const NOT_IN_INDEX =
  'not in the indexed Title 48: it may be a local clause, or a clause since removed or renumbered';
const NO_TITLE = 'the indexed clause has no title';
const NO_DATE = 'the indexed clause prints no date';
const DOES_NOT_SPLIT = 'the line does not hold the number, the title and the date in one piece';
const NO_HEADER = 'the table has no header row the reader knows';
const CELL_MISMATCH = 'a cell of the row is not what the index holds';
const REGULATION = 'the name of the regulation does not fit the number';
const ALTERNATE = 'an alternate is named here';
const DATE_DIFFERS =
  'the listed date and the indexed date differ: a different date is something to check, not an error';
const TITLE_DIFFERS = 'the listed title and the indexed title differ';
const TITLE_AND_DATE = 'the listed title and the indexed title differ, and so do the dates';

/** An alternate, as a list writes it. */
const ALTERNATE_RE = /(?:\balternates?\b|\balt\b)/i;

/**
 * The alternate a line names, in the line itself or in the line behind it, or
 * null when no alternate is named.
 */
function alternateNamed(text: string, next: Row | undefined): string | null {
  const here = ALTERNATE_RE.exec(text);
  if (here !== null) return text.slice(here.index).trim();
  if (next !== undefined) {
    const behind = ALTERNATE_RE.exec(next.text);
    if (behind !== null) return next.text.trim();
  }
  return null;
}

/** A line of a table has one cell for every column; a line of text has one cell. */
interface Row {
  readonly line: number;
  readonly cells: readonly string[];
  readonly table: boolean;
  /** The row as it was written, for quoting it back. */
  readonly text: string;
  /** The columns of the table the row stands in, or null when it has no header. */
  readonly header: readonly HeaderRole[] | null;
  /** True when the row is the header row of its table. */
  readonly isHeader: boolean;
}

/** The cells of a row, by the column they are in. */
interface RowCells {
  readonly number: { readonly regulation: string; readonly number: string };
  readonly title: string;
  readonly date: ClauseDate;
  /** The cells of the row that were compared with the index, by their place in it. */
  readonly compared: readonly number[];
}

/**
 * Every cell of the row must be one of the cells that were compared.
 *
 * The reader compares one cell for each column the header names, and the row
 * must hold nothing else: a cell the reader did not compare is a part of the
 * row that was not read, and the row goes to a person. A header that names
 * the same column twice is a header the reader cannot read, and every row of
 * that table goes to a person.
 */
function everyCellCompared(row: Row, cells: RowCells): boolean {
  if (cells.compared.length !== row.cells.length) return false;
  return row.cells.every((cell, at) => cell.trim() === '' || cells.compared.includes(at));
}

/**
 * Give every row of the list its place. Each row is read on its own: nothing
 * above it and nothing below it can change what it says, except an alternate,
 * which travels with the line it stands behind.
 */
class ListReader {
  private readonly clauses: ListedClause[] = [];
  private readonly notRead: UnreadLine[] = [];

  constructor(private readonly index: ClauseIndex) {}

  read(rows: readonly Row[]): void {
    for (const [at, row] of rows.entries()) {
      if (row.text.trim() === '') continue;
      const next = nextRowWithText(rows, at + 1);
      if (row.table) {
        this.readRow(row, next);
        continue;
      }
      this.readLine(row, next);
    }
  }

  finish(): ClauseList {
    return { clauses: this.clauses, notRead: this.notRead };
  }

  /** A line with one clause number in it. */
  private readLine(row: Row, next: Row | undefined): void {
    const found = findNumbers(row.text);
    if (found.length === 0) {
      this.notRead.push({ line: row.line, text: row.text });
      return;
    }
    if (found.length > 1) {
      this.person(row, found[0]?.number ?? '', MORE_THAN_ONE, false, null);
      return;
    }
    const number = found[0];
    if (number === undefined || !number.readable) {
      this.person(row, number?.number ?? '', UNREADABLE, false, null);
      return;
    }
    const alternate = alternateNamed(row.text, next);
    const parts = splitClauseLine(row.text);
    if (parts === null || clauseNumberOf(parts.number) !== number.number) {
      this.person(row, number.number, DOES_NOT_SPLIT, true, alternate);
      return;
    }
    if (!regulationFits(parts.regulation, parts.number)) {
      this.person(row, number.number, REGULATION, true, alternate);
      return;
    }
    if (alternate !== null) {
      this.person(row, number.number, ALTERNATE, true, alternate);
      return;
    }
    this.compare(row, number.number, parts.mark, parts.regulation, parts.title, parts.date);
  }

  /** A row of a table. */
  private readRow(row: Row, next: Row | undefined): void {
    if (row.isHeader && row.header !== null) {
      // The header row names the columns; it is a heading, not a clause.
      this.notRead.push({ line: row.line, text: row.text });
      return;
    }
    const found = findNumbers(row.cells.join(' '));
    if (found.length === 0) {
      this.notRead.push({ line: row.line, text: row.text });
      return;
    }
    if (found.length > 1) {
      this.person(row, found[0]?.number ?? '', MORE_THAN_ONE, false, null);
      return;
    }
    const number = found[0];
    if (number === undefined || !number.readable) {
      this.person(row, number?.number ?? '', UNREADABLE, false, null);
      return;
    }
    const alternate = alternateNamed(row.text, next);
    if (row.header === null) {
      this.person(row, number.number, NO_HEADER, true, alternate);
      return;
    }
    const cells = this.cellsOf(row);
    if (cells === null) {
      this.person(row, number.number, CELL_MISMATCH, true, alternate);
      return;
    }
    this.readCells(row, number.number, cells, alternate);
  }

  /** A row whose cells are read: the number, the title and the date. */
  private readCells(row: Row, number: string, cells: RowCells, alternate: string | null): void {
    if (clauseNumberOf(cells.number.number) !== number) {
      this.person(row, number, CELL_MISMATCH, true, alternate);
      return;
    }
    if (!regulationFits(cells.number.regulation, cells.number.number)) {
      this.person(row, number, REGULATION, true, alternate);
      return;
    }
    if (alternate !== null) {
      this.person(row, number, ALTERNATE, true, alternate);
      return;
    }
    // The row is compared only when every cell of it was compared.
    if (!everyCellCompared(row, cells)) {
      this.person(row, number, CELL_MISMATCH, true, alternate);
      return;
    }
    this.compare(row, number, '', cells.number.regulation, cells.title, cells.date);
  }

  /** The cells of the row, read as the columns the header names. */
  private cellsOf(row: Row): RowCells | null {
    const header = row.header;
    if (header === null) return null;
    let numberCell: string | null = null;
    let titleCell: string | null = null;
    let dateCell: string | null = null;
    /** The place of every cell that was compared. */
    let numberAt = -1;
    let titleAt = -1;
    let dateAt = -1;
    for (const [at, cell] of row.cells.entries()) {
      // A cell the header does not name is not compared: the check at the end
      // of the comparison sends the row to a person.
      if (at >= header.length) continue;
      const role = header[at];
      if (role === 'number') {
        numberCell = cell;
        numberAt = at;
      } else if (role === 'title') {
        titleCell = cell;
        titleAt = at;
      } else {
        dateCell = cell;
        dateAt = at;
      }
    }
    if (numberCell === null || titleCell === null || dateCell === null) return null;
    const number = readNumberCell(numberCell);
    if (number === null) return null;
    const title = titleCell.trim();
    if (title === '') return null;
    const date = readDateCell(dateCell);
    if (date === null) return null;
    return { number, title, date, compared: [numberAt, titleAt, dateAt].filter((at) => at >= 0) };
  }

  /** The clause against the one the index holds. */
  private compare(
    row: Row,
    number: string,
    mark: string,
    regulation: string,
    title: string,
    date: ClauseDate,
  ): void {
    const record = this.index.record(number);
    if (record === null) {
      this.clauses.push({
        number,
        line: row.line,
        text: row.text,
        status: 'not found',
        mark,
        regulation,
        listedTitle: title,
        listedDate: date,
        indexedTitle: null,
        indexedDate: null,
        alternate: null,
        readable: true,
        note: NOT_IN_INDEX,
      });
      return;
    }
    if (record.title === '') {
      this.person(row, number, NO_TITLE, true, null, title, date);
      return;
    }
    if (record.date === null) {
      this.person(row, number, NO_DATE, true, null, title, date);
      return;
    }
    const titleSame = sameTitle(title, record.title);
    const dateSame = sameDate(date, record.date);
    const status: ClauseStatus = titleSame
      ? dateSame
        ? 'same_as_index'
        : 'date differs'
      : 'title differs';
    const note = titleSame
      ? dateSame
        ? null
        : DATE_DIFFERS
      : dateSame
        ? TITLE_DIFFERS
        : TITLE_AND_DATE;
    this.clauses.push({
      number,
      line: row.line,
      text: row.text,
      status,
      mark,
      regulation,
      listedTitle: title,
      listedDate: date,
      indexedTitle: record.title,
      indexedDate: record.date,
      alternate: null,
      readable: true,
      note,
    });
  }

  /** The clause goes to a person, with the whole line quoted. */
  private person(
    row: Row,
    number: string,
    note: string,
    readable: boolean,
    alternate: string | null,
    title: string | null = null,
    date: ClauseDate | null = null,
  ): void {
    this.clauses.push({
      number,
      line: row.line,
      text: row.text,
      status: 'needs a person to look',
      mark: '',
      regulation: '',
      listedTitle: title,
      listedDate: date,
      indexedTitle: null,
      indexedDate: null,
      alternate,
      readable,
      note,
    });
  }
}

/** The next row of the list that holds something. */
function nextRowWithText(rows: readonly Row[], from: number): Row | undefined {
  for (let at = from; at < rows.length; at += 1) {
    const row = rows[at];
    if (row !== undefined && row.text.trim() !== '') return row;
  }
  return undefined;
}

/** Read rows in order. */
export function readRows(rows: readonly Row[], index: ClauseIndex): ClauseList {
  const reader = new ListReader(index);
  reader.read(rows);
  return reader.finish();
}

/** The cells of a Markdown table row; the borders of the row are not cells. */
function markdownCells(line: string): readonly string[] {
  const cells = line.split('|').map((cell) => cell.trim());
  if (cells[0] === '' && cells.length > 1) {
    return cells[cells.length - 1] === '' ? cells.slice(1, -1) : cells.slice(1);
  }
  return cells;
}

/**
 * A header row names the columns: its first cell is a column name the reader
 * knows. A row that does not name a column is a row of data.
 */
function isHeaderRow(row: Row): boolean {
  const first = row.cells[0];
  return first !== undefined && headerRole(first) !== null;
}

/**
 * Give every row of the list the header of the table it stands in.
 *
 * A header belongs to ONE table. The rows that follow a header row stand in
 * that table, until the next header row; a line that is not a table row ends
 * the table, so the next header row is the header of the next table. A CSV
 * file is one table, and a header line further down it is the header of the
 * table that follows it.
 */
function withHeaders(rows: readonly Row[]): readonly Row[] {
  let header: readonly HeaderRole[] | null = null;
  return rows.map((row) => {
    if (!row.table) {
      header = null;
      return { ...row, header: null, isHeader: false };
    }
    if (isHeaderRow(row)) {
      header = readHeader(row.cells);
      return { ...row, header, isHeader: true };
    }
    return { ...row, header, isHeader: false };
  });
}

/** Read plain text or Markdown: one entry a line, or one a table row. */
export function parseClauseText(text: string, index: ClauseIndex): ClauseList {
  const lines = text.split(/\r\n|\r|\n/);
  return readRows(
    withHeaders(
      lines.map((line, at): Row => {
        const table = line.indexOf('|') !== line.lastIndexOf('|');
        return {
          line: at + 1,
          cells: table ? markdownCells(line) : [line.trim()],
          table,
          text: line,
          header: null,
          isHeader: false,
        };
      }),
    ),
    index,
  );
}

/** Read CSV, with or without a header row. `line` is the row number, the header included. */
export function parseClauseCsv(text: string, index: ClauseIndex): ClauseList {
  return readRows(
    withHeaders(
      splitCsvRows(text).map((row, at): Row => ({
        line: at + 1,
        cells: row.cells.map((cell) => cell.trim()),
        table: true,
        text: row.text,
        header: null,
        isHeader: false,
      })),
    ),
    index,
  );
}
