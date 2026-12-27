import { findNumbers } from './clause-number.js';
import {
  dateCellPattern,
  linePattern,
  numberCellPattern,
  titleCellPattern,
  type ClauseDate,
  type ClauseRecord,
} from './clause-pattern.js';
import { splitCsvRows } from './csv.js';

/**
 * Read the clause list out of a solicitation: plain text, Markdown or CSV.
 *
 * Every non-empty line of the file gets a place: it is a clause, it is a row
 * of a table, or it is a line that was not read. Nothing is taken out of a
 * line: a clause is `same_as_index` only when its whole line is the index's
 * own record of that clause, and every other clause goes to a person with the
 * whole line quoted.
 */

/** The index the reader reads from. */
export interface ClauseIndex {
  /** The index's own record of a clause, or null when the index does not hold it. */
  record(number: string): ClauseRecord | null;
}

export type ClauseStatus = 'same_as_index' | 'needs a person to look';

/** One listed clause, with the line it was read from. */
export interface ListedClause {
  /** The clause number as the index spells it, or as the line wrote it. */
  readonly number: string;
  /** 1-based line (in CSV, the row) the clause stands on. */
  readonly line: number;
  /** The line or row as it was written, word for word. */
  readonly text: string;
  readonly status: ClauseStatus;
  /** The index's title of the clause, when the index holds it. */
  readonly title: string | null;
  /** The index's date of the clause, when the index holds it. */
  readonly date: ClauseDate | null;
  /** Why a person has to look at it; null when the clause is the same as the index. */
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
 */
const HEADER_ROLES: Readonly<Record<string, HeaderRole>> = {
  number: 'number',
  no: 'number',
  clause: 'number',
  'clause no': 'number',
  'clause number': 'number',
  provision: 'number',
  'provision no': 'number',
  'provision number': 'number',
  title: 'title',
  'clause title': 'title',
  name: 'title',
  date: 'date',
  'effective date': 'date',
  'date effective': 'date',
  'month/year': 'date',
  'month and year': 'date',
};

/** What a column header says the column holds, or null when the reader does not know it. */
export function headerRole(cell: string): HeaderRole | null {
  const whole = cell
    .replace(/^[#\s]+/, '')
    .replace(/\s+$/, '')
    .replace(/[:\uFF1A]\s*$/, '')
    .replace(/[.:]+$/, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  return HEADER_ROLES[whole] ?? null;
}

/** The columns of a header row, or null when one of them is not known. */
function readHeader(cells: readonly string[]): readonly HeaderRole[] | null {
  if (cells.length < 2) return null;
  const roles = cells.map((cell) => headerRole(cell));
  if (roles.some((role) => role === null)) return null;
  const columns = roles as readonly HeaderRole[];
  // A table without a column of numbers names no clause.
  if (!columns.includes('number')) return null;
  return columns;
}

const NOT_IN_INDEX =
  'not in the indexed Title 48: it may be a local clause, or a clause since removed or renumbered';
const MORE_THAN_ONE = 'more than one clause number on this line';
const UNREADABLE = 'looks like a clause number, but cannot be read as one';
const NO_TITLE = 'the indexed clause has no title';
const NO_DATE = 'the indexed clause prints no date';
const DOES_NOT_MATCH = 'the line is not the clause as the index holds it';
const NO_HEADER = 'the table has no header row the reader knows';
const CELL_MISMATCH = 'a cell of the row is not what the index holds';

/** A line of a table has one cell for every column; a line of text has one cell. */
interface Row {
  readonly line: number;
  readonly cells: readonly string[];
  readonly table: boolean;
  /** The row as it was written, for quoting it back. */
  readonly text: string;
}

/**
 * Give every row of the list its place. Each row is read on its own: nothing
 * above it and nothing below it can change what it says.
 */
class ListReader {
  private readonly clauses: ListedClause[] = [];
  private readonly notRead: UnreadLine[] = [];
  /** The columns of the table, when its first row names them. */
  private header: readonly HeaderRole[] | null = null;
  /** True once the first row of the table has been seen. */
  private headerSeen = false;

  constructor(private readonly index: ClauseIndex) {}

  read(row: Row): void {
    if (row.text.trim() === '') return;
    if (row.table) {
      this.readRow(row);
      return;
    }
    this.readLine(row);
  }

  finish(): ClauseList {
    return { clauses: this.clauses, notRead: this.notRead };
  }

  /** A line with one clause number in it. */
  private readLine(row: Row): void {
    const found = findNumbers(row.text);
    if (found.length === 0) {
      this.notRead.push({ line: row.line, text: row.text });
      return;
    }
    if (found.length > 1) {
      this.person(row, found[0]?.number ?? '', MORE_THAN_ONE);
      return;
    }
    const number = found[0];
    if (number === undefined || !number.readable) {
      this.person(row, number?.number ?? '', UNREADABLE);
      return;
    }
    const record = this.index.record(number.number);
    if (record === null) {
      this.person(row, number.number, NOT_IN_INDEX);
      return;
    }
    const pattern = linePattern(record);
    if (pattern === null) {
      this.person(row, number.number, record.title === '' ? NO_TITLE : NO_DATE);
      return;
    }
    if (pattern.test(row.text)) {
      this.sameAsIndex(row, number.number, record);
      return;
    }
    this.person(row, number.number, DOES_NOT_MATCH);
  }

  /** A row of a table. */
  private readRow(row: Row): void {
    if (!this.headerSeen) {
      this.headerSeen = true;
      const header = readHeader(row.cells);
      if (header !== null) {
        this.header = header;
        // The header row names no clause: it is a line that was not read.
        this.notRead.push({ line: row.line, text: row.text });
        return;
      }
    }
    const found = findNumbers(row.cells.join(' '));
    if (found.length === 0) {
      this.notRead.push({ line: row.line, text: row.text });
      return;
    }
    if (found.length > 1) {
      this.person(row, found[0]?.number ?? '', MORE_THAN_ONE);
      return;
    }
    const number = found[0];
    if (number === undefined || !number.readable) {
      this.person(row, number?.number ?? '', UNREADABLE);
      return;
    }
    const record = this.index.record(number.number);
    if (record === null) {
      this.person(row, number.number, NOT_IN_INDEX);
      return;
    }
    if (this.header === null) {
      this.person(row, number.number, NO_HEADER);
      return;
    }
    if (!this.cellsMatch(row, record)) {
      this.person(row, number.number, CELL_MISMATCH);
      return;
    }
    this.sameAsIndex(row, number.number, record);
  }

  /** Whether every cell of the row is what the index holds. */
  private cellsMatch(row: Row, record: ClauseRecord): boolean {
    const header = this.header;
    if (header === null || row.cells.length !== header.length) return false;
    for (const [at, cell] of row.cells.entries()) {
      const role = header[at];
      const pattern =
        role === 'number'
          ? numberCellPattern(record)
          : role === 'title'
            ? titleCellPattern(record)
            : dateCellPattern(record);
      if (pattern === null || !pattern.test(cell)) return false;
    }
    return true;
  }

  /** The clause is the one the index holds. */
  private sameAsIndex(row: Row, number: string, record: ClauseRecord): void {
    this.clauses.push({
      number,
      line: row.line,
      text: row.text,
      status: 'same_as_index',
      title: record.title,
      date: record.date,
      note: null,
    });
  }

  /** The clause goes to a person, with the whole line quoted. */
  private person(row: Row, number: string, note: string): void {
    this.clauses.push({
      number,
      line: row.line,
      text: row.text,
      status: 'needs a person to look',
      title: null,
      date: null,
      note,
    });
  }
}

/** Read rows in order. */
export function readRows(rows: Iterable<Row>, index: ClauseIndex): ClauseList {
  const reader = new ListReader(index);
  for (const row of rows) reader.read(row);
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

/** Read plain text or Markdown: one entry a line, or one a table row. */
export function parseClauseText(text: string, index: ClauseIndex): ClauseList {
  const lines = text.split(/\r\n|\r|\n/);
  return readRows(
    lines.map((line, index_): Row => {
      const table = line.indexOf('|') !== line.lastIndexOf('|');
      return {
        line: index_ + 1,
        cells: table ? markdownCells(line) : [line.trim()],
        table,
        text: line,
      };
    }),
    index,
  );
}

/** Read CSV, with or without a header row. `line` is the row number, the header included. */
export function parseClauseCsv(text: string, index: ClauseIndex): ClauseList {
  return readRows(
    splitCsvRows(text).map((row, at): Row => ({
      line: at + 1,
      cells: row.cells.map((cell) => cell.trim()),
      table: true,
      text: row.text,
    })),
    index,
  );
}
