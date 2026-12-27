/**
 * The parts a clause line may have, and the index's own record of one clause.
 *
 * Nothing is taken out of a line. A line is split by fixed patterns, written
 * out as literals, into the list mark, the name of the regulation, the
 * number, the title and the date; what is left over is nothing. The parts are
 * then compared with the index as plain text: the title as plain strings (the
 * letter case and the runs of spaces do not matter, one final full stop is
 * allowed), and the date as a month and a year.
 *
 * Every pattern here is a literal, and no pattern holds a repetition inside a
 * repetition: a pattern built at run time is the shape a scanner calls unsafe,
 * and a repetition inside a repetition is the shape that is slow on a long
 * line.
 */

/** A month and a year: the only date a clause carries. */
export interface ClauseDate {
  readonly month: number;
  readonly year: number;
}

/** The index's own record of one clause. */
export interface ClauseRecord {
  /** The clause number as the index spells it, `52.204-21`. */
  readonly number: string;
  /** The indexed heading, without the period the CFR prints at its end. */
  readonly title: string;
  /** The date the indexed clause prints, or null when it prints none. */
  readonly date: ClauseDate | null;
}

/** The months the FAR prints, and the way a list may spell them. */
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * The date a clause prints at the end of its title: `(NOV 2021)`.
 * The month is a word here; whether it is a month is said in the code.
 */
const PRINTED_DATE_RE =
  /\( *(january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)\.? +((?:19|20)\d{2}) *\)[ \t]*$/i;

/** The date of a cell of a date column: `NOV 2021`, in brackets or out of them. */
const CELL_DATE_RE =
  /^(january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)\.? +((?:19|20)\d{2})$/i;

/** The date between two brackets, with the brackets taken off. */
const DATE_WORDS_RE =
  /^ *(january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)\.? +((?:19|20)\d{2}) *$/i;

/** A list mark at the head of a line: `-`, `*`, or digits with `.` or `)`. */
const MARK_RE = /^ *([-*]|\d{1,3}[.)]) +/;

/** The name of the regulation at the head of a line. */
const REGULATION_RE = /^(FAR|DFARS) +/i;

/**
 * The number at the head of a line. The part runs to four digits: a supplement
 * of the FAR may name its part 5352.
 *
 * The pattern is anchored and holds no repetition inside a repetition, so it
 * cannot be slow on a long line.
 */
const NUMBER_HEAD_RE = /^ *(\d{1,4}\.\d{2,4}(?:-\d{1,5}|))/;

/** A cell of a number column: the number, and the name of the regulation. */
const NUMBER_CELL_RE = /^ *(FAR |DFARS )?(\d{1,4}\.\d{2,4}(?:-\d{1,5}|)) *$/i;

/** The parts a clause line is made of, when it is made of them in one piece. */
export interface ClauseParts {
  /** The list mark, or an empty string when the line has none. */
  readonly mark: string;
  /** The name of the regulation, or an empty string when the line has none. */
  readonly regulation: string;
  /** The number, as the line wrote it. */
  readonly number: string;
  /** The title, as the line wrote it. */
  readonly title: string;
  /** The date, as the line wrote it. */
  readonly date: ClauseDate;
}

/** The month a word names, or zero when it names none. */
function monthOf(word: string): number {
  return MONTHS.indexOf(word.slice(0, 3).toLowerCase()) + 1;
}

/** A month and a year out of a word and a year, or null when it is not one. */
function dateOf(word: string, year: string): ClauseDate | null {
  const month = monthOf(word);
  if (month === 0) return null;
  return { month, year: Number(year) };
}

/**
 * The date the indexed clause prints, or null when it prints none.
 *
 * The date comes from the clause's own title line, and from nowhere else: the
 * line whose text before the bracket is the heading of the section, whatever
 * its letter case, its runs of spaces and its final full stop. A body
 * paragraph that ends in a date, or the line of an alternate, is not the title
 * line and prints no date.
 *
 * A section that prints no such line prints no date, and so does a section
 * that prints two of them with different dates: the index cannot say which one
 * is the clause's date, so a person has to look.
 */
export function readPrintedDate(text: string, heading: string): ClauseDate | null {
  const wanted = plainTitle(heading);
  let found: ClauseDate | null = null;
  for (const line of text.split('\n')) {
    const match = PRINTED_DATE_RE.exec(line);
    if (match === null) continue;
    const date = dateOf(match[1] ?? '', match[2] ?? '');
    if (date === null) continue;
    // The text before the bracket is the title the line carries.
    if (plainTitle(line.slice(0, match.index)) !== wanted) continue;
    if (found !== null && !sameDate(found, date)) return null;
    found = date;
  }
  return found;
}

/** `NOV 2021`: the form the FAR prints. */
export function formatClauseDate(date: ClauseDate): string {
  return `${(MONTHS[date.month - 1] ?? '').toUpperCase()} ${date.year}`;
}

/**
 * The name of the regulation the number belongs to, when the number says so:
 * FAR is Title 48 chapter 1 (parts 1-99), DFARS is chapter 2 (parts 200-299).
 */
export function regulationOf(number: string): string | null {
  const part = Number(number.split('.')[0] ?? '');
  if (!Number.isInteger(part)) return null;
  if (part >= 1 && part <= 99) return 'FAR';
  if (part >= 200 && part <= 299) return 'DFARS';
  return null;
}

/** Whether the name of the regulation is the one the number belongs to. */
export function regulationFits(regulation: string, number: string): boolean {
  return regulation === '' || regulationOf(number) === regulation;
}

/**
 * Split a whole line into its parts, or null when it does not hold them in
 * one piece. The date must close the line, in brackets; nothing may be left
 * over, and nothing may be taken out.
 */
export function splitClauseLine(text: string): ClauseParts | null {
  const trimmed = stripTrailingSpaces(text);
  if (!trimmed.endsWith(')')) return null;
  const open = trimmed.lastIndexOf('(');
  if (open <= 0) return null;
  const words = DATE_WORDS_RE.exec(trimmed.slice(open + 1, trimmed.length - 1));
  if (words === null) return null;
  const date = dateOf(words[1] ?? '', words[2] ?? '');
  if (date === null) return null;
  const head = text.slice(0, open);
  // The title and the date are separated by spaces, as the layout says.
  if (!head.endsWith(' ')) return null;
  const parts = readHead(head);
  if (parts === null) return null;
  return { ...parts, date };
}

/** The mark, the name of the regulation, the number and the title of a line. */
function readHead(head: string): {
  readonly mark: string;
  readonly regulation: string;
  readonly number: string;
  readonly title: string;
} | null {
  let rest = head;
  let mark = '';
  const marked = MARK_RE.exec(rest);
  if (marked !== null) {
    mark = marked[1] ?? '';
    rest = rest.slice(marked[0].length);
  }
  let regulation = '';
  const named = REGULATION_RE.exec(rest);
  if (named !== null) {
    regulation = (named[1] ?? '').toUpperCase();
    rest = rest.slice(named[0].length);
  }
  const numbered = readNumberAndTitle(rest);
  if (numbered === null) return null;
  return {
    mark,
    regulation,
    number: numbered.number,
    title: numbered.title,
  };
}

/**
 * The number of a line and the title behind it: the number, one or more
 * spaces, and a title that is not empty and holds no tab.
 *
 * The line is split by hand, step by step. No expression may match the same
 * spaces twice over: a separator and a title that both take a run of spaces
 * is the shape that is slow on a long line.
 */
function readNumberAndTitle(
  rest: string,
): { readonly number: string; readonly title: string } | null {
  const matched = NUMBER_HEAD_RE.exec(rest);
  if (matched === null) return null;
  const number = matched[1] ?? '';
  const after = rest.slice(matched[0].length);
  // The number and the title are apart by spaces, as the layout says.
  const spaces = countLeadingSpaces(after);
  if (spaces === 0) return null;
  // The title starts where the spaces end, or one space before them.
  const start = Math.min(spaces, after.length - 1);
  if (start < 1) return null;
  const title = after.slice(start);
  if (title.includes('\t')) return null;
  return { number, title: title.trim() };
}

/** How many spaces a text starts with. */
function countLeadingSpaces(text: string): number {
  let count = 0;
  while (count < text.length && text.charAt(count) === ' ') count += 1;
  return count;
}

/** The text without the spaces at its end, read by a backward scan. */
function stripTrailingSpaces(text: string): string {
  let end = text.length;
  while (end > 0 && text.charAt(end - 1) === ' ') end -= 1;
  return end === text.length ? text : text.slice(0, end);
}

/** The number of a cell of a number column, or null when it holds none. */
export function readNumberCell(
  cell: string,
): { readonly regulation: string; readonly number: string } | null {
  const match = NUMBER_CELL_RE.exec(cell);
  if (match === null) return null;
  return { regulation: (match[1] ?? '').trim().toUpperCase(), number: match[2] ?? '' };
}

/** The date of a cell of a date column, in brackets or out of them. */
export function readDateCell(cell: string): ClauseDate | null {
  const trimmed = cell.trim();
  let bare = trimmed;
  if (trimmed.startsWith('(') || trimmed.endsWith(')')) {
    if (!trimmed.startsWith('(') || !trimmed.endsWith(')')) return null;
    bare = trimmed.slice(1, -1).trim();
  }
  const match = CELL_DATE_RE.exec(bare);
  if (match === null) return null;
  return dateOf(match[1] ?? '', match[2] ?? '');
}

/**
 * The title as plain text: the letter case and the runs of spaces do not
 * matter, and one final full stop is allowed.
 */
export function plainTitle(text: string): string {
  return text.replace(/ +/g, ' ').trim().replace(/\.$/, '').trim().toLowerCase();
}

/** Whether the listed title is the index's title. */
export function sameTitle(listed: string, indexed: string): boolean {
  return plainTitle(listed) === plainTitle(indexed);
}

/** Whether the listed date is the index's date: a month and a year. */
export function sameDate(listed: ClauseDate, indexed: ClauseDate): boolean {
  return listed.month === indexed.month && listed.year === indexed.year;
}
