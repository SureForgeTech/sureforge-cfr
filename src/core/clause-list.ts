import { readLead, type ListedClause, type UnreadLine } from './clause-entry.js';
import { headerRole, neutralHeading, type HeaderRole } from './clause-layout.js';
import {
  clauseConflict,
  cleanLine,
  findNumbers,
  joinSplitNumbers,
  type FoundNumber,
} from './clause-number.js';
import { hasLeftover, readDetails, type ClauseDate, type ListedDetails } from './clause-words.js';
import { splitCsv } from './csv.js';

/**
 * Read the clause list out of a solicitation: plain text, Markdown or CSV.
 *
 * The text is cut into blocks by the neutral headings alone, and a table is a
 * block of its own. A block that holds a line, or a few words, the reader did
 * not fully understand sends every clause in it to a person: the reader never
 * guesses whether a line belongs to the clause above it or to the one below.
 *
 * Every step walks its input once, so a hostile file costs time in proportion
 * to its size, and a list comes back whole.
 */

export type { UnreadLine } from './clause-entry.js';

export interface ClauseList {
  readonly clauses: readonly ListedClause[];
  readonly notRead: readonly UnreadLine[];
}

/** A line of text is a row with one cell; a table row has a cell for every column. */
interface Row {
  readonly line: number;
  readonly cells: readonly string[];
  readonly table: boolean;
  /** The row as it was written, for quoting it back. */
  readonly text: string;
}

/** One clause as the reader saw it, before the block it stands in is closed. */
interface Entry {
  readonly number: string;
  readonly readable: boolean;
  readonly line: number;
  readonly conflict: string | null;
  readonly title: string;
  readonly date: ClauseDate | null;
  readonly header: string | null;
}

/** A block of the list: the clauses of it, and what it holds that was not read. */
interface Block {
  readonly entries: Entry[];
  readonly unclear: UnreadLine[];
  /** True for a table, which is a block of its own. */
  readonly table: boolean;
}

/** What one row of a table holds, as the reader reads it. */
interface CellSummary {
  number: string | null;
  readable: boolean;
  conflict: string | null;
  title: string;
  date: ClauseDate | null;
  unclear: boolean;
}

/** What one cell of a table holds, as the reader reads it. */
interface CellRead {
  readonly kind: 'number' | 'date' | 'title' | 'empty' | 'unknown';
  readonly text: string;
  readonly number: FoundNumber | null;
  readonly date: ClauseDate | null;
  /** The text of the cell that the number, the title and the date do not hold. */
  readonly leftover: string;
}

const PAGE_RE = /^[\s-]*(?:pages?[\s:]*\d{1,4}|pages?[\s:]*\d{1,4} *(?:of|\/) *\d{1,4})[\s-]*$/i;
const BARE_PAGE_RE = /^[\s-]*(?:\d{1,3}|\d{1,3} *of *\d{1,3})[\s-]*$/i;
const RULE_RE = /^(?:[\s=_+|:.>#\u2014-]+|[\s*]{2,})$/;
const END_RE = /^[\s()[\].*_-]*end of (?:clause|provision)s?[\s()[\].*_-]*$/i;

/** A title starts with a capital and has letters in it; a sentence does not. */
const TITLE_RE = /^\P{Ll}.*\p{L}{3}/u;

/** A title of one word is a version, not the name of a clause. */
const BASIC_RE = /^basic$/i;

/**
 * True when the reader cannot account for the line: something on it is not a
 * title, a date or a number, and only a person can say what it means.
 */
function unsureClause(
  details: ListedDetails,
  lead: string,
  mark: string | null,
  before: readonly string[],
  after: readonly string[],
  title: string,
  whole: string,
): boolean {
  if (mark !== null || lead !== '') return true;
  if (hasLeftover(details.leftover, whole)) return true;
  if (before.length > 0 && after.length > 0) return true;
  if (details.alternates.length > 0 || details.statute || details.deviation) return true;
  if (details.unread.length > 0) return true;
  return title !== '' && !TITLE_RE.test(title);
}

/** The words of a cell: the title of the clause, its date, or nothing readable. */
function readWords(text: string): CellRead {
  const details = readDetails(text);
  const words = details.words.slice(0, details.titleRuns);
  const rest = details.words.slice(details.titleRuns);
  const unknown: CellRead = { kind: 'unknown', text, number: null, date: null, leftover: text };
  if (details.alternates.length > 0) return unknown;
  if (details.statute) return unknown;
  if (details.deviation) return unknown;
  if (details.unread.length > 0) return unknown;
  if (rest.length > 0) return unknown;
  if (words.length === 0) {
    return details.date === null
      ? unknown
      : { kind: 'date', text, number: null, date: details.date, leftover: details.leftover };
  }
  const name = words.join(' ');
  if (BASIC_RE.test(name)) return unknown;
  if (!TITLE_RE.test(name)) return unknown;
  return {
    kind: 'title',
    text: name,
    number: null,
    date: details.date,
    leftover: details.leftover,
  };
}

/**
 * Read one cell of a table: the number of the clause, its title, its date,
 * nothing at all, or something the reader cannot read.
 */
function readCell(cell: string, role: HeaderRole | null, headed: boolean): CellRead {
  const text = cell.trim();
  const unknown: CellRead = { kind: 'unknown', text, number: null, date: null, leftover: text };
  // A column the reader does not know: nothing in it can be read.
  if (headed && role === null) return unknown;
  if (text === '') {
    return headed ? { kind: 'empty', text, number: null, date: null, leftover: '' } : unknown;
  }
  const found = findNumbers(text);
  if (found.length === 1) {
    const number = found[0] ?? null;
    // The cell holds a number: what stands around it is left over.
    const lead = readLead(text.slice(0, number?.start ?? 0));
    const rest = text.slice(number?.end ?? 0);
    const leftover = [lead.words, lead.mark, rest].filter((part) => part !== '').join(' ');
    return { kind: 'number', text, number, date: null, leftover };
  }
  if (found.length > 1) return unknown;
  return readWords(text);
}

/** The columns of a table, when its first row names them all. */
function readHeaderRoles(cells: readonly string[]): readonly HeaderRole[] | null {
  if (cells.length < 2) return null;
  const roles = cells.map((cell) => headerRole(cell));
  if (roles.some((role) => role === null)) return null;
  return roles as readonly HeaderRole[];
}

/** A row of dashes and colons that separates a table from the text. */
function isRuleRow(cells: readonly string[]): boolean {
  return cells.every((cell) => /^[\s:|-]*$/.test(cell));
}

/**
 * A line the reader understands without reading a clause from it: a rule, a
 * page number, the end of a clause, or the header row of a plain-text table.
 */
function isNeutralShape(text: string): boolean {
  if (RULE_RE.test(text) || END_RE.test(text) || PAGE_RE.test(text)) return true;
  if (BARE_PAGE_RE.test(text)) return true;
  return readHeaderRoles(text.split(/ {2,}/)) !== null;
}

/**
 * Give every row its place, one after the other.
 */
class ListReader {
  private readonly blocks: Block[] = [];
  private readonly notRead: UnreadLine[] = [];
  /** The blocks of the section being read. */
  private section: Block[] = [];
  /** The lines of this section that were not read. */
  private sectionUnclear: UnreadLine[] = [];
  private current: Block = { entries: [], unclear: [], table: false };
  /** True while the reader is in a table. */
  private inTable = false;
  /** True for the first row of a table, which may be its header. */
  private firstRow = false;
  /** The columns of the table being read, when it has a header row. */
  private header: readonly (HeaderRole | null)[] | null = null;
  /** The header row as it was written. */
  private headerText: string | null = null;

  read(row: Row): void {
    if (row.table) {
      this.readTable(row);
      return;
    }
    if (this.inTable) {
      this.inTable = false;
      this.closeBlock();
    }
    const text = (row.cells[0] ?? '').trim();
    if (text === '') return;
    // A neutral heading ends the block: what stood under the last one does
    // not stand under this one.
    if (neutralHeading(text)) {
      this.closeSection();
      return;
    }
    if (isNeutralShape(text)) return;
    const found = findNumbers(text);
    if (found.length === 0) {
      this.unread(row.line, text);
      return;
    }
    this.readClause(row, text, found);
  }

  finish(): ClauseList {
    this.closeSection();
    const clauses: ListedClause[] = [];
    for (const block of this.blocks) {
      for (const entry of block.entries) {
        clauses.push({
          number: entry.number,
          readable: entry.readable,
          line: entry.line,
          conflict: entry.conflict,
          title: entry.title,
          date: entry.date,
          header: entry.header,
          unclear: block.unclear,
        });
      }
    }
    return { clauses, notRead: this.notRead };
  }

  /** A line with one clause number in it. */
  private readClause(row: Row, text: string, found: readonly FoundNumber[]): void {
    const distinct = new Map<string, FoundNumber>();
    for (const item of found) if (!distinct.has(item.number)) distinct.set(item.number, item);
    const numbers = [...distinct.values()];
    if (numbers.length > 1) {
      this.listNumbers(row, text, numbers);
      return;
    }
    const first = found[0];
    const lead = readLead(text.slice(0, first?.start ?? 0));
    const details = readDetails(text.slice(first?.end ?? 0));
    // The title is the words before the date, or the words after it when the
    // date comes first.
    const before = details.words.slice(0, details.titleRuns);
    const after = details.words.slice(details.titleRuns);
    const title = (before.length > 0 ? before : after).join(' ');
    if (unsureClause(details, lead.words, lead.mark, before, after, title, text)) {
      this.unread(row.line, text);
    }
    this.current.entries.push(this.clauseEntry(row, text, first, details, title));
  }

  /** Two clause numbers on one line: the words cannot be told apart. */
  private listNumbers(row: Row, text: string, numbers: readonly FoundNumber[]): void {
    this.unread(row.line, text);
    for (const { number, readable, conflict } of numbers) {
      this.current.entries.push({
        number,
        readable,
        line: row.line,
        conflict,
        title: '',
        date: null,
        header: this.headerText,
      });
    }
  }

  /** The clause as the reader read it. */
  private clauseEntry(
    row: Row,
    text: string,
    first: FoundNumber | undefined,
    details: ListedDetails,
    title: string,
  ): Entry {
    return {
      number: first?.number ?? text,
      readable: first?.readable ?? false,
      line: row.line,
      conflict: first?.conflict ?? null,
      title,
      date: details.date,
      header: this.headerText,
    };
  }

  /** A row of a table. A table is a block of its own. */
  private readTable(row: Row): void {
    if (!this.inTable) {
      this.closeBlock();
      this.current = { entries: [], unclear: [], table: true };
      this.inTable = true;
      this.firstRow = true;
      this.header = null;
      this.headerText = null;
    }
    if (this.firstRow) {
      this.firstRow = false;
      const roles = readHeaderRoles(row.cells);
      if (roles !== null) {
        this.header = roles;
        this.headerText = row.text;
        return;
      }
    }
    if (isRuleRow(row.cells)) return;
    const read = this.readCells(row.cells);
    // A row of a table holds a clause number, or the reader does not know what
    // the row is.
    if (read.unclear || read.number === null) this.unread(row.line, row.text);
    if (read.number === null) return;
    this.current.entries.push({
      number: read.number,
      readable: read.readable,
      line: row.line,
      conflict: read.conflict,
      title: read.title,
      date: read.date,
      header: this.headerText,
    });
  }

  /**
   * The cells of a row of a table. Every cell must hold the number of the
   * clause, its title, its date, or nothing at all; a column may be empty
   * only when its header is one the reader knows.
   */
  private readCells(cells: readonly string[]): CellSummary {
    const summary: CellSummary = {
      number: null,
      readable: true,
      conflict: null,
      title: '',
      date: null,
      unclear: false,
    };
    const headed = this.header !== null;
    for (const [at, cell] of cells.entries()) {
      const role = headed ? (this.header?.[at] ?? null) : null;
      const read = readCell(cell, role, headed);
      if (read.kind === 'unknown') {
        summary.unclear = true;
        continue;
      }
      if (read.kind === 'empty') continue;
      // What the number, the title and the date do not hold is left over, and
      // a person has to look at it.
      if (hasLeftover(read.leftover, cell)) summary.unclear = true;
      // A cell that does not hold what its column says is not read.
      if (role !== null && role !== read.kind) summary.unclear = true;
      if (read.kind === 'number') {
        this.readNumber(summary, read, cells, at);
        continue;
      }
      if (read.kind === 'date') {
        this.readDate(summary, read);
        continue;
      }
      this.readTitle(summary, read);
    }
    return summary;
  }

  /** The number of the clause, from the cell that holds it. */
  private readNumber(
    summary: CellSummary,
    read: CellRead,
    cells: readonly string[],
    at: number,
  ): void {
    if (summary.number !== null) {
      summary.unclear = true;
      return;
    }
    const number = read.number?.number ?? null;
    if (number === null) {
      summary.unclear = true;
      return;
    }
    summary.number = number;
    summary.readable = read.number?.readable ?? false;
    // A name of the regulation may stand in an earlier cell of the row.
    summary.conflict = clauseConflict(number, cells.slice(0, at).join(' '));
  }

  /** The date of the clause, from the cell that holds it. */
  private readDate(summary: CellSummary, read: CellRead): void {
    if (summary.date !== null) {
      summary.unclear = true;
      return;
    }
    summary.date = read.date;
  }

  /** The title of the clause, from the cell that holds it. */
  private readTitle(summary: CellSummary, read: CellRead): void {
    if (summary.title !== '') {
      summary.unclear = true;
      return;
    }
    summary.title = read.text;
    if (read.date === null) return;
    if (summary.date !== null) {
      summary.unclear = true;
      return;
    }
    summary.date = read.date;
  }

  /** A line, or a few words, the reader did not fully understand. */
  private unread(line: number, text: string): void {
    const item: UnreadLine = { line, text };
    this.current.unclear.push(item);
    this.sectionUnclear.push(item);
    this.notRead.push(item);
  }

  /** End the block being read. */
  private closeBlock(): void {
    if (this.current.entries.length > 0 || this.current.unclear.length > 0) {
      this.blocks.push(this.current);
      this.section.push(this.current);
    }
    this.current = { entries: [], unclear: [], table: false };
  }

  /** End the section being read: a neutral heading, or the end of the file. */
  private closeSection(): void {
    this.closeBlock();
    // The text that was not read around a table counts for the table as well,
    // as far as the next neutral heading.
    for (const block of this.section) {
      if (!block.table) continue;
      for (const item of this.sectionUnclear) {
        if (!block.unclear.includes(item)) block.unclear.push(item);
      }
    }
    this.section = [];
    this.sectionUnclear = [];
  }
}

/** Read rows in order. */
export function readRows(rows: Iterable<Row>): ClauseList {
  const reader = new ListReader();
  for (const row of rows) reader.read(row);
  return reader.finish();
}

/** An HTML tag, the address of a Markdown link, or an address by itself. */
const LINK_RE =
  /<\/?(?:a|b|br|em|i|p|strong|table|td|th|tr|u)\b[^<>]{0,300}>|\]\([^()\s]*\)|(?<![^\s(<])https?:[^\s|)\]>"',;]+/gi;

/** What a link leaves behind: the clause number in its address, or that it leads to a deviation. */
function readLink(link: string): string {
  const numbers = findNumbers(link).map(({ number }) => number);
  return ` ${[...numbers, /deviat/i.test(link) ? 'deviation' : ''].join(' ')} `;
}

/** Take the Markdown marks off a line, and keep what they say. */
function plainLine(line: string): string {
  const text = cleanLine(line);
  const read = text
    .replace(/^[\s>]+/, '')
    .replace(/\\(?=[-.*_[\]()|])/g, '')
    .replace(/~~/g, ' struck out ')
    .replace(LINK_RE, readLink)
    .replace(/(?<!\w)(\*{1,3}|_{1,3}|`{1,3})(?=\S)([^*`]+)\1(?!\w)/g, '$2')
    .trim();
  // A line that is only an address is still a line.
  return read === '' ? text.trim() : read;
}

/** Read plain text or Markdown: one entry a line, or one a table row. */
export function parseClauseText(text: string): ClauseList {
  const lines = joinSplitNumbers(text.split(/\r\n|\r|\n/).map(plainLine));
  return readRows(
    lines.map((line, index): Row => {
      const table = line.indexOf('|') !== line.lastIndexOf('|');
      const cells = table ? line.split('|').map((cell) => cell.trim()) : [line.trim()];
      // A Markdown table row keeps an empty cell at each end; they are not cells.
      const kept =
        table && cells[0] === '' && cells.length > 1
          ? cells.slice(1, cells[cells.length - 1] === '' ? -1 : undefined)
          : cells;
      return { line: index + 1, cells: kept, table, text: line.trim() };
    }),
  );
}

/** Read CSV, with or without a header row. `line` is the row number, the header included. */
export function parseClauseCsv(text: string): ClauseList {
  return readRows(
    splitCsv(text).map((row, index): Row => {
      const cells = row.map((cell) => joinSplitNumbers(cell.split(/\r\n|\r|\n/).map(cleanLine)));
      const trimmed = cells.map((lines) => lines.map((line) => line.trim()).join('\n'));
      const kept = trimmed.map((cell) => cell.trim());
      return {
        line: index + 1,
        cells: kept,
        table: true,
        text: kept.filter((cell) => cell !== '').join(' | '),
      };
    }),
  );
}
