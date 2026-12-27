/**
 * Read the words listed for one clause: title, date, alternates, deviation.
 *
 * Nothing is skipped in silence. Whatever is not a date, an alternate, a
 * deviation or a statute comes back as a run of words, and the comparison
 * may call a clause a match only when it can account for every run.
 */

/** A month and a year, the only date a clause carries. */
export interface ClauseDate {
  readonly month: number;
  readonly year: number;
}

export interface ListedAlternate {
  /** `I`, `II`, … */
  readonly name: string;
  readonly date: ClauseDate | null;
}

/** What the words listed for a clause say. */
export interface ListedDetails {
  /**
   * The runs of words, in order. A line break, a cell border, a date and an
   * alternate each end a run, and only the indexed heading can say which
   * runs make up the title.
   */
  readonly words: readonly string[];
  /** How many of the runs stand before the first date, alternate or deviation. */
  readonly titleRuns: number;
  readonly date: ClauseDate | null;
  readonly alternates: readonly ListedAlternate[];
  /** True when the entry says it is a deviation. */
  readonly deviation: boolean;
  /** True when a statute is named beside the clause, as `(41 U.S.C. 4704)`. */
  readonly statute: boolean;
  /** What can be no part of a title and could not be read, such as a second date. */
  readonly unread: readonly string[];
  /**
   * The text that is neither the number, nor the title, nor the date, nor
   * plain layout. It is left over, and a person has to look at it.
   */
  readonly leftover: string;
}

/** How much text is read for one clause; what lies beyond is reported as unread. */
const MAX_WORDS_CHARS = 4_000;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_NAME =
  '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
/** `NOV 2021`, `Nov. 8, 2021`, `8 NOV 2021`, Excel's `Nov-21`, `11/2021`, `11/8/2021`, `2021-11-08`. */
const DATE_RE = new RegExp(
  '[([]?\\b(?:' +
    [
      `(?:\\d{1,2}[ -])?${MONTH_NAME}(?:\\.?,?[\\s/-]{0,2}(?:\\d{1,2}(?:, ?| ))?((?:19|20)\\d\\d)|(?:-| ?')(\\d\\d))`,
      '(?<![\\d/.-])(\\d{1,2})/(?:\\d{1,2}/)?((?:19|20)\\d\\d)',
      '(?<![\\d/.-])((?:19|20)\\d\\d)-(\\d\\d)(?:-\\d\\d)?',
    ].join('|') +
    ')\\b(?![/-]\\d)[)\\]]?',
  'gi',
);

/** The month and year in a DATE_RE match, or null for a month that does not exist. */
function dateFrom(match: RegExpExecArray): ClauseDate | null {
  const [, name, longYear, shortYear, slashMonth, slashYear, isoYear, isoMonth] = match;
  const month =
    name === undefined
      ? Number(slashMonth ?? isoMonth)
      : MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
  const written = Number(longYear ?? shortYear ?? slashYear ?? isoYear);
  // Excel rewrites `NOV 2021` as `Nov-21`. The FAR began in 1984.
  const year = written >= 100 ? written : written + (written >= 84 ? 1900 : 2000);
  return month >= 1 && month <= 12 ? { month, year } : null;
}

interface FoundDate {
  readonly date: ClauseDate;
  readonly start: number;
  readonly end: number;
}

function findDates(text: string): FoundDate[] {
  if (!/\d\d/.test(text)) return [];
  return [...text.matchAll(DATE_RE)].flatMap((match) => {
    const date = dateFrom(match);
    if (date === null) return [];
    // A bracket that does not close is not part of the date.
    const written = match[0];
    const open = written.charAt(0);
    const start =
      (open === '(' && !written.endsWith(')') ? 1 : 0) +
      (open === '[' && !written.endsWith(']') ? 1 : 0) +
      match.index;
    return [{ date, start, end: match.index + written.length }];
  });
}

/** The first month-and-year in `text` and where it stands. */
export function findClauseDate(text: string): FoundDate | null {
  return findDates(text)[0] ?? null;
}

/** `NOV 2021`: the form the FAR prints. */
export function formatClauseDate(date: ClauseDate): string {
  return `${(MONTHS[date.month - 1] ?? '').toUpperCase()} ${date.year}`;
}

export function sameDate(left: ClauseDate, right: ClauseDate): boolean {
  return left.year === right.year && left.month === right.month;
}

/** True when there is a letter or a digit in the text. */
export function hasWords(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

/** What is only layout: the cell borders, the spaces and the plain punctuation. */
const PLAIN_RE = /[\s|,;.:\-–—"'/&_]/g;

/** A mark: anything but a word, a space or the plain punctuation. */
const MARK_ONLY_RE = /[^\p{L}\p{M}\p{N}\s,;.:…|\-–—"'/&_]/u;

/** An empty box, such as `[ ]`. */
const EMPTY_BOX_ONLY_RE = /\[\s*\]|\(\s*\)/;

/**
 * True when the text holds something that the number, the title and the date
 * do not hold: a word, a mark, an empty box, or a bracket that does not
 * close.
 */
export function hasLeftover(left: string, whole: string): boolean {
  if (/[\p{L}\p{N}]/u.test(left)) return true;
  if (EMPTY_BOX_ONLY_RE.test(left)) return true;
  if (MARK_ONLY_RE.test(left)) return true;
  // A bracket that does not close is left over, whatever holds it.
  const open = (whole.match(/\(/g) ?? []).length;
  const close = (whole.match(/\)/g) ?? []).length;
  return open !== close;
}

/** Stands where a date, an alternate, a deviation or a statute was read and taken out. */
const TAKEN = '\ue000';

/** `Alternate I`, `Alt. III`, `ALT-VII`. What it does not cover, `Alternates I and II`, leaves words. */
const ALTERNATE_RE = /\balt(?:ernate)?s?[\s.:#(-]{1,4}([ivx]{1,5})(?!\w|[-./]\w)/gi;

/** Take out every alternate, each with the date right behind it. */
function takeAlternates(text: string): { text: string; alternates: ListedAlternate[] } {
  const alternates: ListedAlternate[] = [];
  let kept = '';
  let from = 0;
  for (const match of text.matchAll(ALTERNATE_RE)) {
    const end = match.index + match[0].length;
    const near = text.slice(end, end + 40);
    const found = findClauseDate(near);
    const dated = found !== null && /^[\s,:;|()-]*$/.test(near.slice(0, found.start));
    alternates.push({ name: (match[1] ?? '').toUpperCase(), date: dated ? found.date : null });
    kept += text.slice(from, match.index) + TAKEN;
    from = dated ? end + found.end : end;
  }
  return { text: kept + text.slice(from), alternates };
}

/** What stands before a date that a list gives for an alternate it does not name. */
const NAMELESS_ALTERNATE_RE = /\balternate dated\s*$/i;

/**
 * Take out the clause's own date. A second date that differs is unread, and so
 * is the date of an alternate that has no name: it is never the clause's own.
 */
function takeDates(text: string): { text: string; date: ClauseDate | null; unread: string[] } {
  let kept = '';
  let from = 0;
  let own: ClauseDate | null = null;
  const unread: string[] = [];
  for (const { date, start, end } of findDates(text)) {
    const before = text.slice(from, start);
    const nameless = NAMELESS_ALTERNATE_RE.test(before);
    if (nameless) unread.push(`alternate dated ${formatClauseDate(date)}`);
    else if (own === null) own = date;
    else if (!sameDate(date, own)) unread.push(formatClauseDate(date));
    kept += (nameless ? before.replace(NAMELESS_ALTERNATE_RE, '') : before) + TAKEN;
    from = end;
  }
  return { text: kept + text.slice(from), date: own, unread };
}

/** `deviation`, and the number one goes by. `Authorized Deviations` is a clause title. */
const DEVIATION_RE =
  /[([]?(?:\b(?:class )?deviation|(?<!authorized )\bdeviations)\b[)\]]?|[([]?\b20\d\d-[O0]\d{4}\b[)\]]?/gi;

const STATUTE_RE = /U\.? ?S\.? ?C|Pub\. ?L|\bE\.? ?O\.|Executive Order/i;
const STATUTE_WORDS_RE =
  /\bU\.? ?S\.? ?C\b\.?|\bPub\. ?L\b\.?|\bE\.? ?O\.|\b(?:Executive Order|chapter|sections?|sec|notes?|and|or|of|et|seq|as|amended|CFR)\b|\d[\w-]*|\([a-z\d]{1,5}\)/gi;

/** Where the bracket that opens at `open` closes; -1 when it does not, close by. */
function closingBracket(text: string, open: number): number {
  let depth = 0;
  for (let at = open; at < Math.min(text.length, open + 250); at += 1) {
    if (text.charAt(at) === '(') depth += 1;
    if (text.charAt(at) === ')') depth -= 1;
    if (depth === 0) return at;
  }
  return -1;
}

/** Take out the brackets that name a statute and nothing else, such as `(15 U.S.C. 637(d)(2))`. */
function takeStatutes(text: string): string {
  if (!STATUTE_RE.test(text)) return text;
  let kept = '';
  let from = 0;
  for (let open = text.indexOf('('); open !== -1; open = text.indexOf('(', open + 1)) {
    const close = closingBracket(text, open);
    if (close === -1 || open < from) continue;
    const inside = text.slice(open + 1, close);
    // A slash or `2026-O0001` may be a date or a deviation, not a part of the law.
    if (!STATUTE_RE.test(inside) || /[/*†‡]|\b20\d\d-/.test(inside)) continue;
    if (hasWords(inside.replace(STATUTE_WORDS_RE, ' '))) continue;
    kept += text.slice(from, open) + TAKEN;
    from = close + 1;
  }
  return kept + text.slice(from);
}

/** Drop the punctuation around a run of words. */
function trimRun(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && ' ,;:.|)[]-–—"/*†‡'.includes(text.charAt(start))) start += 1;
  while (end > start && ' ,;:.|([]-–—"/*†‡'.includes(text.charAt(end - 1))) end -= 1;
  return text.slice(start, end);
}

const JOINER_RE = new RegExp(`,? (?:with|and) ?(?=${TAKEN})`, 'gi');
const RUN_END_RE = new RegExp(`[|\\n${TAKEN}]`);
/** Runs that only join or close an entry. */
const CLOSING_RE =
  /^\(?(?:with|and|of|end of (?:clause|provision)|(?:incorporated )?by reference)\)?$/i;

/**
 * The runs of words in what is left: the words the reader uses, and the text
 * it leaves over. The runs before the first date make the title; every other
 * run is left over, and a person has to look at it.
 */
function readRuns(text: string): { words: string[]; titleRuns: number; leftover: string } {
  const firstTaken = text.indexOf(TAKEN);
  const words: string[] = [];
  const kept: string[] = [];
  const left: string[] = [];
  let titleRuns = 0;
  let at = 0;
  const parts = text.replace(JOINER_RE, (match) => ' '.repeat(match.length)).split(RUN_END_RE);
  for (const part of parts) {
    const read = trimRun(part);
    if (hasWords(read) && !CLOSING_RE.test(read)) {
      words.push(read);
      kept.push(part);
      // A run before the first date is part of the title.
      if (firstTaken === -1 || at < firstTaken) titleRuns += 1;
    } else {
      left.push(part);
    }
    at += part.length + 1;
  }
  // The title is the runs before the first date, or, when there are none, all
  // of them; what is left over is what the title does not hold.
  const title = titleRuns > 0 ? titleRuns : kept.length;
  return {
    words,
    titleRuns,
    // What is only layout is not left over: the cell borders, the spaces and
    // the plain punctuation.
    leftover: (left.join('') + kept.slice(title).join(' ')).replace(PLAIN_RE, ''),
  };
}

/** Any sign but plain punctuation: a footnote mark, a check mark, an arrow. Only a person can read it. */
const MARK_RE = new RegExp(
  `[^\\p{L}\\p{M}\\p{N}\\s,;:.…|()\\[\\]{}"'“”‘’/&_\\u2014\\u2015${TAKEN}-]|\\[[^\\]]*\\]`,
  'u',
);

/**
 * A box that is empty, such as `[ ]`. A box with a mark in it is read by
 * MARK_RE below; an empty one is punctuation, and punctuation must not hide a
 * mark that a person has to look at.
 */
const EMPTY_BOX_RE = /\[\s*\]|\(\s*\)/g;

/** Read the words listed for a clause. */
export function readDetails(raw: string): ListedDetails {
  const whole = raw.replace(/ {2,}/g, ' ');
  const text = whole.slice(0, MAX_WORDS_CHARS).replaceAll(TAKEN, ' ');
  const named = takeStatutes(text);
  const plain = named.replace(DEVIATION_RE, TAKEN);
  const { alternates, text: undated } = takeAlternates(plain);
  const dates = takeDates(undated);
  const mark = MARK_RE.exec(named);
  const runs = readRuns(dates.text);
  return {
    words: runs.words,
    titleRuns: runs.titleRuns,
    leftover: runs.leftover,
    date: dates.date,
    alternates,
    deviation: plain !== named,
    statute: named !== text,
    unread: [
      ...dates.unread,
      ...(mark === null ? [] : [mark[0]]),
      ...[...named.matchAll(EMPTY_BOX_RE)].map(([box]) => box),
      ...(whole.length > MAX_WORDS_CHARS ? ['what follows the first 4,000 characters'] : []),
    ],
  };
}
