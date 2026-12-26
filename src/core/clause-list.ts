import { listClauses, readNumberLine, type ListedClause, type NumberLine } from './clause-entry.js';
import { cleanLine, findNumbers, joinSplitNumbers, type FoundNumber } from './clause-number.js';
import { readCells, readHeader, type Columns } from './clause-table.js';
import { hasWords, readDetails } from './clause-words.js';
import { splitCsv } from './csv.js';

/**
 * Read the clause list out of a solicitation: plain text, Markdown or CSV.
 *
 * Every line that is not blank ends in one of three places: with a clause, in
 * the short list of neutral shapes below, or in `notRead`. Nothing is dropped
 * because it looked unimportant. Each step walks its input once, so a hostile
 * file costs time in proportion to its size, and a list comes back whole.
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
/** Every word a neutral heading may have. With any other word, a line is not one. */
const HEADING_WORDS_RE =
  /\b(?:section [a-m]|part (?:[ivx]+|\d{1,2})|table|list|of|contents|the|following|are|and|in|to|by|reference|full|text|contract|solicitation|incorporated|hereby|herein|clauses|provisions|far|dfars|federal|acquisition|regulations?|regulation supplement|defense|agency|continued|cont|conditions|notices|offerors|respondents|quoters|instructions|special|requirements|representations|certifications|statements|other|attachments|schedule|[a-m]|[ivx]{1,4}|\d{1,2})\b/gi;
const HEADING_START_RE =
  /^\W*(?:section [a-m] *(?:[-:.\u2014]|$)|(?:d?fars? |)part (?:[ivx]+|\d{1,2})\b|d?fars?\W*$)/i;

function isNeutralHeading(text: string): boolean {
  if (!HEADING_START_RE.test(text) && !/\b(?:clauses|provisions)\b/i.test(text)) return false;
  return !/[^\s\w\p{P}#]/u.test(text) && !hasWords(text.replace(HEADING_WORDS_RE, ''));
}

/** A heading, or the introduction of a list: it is about what stands under it. */
const HEADS_RE =
  /^\s*#|^\W*(?:section|part)\b|:\W*$|\b(?:clauses|provisions|deviations|alternates)\W*$/i;
/** A heading that names a section: it ends what stands over the clauses. */
const SECTION_RE = /^\W*section [a-m](?![a-z])/i;
/** Words that say a clause is not used as it stands. */
const CHANGES_RE =
  /deviat|\b20\d\d-o\d{4}|\bdev\b|alternate|tailor|waive|delet|modified|amended|changed|remov|replac|revised|supersed|except|exempt|cancel|\bvoid|omit|in lieu|reserved|\bn[o']t (?:be )?(?:appl|us|incl|incorp)/i;

export function saysChanged(text: string): boolean {
  return CHANGES_RE.test(text);
}

/** The last line with a number, and the lines that belong to it so far. */
interface OpenEntry {
  readonly head: NumberLine;
  readonly tail: string[];
  /** The line right above it, and what it certainly stands under. */
  readonly above: string;
  readonly over: readonly string[];
  /** The header of the table the row came from, when there was one. */
  readonly header: string | null;
  /** True when the reader had to guess what a column holds to read the row. */
  readonly guessed: boolean;
  /** What was read since the last empty line. */
  paragraph: string[];
  /** True once an earlier paragraph gave it words. */
  worded: boolean;
  /** True while the next line may still be about it. */
  open: boolean;
}

/** Give every row its place, one after the other. */
class ListReader {
  private readonly clauses: ListedClause[] = [];
  private readonly notRead: UnreadLine[] = [];
  private readonly headings = new Set<string>();
  private entry: OpenEntry | null = null;
  private columns: Columns | null = null;
  private inTable = false;
  /** The header row of the table being read, when the columns were read by guesswork. */
  private header = '';
  /** The line right above, whether it is no other clause's, and the last heading of a change. */
  private above = '';
  private loose = false;
  private heading = '';

  read(row: Row): void {
    if (!row.table) {
      this.inTable = false;
      this.header = '';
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
    this.entry = {
      ...{ head, tail: [], above: this.above },
      over: [...(this.loose ? [this.above] : []), this.heading],
      header: this.header === '' ? null : this.header,
      guessed,
      ...{ paragraph: [head.words], worded: head.numbers.length > 1, open: true },
    };
    this.inTable = row.table;
    this.above = '';
    this.loose = false;
    // `The clauses of 52.212-5 below are deleted:`
    if (text.endsWith(':') && saysChanged(text)) this.heading = text;
  }

  /** True for a header row. The first row of a table may name a column that is not known. */
  private readColumns(row: Row, text: string): boolean {
    const header = row.table ? readHeader(row.cells) : null;
    if (header === null || (this.inTable && !header.whole)) return false;
    this.columns = header.columns;
    this.inTable = true;
    // The header names the columns: it is never swallowed, and the rows under
    // it carry it, so that the guess the reader made is always visible.
    this.header = text;
    if (!header.whole) this.place(row, text);
    return true;
  }

  private isNeutral({ table }: Row, whole: string): boolean {
    if (RULE_RE.test(whole) || END_RE.test(whole) || PAGE_RE.test(whole)) return true;
    // A bare number in a table may be an alternate.
    if (!table && (BARE_PAGE_RE.test(whole) || readHeader(whole.split(/ {2,}/))?.whole))
      return true;
    if (!isNeutralHeading(whole)) return false;
    // The heading of the page, printed again, does not end the heading above.
    // A subheading does not end it either; only a new section does.
    if (!this.headings.has(whole) && !/\bcont/i.test(whole)) {
      if (!saysChanged(this.heading) || SECTION_RE.test(whole)) this.heading = '';
    }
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

  /** Remember words that say something about the clauses under them. */
  private readHeading(text: string): void {
    // An ordinary sentence above a list holds until the next paragraph.
    if (this.above === '' && !HEADS_RE.test(this.heading)) this.heading = '';
    const ours = this.entry?.open !== true;
    if ((ours || HEADS_RE.test(text)) && saysChanged(text)) {
      // A heading that says the clauses are changed is not lost to a later
      // heading; a new section ends it.
      if (this.heading === '' || !saysChanged(this.heading) || SECTION_RE.test(text)) {
        this.heading = text;
      }
    }
    this.above = text;
    // The introduction of a list is about no single clause.
    this.loose = ours && !text.endsWith(':');
  }

  /** An empty line ends an entry once a paragraph came that is not its first words or its date. */
  private endParagraph(): void {
    this.above = '';
    this.loose = false;
    const { entry } = this;
    if (entry === null || entry.paragraph.length === 0) return;
    const worded = readDetails(entry.paragraph.join('\n')).words.length > 0;
    if (entry.worded && worded) entry.open = false;
    entry.worded ||= worded;
    entry.paragraph = [];
  }

  private closeEntry(): void {
    if (this.entry === null) return;
    const { head, tail, above, over, header, guessed } = this.entry;
    for (const clause of listClauses(head, tail.join('\n'), { above, over, header, guessed })) {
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
      return { line: index + 1, cells, table };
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
