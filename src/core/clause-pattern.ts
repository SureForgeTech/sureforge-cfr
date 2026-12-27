/**
 * The patterns a clause may have, built from the index's own record.
 *
 * Nothing is taken out of a line. A line matches when it is, from the first
 * character to the last, the number, the title and the date the index holds.
 * There is no list of harmless words: the pattern is the index's own record
 * and nothing else.
 *
 * A pattern is put together from its parts and joined, the way the FAR's own
 * patterns are written: a pattern written out in one piece is easy to misread,
 * and a repetition inside a repetition is the shape a scanner calls unsafe.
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

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_NAMES = [
  'jan(?:uary)?',
  'feb(?:ruary)?',
  'mar(?:ch)?',
  'apr(?:il)?',
  'may',
  'jun(?:e)?',
  'jul(?:y)?',
  'aug(?:ust)?',
  'sep(?:t(?:ember)?)?',
  'oct(?:ober)?',
  'nov(?:ember)?',
  'dec(?:ember)?',
];

/** The date an indexed clause prints after its title: `(NOV 2021)`. */
const PRINTED_DATE_RE = new RegExp(
  [
    '\\(',
    '\\s*',
    '(',
    MONTH_NAMES.join('|'),
    ')',
    '\\.?',
    '\\s+',
    '((?:19|20)\\d\\d)',
    '\\)',
    '\\s*',
    '$',
  ].join(''),
  'i',
);

/** The date the indexed clause prints, or null when it prints none. */
export function readPrintedDate(text: string): ClauseDate | null {
  for (const line of text.split('\n', 6)) {
    const match = PRINTED_DATE_RE.exec(line);
    if (match === null) continue;
    const month = MONTHS.indexOf((match[1] ?? '').slice(0, 3).toLowerCase()) + 1;
    return { month, year: Number(match[2]) };
  }
  return null;
}

/** `NOV 2021`: the form the FAR prints. */
export function formatClauseDate(date: ClauseDate): string {
  return `${(MONTHS[date.month - 1] ?? '').toUpperCase()} ${date.year}`;
}

/** Every character of the text stands for itself. */
function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The index's title as a pattern: the case and the runs of spaces do not matter. */
function titlePattern(title: string): string {
  return title
    .split(/ +/)
    .filter((part) => part !== '')
    .map((part) => literal(part))
    .join(' +');
}

/**
 * The name of the regulation the number belongs to, when the number says so:
 * FAR is Title 48 chapter 1 (parts 1-99), DFARS is chapter 2 (parts 200-299).
 */
function regulationOf(number: string): string | null {
  const part = Number(number.split('.')[0] ?? '');
  if (!Number.isInteger(part)) return null;
  if (part >= 1 && part <= 99) return 'FAR';
  if (part >= 200 && part <= 299) return 'DFARS';
  return null;
}

/** The name of the regulation, when the number belongs to it. */
function regulationPattern(number: string): string {
  const name = regulationOf(number);
  return name === null ? '' : `(?:${name} +|)`;
}

/** The date as the index prints it, in brackets. */
function datePattern(date: ClauseDate): string {
  const name = MONTH_NAMES[date.month - 1] ?? '';
  return ['\\(', ' *', name, '\\.?', ' *', String(date.year), ' *', '\\)'].join('');
}

/**
 * The pattern of a whole line: optional spaces, one list mark, the name of the
 * regulation, the number, the index's title, the index's date in brackets, and
 * optional spaces. Nothing else is allowed anywhere.
 */
export function linePattern(record: ClauseRecord): RegExp | null {
  if (record.title === '' || record.date === null) return null;
  const parts = [
    '^ *',
    '(?:(?:[-*]|\\d{1,3}[.)]) +|)',
    regulationPattern(record.number),
    literal(record.number),
    ' +',
    titlePattern(record.title),
    '\\.?',
    ' +',
    datePattern(record.date),
    ' *$',
  ];
  return new RegExp(parts.join(''), 'i');
}

/** The pattern of a cell of a number column. */
export function numberCellPattern(record: ClauseRecord): RegExp {
  const parts = ['^ *', regulationPattern(record.number), literal(record.number), ' *$'];
  return new RegExp(parts.join(''), 'i');
}

/** The pattern of a cell of a title column. */
export function titleCellPattern(record: ClauseRecord): RegExp {
  const parts = ['^ *', titlePattern(record.title), '\\.?', ' *$'];
  return new RegExp(parts.join(''), 'i');
}

/** The pattern of a cell of a date column: the index's date, in brackets or out of them. */
export function dateCellPattern(record: ClauseRecord): RegExp | null {
  if (record.date === null) return null;
  const name = MONTH_NAMES[record.date.month - 1] ?? '';
  const year = String(record.date.year);
  const written = [name, '\\.?', ' *', year].join('');
  const parts = ['^ *', '(?:', '\\(', ' *', written, ' *', '\\)', '|', written, ')', ' *$'];
  return new RegExp(parts.join(''), 'i');
}
