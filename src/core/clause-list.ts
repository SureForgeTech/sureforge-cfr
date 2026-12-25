import { listClause, shareWords, trimLead, type ListedClause } from './clause-entry.js';
import { cleanLine, findNumbers, joinSplitNumbers, type FoundNumber } from './clause-number.js';
import { readTable, type TableRow } from './clause-table.js';
import { hasWords, readDetails, saysChanged, startsWithVersion } from './clause-words.js';
import { splitCsv } from './csv.js';

/**
 * Read the clause list out of a solicitation: plain text or Markdown.
 *
 * Every number comes back, and with it every word that may belong to it, so
 * that the comparison can tell "all of this was read" from "something here
 * was not". Each step walks its input once and the words read for one clause
 * are bounded, so a hostile file costs time in proportion to its size.
 * Nothing here is capped in COUNT: a list comes back whole.
 */

/** How many lines after a number may belong to it. */
const MAX_TAIL_LINES = 12;
/** How much of a line is looked at for what its number belongs to. */
const MAX_LINE_CHARS = 600;

/** A page number on a line of its own. */
const PAGE_RE = /^(?:\W*|\W*page\W*)\d{1,3}(?:\W*|\W*of\W*\d{1,3}\W*)$/i;

/** An HTML tag, the address of a Markdown link, or an address by itself. */
const LINK_RE =
  /<\/?(?:a|b|br|code|div|em|font|h\d|i|li|ol|p|small|span|strong|su[bp]|table|tbody|t[dhr]|thead|u|ul)\b[^<>]{0,300}>|\]\([^()\s]*\)|(?<![^\s(<])https?:[^\s|)\]>"',;]+/gi;

/** The lines of a document, and what each is. */
interface Document {
  readonly lines: readonly string[];
  readonly numbers: readonly (readonly FoundNumber[])[];
  /** For each line, the next one with words on it that is not a page number. */
  readonly nextWords: readonly number[];
}

/** Take the Markdown marks off a line, and keep what they say. */
function plainLine(line: string): string {
  if (line === '') return line;
  const text = cleanLine(line).replace(/\\(?=[-.*_[\]()|])/g, '');
  const read = text
    .replace(/~~|<\/?(?:del|s|strike)>/gi, ' (struck out) ')
    .replace(LINK_RE, (link) => (/deviation/i.test(link) ? ' deviation ' : ' '))
    .replace(/(?<!\w)(\*{1,3}|_{1,3}|`{1,3})(?=\S)([^*_`]+)\1(?!\w)/g, '$2');
  if (read === text) return read;
  // A number that stands only in a link's address is still a listed number.
  const shown = new Set(findNumbers(read).map(({ number }) => number));
  const linked = new Set(findNumbers(text).map(({ number }) => number));
  return [read, ...[...linked].filter((number) => !shown.has(number))].join(' ');
}

function readDocument(text: string): Document {
  const lines = joinSplitNumbers(text.split(/\r\n|\r|\n/).map(plainLine)).map((line) =>
    line.trim(),
  );
  const nextWords = Array.from(lines, () => lines.length);
  for (let index = lines.length - 2; index >= 0; index -= 1) {
    const next = lines[index + 1] ?? '';
    const words = hasWords(next) && !PAGE_RE.test(next);
    nextWords[index] = words ? index + 1 : (nextWords[index + 1] ?? lines.length);
  }
  return { lines, nextWords, numbers: lines.map(findNumbers) };
}

function isTableRow(line: string): boolean {
  return line.indexOf('|') !== line.lastIndexOf('|');
}

/** A section heading. */
function isHeading(line: string): boolean {
  return /^(?:\W*(?:section [a-m]\b(?!\()|part [ivx]+\b)|#{1,6} )/i.test(line);
}

/** A line that begins something else: a section heading, or the introduction of a list. */
function isBoundary(line: string): boolean {
  return isHeading(line) || line.endsWith(':');
}

/** True when a line holds no number and is no table row, so its words may be another line's. */
function isLoose(doc: Document, index: number): boolean {
  const line = doc.lines[index] ?? '';
  return line !== '' && (doc.numbers[index]?.length ?? 0) === 0 && !isTableRow(line);
}

/** Where a line stands to the number before it. */
interface TailPlace {
  /** True when an empty line comes between. */
  readonly gap: boolean;
  /** True when the number stands in a Markdown heading. */
  readonly heading: boolean;
  /** True when the number has no words so far. */
  readonly alone: () => boolean;
}

/**
 * True when a line may belong to the number before it: any line right under it
 * does, and past an empty line one that names a date, an alternate, a
 * deviation or a change, one that goes on in lower case or with the clause's
 * own text, or, when the number has no words so far, one that may be its title.
 */
function belongs(line: string, { gap, heading, alone }: TailPlace): boolean {
  if (startsWithVersion(line)) return true;
  if (isHeading(line)) return false;
  if (!gap || saysChanged(line) || alone()) return true;
  // Past an empty line, a colon ends the introduction of the next list.
  return !line.endsWith(':') && (heading || /^(?:\(a\)|\p{Ll}{2})/u.test(line));
}

/** The lines after a number that may belong to it, and which of them is the last. */
function tailOf(doc: Document, index: number, own: string): { words: string[]; last: number } {
  const words: string[] = [];
  const heading = /^#{1,6} /.test(doc.lines[index] ?? '');
  const alone = (): boolean => readDetails([own, ...words].join('\n')).words.length === 0;
  let last = index;
  while (words.length < MAX_TAIL_LINES) {
    const next = doc.nextWords[last] ?? doc.lines.length;
    const line = doc.lines[next] ?? '';
    // `Alternate I (MAR 2020) of` goes on with the number under it.
    const leadsOn = /\bof$/i.test(line) && (doc.numbers[next + 1]?.length ?? 0) > 0;
    if (leadsOn || !isLoose(doc, next)) break;
    if (!belongs(line, { gap: next > last + 1, heading, alone })) break;
    words.push(line);
    last = next;
  }
  if (words.length === MAX_TAIL_LINES) words.push('what follows these lines');
  return { words, last };
}

/** Read one line that is not a table row; it may run on to the next lines. */
function readLine(
  doc: Document,
  index: number,
  taken: number,
): { readonly clauses: ListedClause[]; readonly last: number } {
  const line = doc.lines[index] ?? '';
  const found = doc.numbers[index] ?? [];
  const lastFound = found.at(-1);
  if (lastFound === undefined) return { clauses: [], last: taken };
  const tail = tailOf(doc, index, line.slice(lastFound.end).slice(0, MAX_LINE_CHARS));
  const above = isLoose(doc, index - 1) ? (doc.lines[index - 1] ?? '').slice(-MAX_LINE_CHARS) : '';
  const shared = index - 1 <= taken;
  // `Alternate I of`, or a deviation, on a line of its own above the number.
  const versionAbove =
    !shared && (startsWithVersion(above) || (saysChanged(above) && !isBoundary(above)));
  const title = { text: versionAbove || isBoundary(above) ? '' : above, shared };
  // The line above tells whether the number stands in a sentence that wraps.
  const clauses = shareWords(line, found, above).flatMap((share, at): ListedClause[] => {
    const item = found[at];
    if (item === undefined) return [];
    const more = [
      ...(item === lastFound ? tail.words : []),
      ...(at === 0 && versionAbove ? [trimLead(above)] : []),
    ];
    const words = [share.words, ...more].join('\n');
    const mention = share.mention && !more.some(startsWithVersion);
    const own = { words, entry: share.entry, mention };
    return [listClause(item, index + 1, own, at === 0 ? title : undefined)];
  });
  return { clauses, last: tail.last };
}

/** The line under a table when it says something about the table's last row. */
function noteUnder(doc: Document, index: number): string {
  const next = doc.nextWords[index] ?? doc.lines.length;
  const line = isLoose(doc, next) ? (doc.lines[next] ?? '') : '';
  return startsWithVersion(line) ? line : '';
}

/** Read plain text or Markdown: one entry a line, or one a table row. */
export function parseClauseText(text: string): ListedClause[] {
  const doc = readDocument(text);
  const clauses: ListedClause[] = [];
  let rows: TableRow[] = [];
  let taken = -1;
  for (const [index, line] of doc.lines.entries()) {
    if (isTableRow(line)) {
      rows.push({ line: index + 1, cells: line.split('|').map((cell) => cell.trim()) });
      if (isTableRow(doc.lines[index + 1] ?? '')) continue;
      for (const clause of readTable(rows, noteUnder(doc, index))) clauses.push(clause);
      rows = [];
    } else {
      const read = readLine(doc, index, taken);
      for (const clause of read.clauses) clauses.push(clause);
      taken = read.last;
    }
  }
  return clauses;
}

/** Read CSV, with or without a header row. `line` is the row number, the header included. */
export function parseClauseCsv(text: string): ListedClause[] {
  const rows = splitCsv(text).map((row, index): TableRow => {
    const cells = row.map((cell) =>
      joinSplitNumbers(cell.split(/\r\n|\r|\n/).map(cleanLine))
        .map((line) => line.trim())
        .join('\n')
        .trim(),
    );
    // `52,204-21` in a comma-separated file falls apart into cells.
    const whole = cells.some((cell) => findNumbers(cell).length > 0) ? '' : cells.join(',');
    return { line: index + 1, cells: findNumbers(whole).length > 0 ? [whole] : cells };
  });
  return readTable(rows);
}
