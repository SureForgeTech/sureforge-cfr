import { normalizeTitledCitation, parseAgencyCitation } from './citations.js';
import { splitCsv } from './csv.js';

/**
 * Read the clause list out of a solicitation: plain text, Markdown or CSV.
 *
 * Every step walks its input once, and the patterns that look at free text
 * only ever see a slice of {@link MAX_ENTRY_CHARS}, so a hostile file costs
 * time in proportion to its size. Nothing here is capped in COUNT: a list
 * comes back whole.
 */

/** A month and a year, the only date a clause carries. */
export interface ClauseDate {
  readonly month: number;
  readonly year: number;
}

/** What the words after a clause number say. Empty `title` means none was listed. */
export interface ListedDetails {
  readonly title: string;
  readonly date: ClauseDate | null;
  /** `I`, `II`, … when the entry names an alternate. */
  readonly alternate: string | null;
  readonly alternateDate: ClauseDate | null;
  /** True when the entry says it is a deviation. */
  readonly deviation: boolean;
}

/** One listed clause. */
export interface ListedClause {
  /** The clause number as Title 48 spells it, for example `52.204-21`. */
  readonly number: string;
  /** 1-based line (in CSV, the row) the number stands on. */
  readonly line: number;
  /** Set when the entry says FAR or DFARS and the number belongs to the other. */
  readonly conflict: string | null;
  /**
   * The ways to read the entry, shortest first: its own line, then that line
   * joined with the few after it. A title may wrap, and only the
   * indexed heading can say whether it did.
   */
  readonly readings: readonly ListedDetails[];
  /** False for a number met in running text: the words after it may be prose. */
  readonly entry: boolean;
}

/** How much of an entry is read for its title, dates and alternate. */
const MAX_ENTRY_CHARS = 600;
/** How much text before a number may still be a bullet, an enumerator or a name. */
const MAX_LEAD_CHARS = 40;
/** How many wrapped lines may belong to one entry. */
const MAX_WRAPPED_LINES = 3;

/** Solicitation provisions and clauses live in part 52 of the FAR and of every supplement. */
const CLAUSE_NUMBER_RE = /(?<!\d|\d[.-])\d{0,2}52\.2\d\d-\d{1,4}(?!\d|-\d)/g;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_NAME =
  '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
/** `NOV 2021`, `Nov. 8, 2021`, `NOV/2021`, Excel's `Nov-21`, `11/2021`, `11/8/2021`, `2021-11-08`. */
const DATE_RE = new RegExp(
  String.raw`\(?\b(?:${MONTH_NAME}(?:\.?[ /-]?(?: ?\d{1,2}, ?)?((?:19|20)\d\d)|-(\d\d))|(\d{1,2})/(?:\d{1,2}/)?((?:19|20)\d\d)|((?:19|20)\d\d)-(\d\d)(?:-\d\d)?)\b\)?`,
  'i',
);
const ALTERNATE_RE = /\balt(?:ernate|\.)? ?([ivx]{1,5})\b/i;
const DEVIATION_RE = /\(?\bdeviation\b[^()]{0,60}\)?/i;

/** The month and year in a DATE_RE match, or null for a month that does not exist. */
function dateFrom(match: RegExpExecArray): ClauseDate | null {
  const [, name, longYear, shortYear, slashMonth, slashYear, isoYear, isoMonth] = match;
  const month =
    name === undefined
      ? Number(slashMonth ?? isoMonth)
      : MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
  // Excel rewrites `NOV 2021` as `Nov-21`. The FAR began in 1984.
  const short = Number(shortYear);
  const year = Number(longYear ?? slashYear ?? isoYear ?? short + (short >= 84 ? 1900 : 2000));
  return month >= 1 && month <= 12 ? { month, year } : null;
}

/** The first month-and-year in `text` and where it stands. */
export function findClauseDate(
  text: string,
): { readonly date: ClauseDate; readonly start: number; readonly end: number } | null {
  const match = DATE_RE.exec(text);
  const date = match === null ? null : dateFrom(match);
  if (match === null || date === null) return null;
  return { date, start: match.index, end: match.index + match[0].length };
}

/** `NOV 2021`: the form the FAR prints. */
export function formatClauseDate(date: ClauseDate): string {
  return `${(MONTHS[date.month - 1] ?? '').toUpperCase()} ${date.year}`;
}

/** Drop the punctuation that separates a title from its number and date. */
function trimTitle(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && ' ,;:.|)[]-–—"'.includes(text.charAt(start))) start += 1;
  while (end > start && ' ,;:.|([]-–—"'.includes(text.charAt(end - 1))) end -= 1;
  return text.slice(start, end).replace(/,? with$/i, '');
}

/** Split an entry at the alternate it names, if any. */
function splitAlternate(text: string): { before: string; name: string | null; after: string } {
  const match = ALTERNATE_RE.exec(text);
  if (match === null) return { before: text, name: null, after: '' };
  return {
    before: text.slice(0, match.index),
    name: (match[1] ?? '').toUpperCase(),
    after: text.slice(match.index + match[0].length),
  };
}

/** Read the title, dates and alternate out of the words that follow a number. */
function readDetails(raw: string): ListedDetails {
  const text = raw.slice(0, MAX_ENTRY_CHARS).replace(/\s+/g, ' ').trim();
  // A date before the alternate is the clause's own; one after it is the alternate's.
  const { before, name, after } = splitAlternate(text);
  const own = findClauseDate(before);
  // A layout may put the date first: then the title is what follows it.
  const title =
    own === null
      ? readTitle(before)
      : readTitle(before.slice(0, own.start)) || readTitle(before.slice(own.end));
  return {
    title,
    date: own?.date ?? null,
    alternate: name,
    alternateDate: findClauseDate(after)?.date ?? null,
    deviation: DEVIATION_RE.test(text),
  };
}

/** The words before a deviation's marker, without the punctuation around them. */
function readTitle(text: string): string {
  return trimTitle(text.slice(0, DEVIATION_RE.exec(text)?.index));
}

/** One spelling for spaces and dashes; no control character survives into a report. */
function cleanLine(line: string): string {
  return line.replace(/[\p{Cc}\u00a0]/gu, ' ').replace(/[\u2010-\u2013\u2212]/g, '-');
}

/** True when only a bullet, a check box, an enumerator or a regulation's name stands before. */
function startsEntry(lead: string): boolean {
  if (lead.length > MAX_LEAD_CHARS) return false;
  return !/[a-z]{3}/i.test(
    lead.replace(/\b(?:[ivx]+|[A-Z]{1,6}ARS?|CFR|clause|provision)\b/gi, ''),
  );
}

interface FoundNumber {
  readonly number: string;
  readonly conflict: string | null;
  readonly start: number;
  readonly end: number;
}

/** Every clause number in a line, with the disagreement a FAR or DFARS name before it causes. */
function findNumbers(line: string): FoundNumber[] {
  const found: FoundNumber[] = [];
  for (const match of line.matchAll(CLAUSE_NUMBER_RE)) {
    const start = match.index;
    const lead = line.slice(Math.max(0, start - 20), start);
    const name = /\b(FAR|DFARS) (?:(?:clause|provision) )?$/i.exec(lead)?.[1];
    const named = name === undefined ? null : parseAgencyCitation(`${name} ${match[0]}`);
    found.push({
      number: normalizeTitledCitation(`48 CFR ${match[0]}`)?.citation ?? match[0],
      conflict: named?.kind === 'mismatch' ? named.message : null,
      start,
      end: start + match[0].length,
    });
  }
  return found;
}

/** Where a table's header says the title, the date and the alternate are; -1 when it does not. */
interface TableColumns {
  readonly title: number;
  readonly date: number;
  readonly alternate: number;
}

const NO_COLUMNS: TableColumns = { title: -1, date: -1, alternate: -1 };

function columnsOf(header: readonly string[]): TableColumns {
  const at = (name: RegExp): number => header.findIndex((cell) => name.test(cell));
  return {
    title: at(/title|name|description|subject/i),
    date: at(/date|effective/i),
    alternate: at(/\balt/i),
  };
}

/** True when a cell holds a date and nothing else. */
function isDateCell(cell: string): boolean {
  const found = findClauseDate(cell);
  return found !== null && found.end - found.start === cell.length;
}

/**
 * Read one table row. The first clause number is the row's entry; any other
 * number in the row is kept as a number met in text, so none is lost.
 */
function readRow(cells: readonly string[], columns: TableColumns, line: number): ListedClause[] {
  const numbers = cells.map(findNumbers);
  const home = numbers.findIndex((found) => found.length > 0);
  const first = numbers[home]?.[0];
  if (first === undefined) return [];
  const rest = (cells[home] ?? '').slice(first.end, numbers[home]?.[1]?.start);
  // With no header to go by, a cell is known by its look.
  const pick = (column: number, looksRight: (cell: string) => boolean): string =>
    column >= 0 && column !== home
      ? (cells[column] ?? '')
      : (cells.find((cell, index) => index !== home && looksRight(cell)) ?? '');
  const title =
    columns.title < 0 && /[a-z]{3}/i.test(rest)
      ? ''
      : pick(columns.title, (cell) => /[a-z]{4}/i.test(cell) && !isDateCell(cell));
  const alternate = pick(columns.alternate, (cell) => /^alt/i.test(cell));
  const entry = [
    rest,
    title === alternate ? '' : title,
    pick(columns.date, isDateCell),
    /^[ivx]+$/i.test(alternate) ? `Alternate ${alternate}` : alternate,
  ].join(' | ');
  const { number, conflict } = first;
  const others = numbers.flat().slice(1);
  return [
    { number, line, conflict, readings: [readDetails(entry)], entry: true },
    ...others.map((item) => numberOnly(item, line)),
  ];
}

function numberOnly({ number, conflict }: FoundNumber, line: number): ListedClause {
  return { number, line, conflict, readings: [readDetails('')], entry: false };
}

/** Read plain text or Markdown: one entry a line, or one a table row. */
export function parseClauseText(text: string): ListedClause[] {
  // Markdown emphasis and link targets are not part of a title.
  const lines = text.split(/\r\n|\r|\n/).map((line) =>
    cleanLine(line)
      .replace(/[*_`]+/g, '')
      .replace(/\]\([^()\s]*\)/g, ' '),
  );
  const numbers = lines.map(findNumbers);
  const clauses: ListedClause[] = [];
  let columns: TableColumns | null = null;
  for (const [index, line] of lines.entries()) {
    const cells = line.split('|').map((cell) => cell.trim());
    if (cells.length > 2) {
      columns ??= (numbers[index]?.length ?? 0) > 0 ? NO_COLUMNS : columnsOf(cells);
      for (const clause of readRow(cells, columns, index + 1)) clauses.push(clause);
    } else {
      columns = null;
      for (const clause of readLine(lines, numbers, index)) clauses.push(clause);
    }
  }
  return clauses;
}

/** Read one line that is not a table row; it may run on to the next lines. */
function readLine(
  lines: readonly string[],
  numbers: readonly (readonly FoundNumber[])[],
  index: number,
): ListedClause[] {
  const line = lines[index] ?? '';
  const found = numbers[index] ?? [];
  return found.map((item, position): ListedClause => {
    const next = found[position + 1];
    let words = line.slice(item.end, next?.start).slice(0, MAX_ENTRY_CHARS);
    const own = readDetails(words);
    const readings = [own];
    for (let extra = 1; next === undefined && extra <= MAX_WRAPPED_LINES; extra += 1) {
      const wrapped = (lines[index + extra] ?? '').slice(0, MAX_ENTRY_CHARS).trim();
      if (wrapped === '' || (numbers[index + extra]?.length ?? 0) > 0) break;
      words = `${words} ${wrapped}`;
      if (/^\W{0,8}(?:with )?alt(?:ernate)?\b/i.test(wrapped)) {
        // `ALTERNATE I (APR 1984)` on its own line belongs to the reading before it.
        readings.splice(-1, 1, readDetails(words));
      } else if (own.date === null) {
        readings.push(readDetails(words));
      } else {
        // In columns, the title wraps under itself while the date stays on the first line.
        const title = trimTitle(`${readings.at(-1)?.title ?? ''} ${wrapped}`);
        readings.push({ ...(readings.at(-1) ?? own), title });
      }
    }
    const entry = position === 0 && startsEntry(line.slice(0, item.start));
    return { number: item.number, line: index + 1, conflict: item.conflict, readings, entry };
  });
}

/** Read CSV, with or without a header row. `line` is the row number, the header included. */
export function parseClauseCsv(text: string): ListedClause[] {
  const rows = splitCsv(text).map((row) => row.map((cell) => cleanLine(cell).trim()));
  const header = rows[0] ?? [];
  const columns = header.some((cell) => findNumbers(cell).length > 0)
    ? NO_COLUMNS
    : columnsOf(header);
  return rows.flatMap((row, index) => readRow(row, columns, index + 1));
}
