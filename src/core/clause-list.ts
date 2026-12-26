import { listClauses, readNumberLine, type ListedClause, type NumberLine } from './clause-entry.js';
import { neutralHeading } from './clause-layout.js';
import { cleanLine, findNumbers, joinSplitNumbers, type FoundNumber } from './clause-number.js';
import { readCells, readHeader, rowCellsUnderstood, type Columns } from './clause-table.js';
import { readDetails } from './clause-words.js';
import { splitCsv } from './csv.js';

/**
 * Read the clause list out of a solicitation: plain text, Markdown or CSV.
 *
 * Every line that is not blank ends in one of three places: with a clause, in
 * the short list of neutral shapes below, or in `notRead`. Nothing is dropped
 * because it looked unimportant. Each step walks its input once, so a hostile
 * file costs time in proportion to its size, and a list comes back whole.
 *
 * The reader does not look for words that signal trouble. It reads a clause
 * only when everything that can qualify it is understood: the line above it, the
 * columns of its table, and its own words. What is not understood goes to a
 * person.
 */

/** A line that belongs to no clause and is no neutral shape. */
export interface UnreadLine {
  /** 1-based line (in CSV, the row). */
  readonly line: number;
  readonly text: string;
}

export interface ClauseList {
  readonly clauses: readonly ListedClause[];
  readonly notRead: readonly UnreadLine[];
}

/** A line of text is a row with one cell. */
interface Row {
  readonly line: number;
  readonly cells: readonly string[];
  readonly table: boolean;
}

const PAGE_RE = /^[\s-]*(?:pages?[\s:]*\d{1,4}|pages?[\s:]*\d{1,4} *(?:of|\/) *\d{1,4})[\s-]*$/i;
const BARE_PAGE_RE = /^[\s-]*(?:\d{1,3}|\d{1,3} *of *\d{1,3})[\s-]*$/i;
const RULE_RE = /^(?:[\s=_+|:.>#\u2014-]+|[\s*]{2,})$/;
const END_RE = /^[\s()[\].*_-]*end of (?:clause|provision)s?[\s()[\].*_-]*$/i;
/**
 * The shape of a heading: Markdown marks in front, a section or part label, or
 * a colon at the end. The words of such a line are not read as the words of a
 * clause: they say something about the clauses that follow.
 */
const HEADING_SHAPE_RE = /^\s*#|^\W*(?:section|part)\b|:\s*$/i;

/** The last line with a number, and the lines that belong to it so far. */
interface OpenEntry {
  readonly head: NumberLine;
  readonly tail: string[];
  /** The lines that stand over it and were not understood. */
  readonly over: readonly string[];
  /** The header of the table the row came from, when there was one. */
  readonly header: string | null;
  /** True when the reader had to guess what a column holds to read the row. */
  readonly guessed: boolean;
  /** What keeps the clause from being called a match, in the reader's words. */
  readonly unclear: readonly string[];
  /** What was read since the last empty line. */
  paragraph: string[];
  /** True once an earlier paragraph gave it words. */
  worded: boolean;
  /** True while the next line may still be about it. */
  open: boolean;
}

/**
 * How many of the lines that stand over a clause are quoted with it. The lines
 * are kept for the report, but a clause quotes only the last few of them, so
 * that a long file costs time in proportion to its size.
 */
const MAX_OVER_LINES = 20;

/** Give every row its place, one after the other. */
class ListReader {
  private readonly clauses: ListedClause[] = [];
  private readonly notRead: UnreadLine[] = [];
  private readonly headings = new Set<string>();
  private entry: OpenEntry | null = null;
  private columns: Columns | null = null;
  private inTable = false;
  /** The header row of the table being read. */
  private header = '';
  /** True when every column of the table is one the reader can read. */
  private harmless = false;
  /** The lines that were not understood since the last neutral heading. */
  private unclear: string[] = [];

  read(row: Row): void {
    if (!row.table) {
      this.inTable = false;
      this.header = '';
      this.harmless = false;
    }
    if (!this.inTable) this.columns = null;
    const whole = row.cells.filter((cell) => cell !== '').join(' | ');
    if (whole === '') return this.endParagraph();
    const read =
      this.columns === null ? { text: whole, guessed: false } : readCells(row.cells, this.columns);
    const text = read.text === '' ? whole : read.text;
    const found = findNumbers(text);
    if (found.length > 0) return this.readNumbers(row, text, found, read.guessed);
    if (this.readColumns(row, text) || this.isNeutral(row, whole)) return;
    this.place(row, text);
    this.readHeading(text);
  }

  finish(): ClauseList {
    this.closeEntry();
    return { clauses: this.clauses, notRead: this.notRead };
  }

  private readNumbers(
    row: Row,
    text: string,
    found: readonly FoundNumber[],
    guessed: boolean,
  ): void {
    this.closeEntry();
    const head = readNumberLine(row.line, text, found);
    // A table with a column the reader does not know, a row of a table
    // without a header whose cell is not the number, the title or the date, and
    // a line with two clause numbers: none of these is understood.
    const headerless = row.table && this.columns === null;
    const headed = row.table && this.columns !== null;
    const unclear = [
      ...(headed && !this.harmless
        ? [`the table has a column the reader does not know: ${this.header}`]
        : []),
      ...(headerless && !rowCellsUnderstood(row.cells)
        ? ['a cell of the row holds neither the number of the clause, nor its title, nor its date']
        : []),
      ...(found.length > 1 ? ['two clause numbers stand on one line'] : []),
    ];
    this.entry = {
      ...{ head, tail: [] },
      over: this.unclear.slice(-MAX_OVER_LINES),
      header: this.header === '' ? null : this.header,
      guessed,
      unclear,
      ...{ paragraph: [head.words], worded: head.numbers.length > 1, open: true },
    };
    this.inTable = row.table;
  }

  /** True for a header row. The first row of a table may name a column that is not known. */
  private readColumns(row: Row, text: string): boolean {
    const header = row.table ? readHeader(row.cells) : null;
    if (header === null || (this.inTable && !header.whole)) return false;
    this.columns = header.columns;
    this.harmless = header.harmless;
    this.inTable = true;
    // The header names the columns: it is never swallowed, and the rows under
    // it carry it, so that the way the columns were understood is always shown.
    this.header = text;
    if (!header.whole) this.place(row, text);
    return true;
  }

  private isNeutral({ table }: Row, whole: string): boolean {
    if (RULE_RE.test(whole) || END_RE.test(whole) || PAGE_RE.test(whole)) return true;
    // A bare number in a table may be an alternate.
    if (!table && (BARE_PAGE_RE.test(whole) || readHeader(whole.split(/ {2,}/))?.whole))
      return true;
    if (!neutralHeading(whole)) return false;
    // A neutral heading says nothing about the clauses under it: what stood
    // over them until now is no longer over them. A heading that is printed
    // again, as the head of a page, says nothing new either.
    if (!this.headings.has(whole)) this.unclear = [];
    this.headings.add(whole);
    return true;
  }

  /** Words belong to the clause above them, or else they are reported. */
  private place({ line }: Row, text: string): void {
    if (this.entry?.open === true) {
      this.entry.tail.push(text);
      this.entry.paragraph.push(text);
    } else {
      this.notRead.push({ line, text });
    }
  }

  /** A line the reader did not understand stands over the clauses below it. */
  private readHeading(text: string): void {
    // A line that belongs to a clause is its words, not a word over it. A
    // heading says what the clauses under it are, whether it belongs to the
    // clause above it or not.
    if (this.entry?.open !== true || HEADING_SHAPE_RE.test(text)) this.unclear.push(text);
  }

  /** An empty line ends an entry once a paragraph came that is not its first words or its date. */
  private endParagraph(): void {
    const { entry } = this;
    if (entry === null || entry.paragraph.length === 0) return;
    const worded = readDetails(entry.paragraph.join('\n')).words.length > 0;
    if (entry.worded && worded) entry.open = false;
    entry.worded ||= worded;
    entry.paragraph = [];
  }

  private closeEntry(): void {
    if (this.entry === null) return;
    const { head, tail, over, header, guessed, unclear } = this.entry;
    for (const clause of listClauses(head, tail.join('\n'), { over, header, guessed, unclear })) {
      this.clauses.push(clause);
    }
    this.entry = null;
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
    .replace(/(?<!\w)(\*{1,3}|_{1,3}|`{1,3})(?=\S)([^*_`]+)\1(?!\w)/g, '$2')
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
      return { line: index + 1, cells: kept, table };
    }),
  );
}

/** Read CSV, with or without a header row. `line` is the row number, the header included. */
export function parseClauseCsv(text: string): ClauseList {
  return readRows(
    splitCsv(text).map((row, index): Row => {
      const cells = row.map((cell) => joinSplitNumbers(cell.split(/\r\n|\r|\n/).map(cleanLine)));
      const trimmed = cells.map((lines) => lines.map((line) => line.trim()).join('\n'));
      return { line: index + 1, cells: trimmed.map((cell) => cell.trim()), table: true };
    }),
  );
}
