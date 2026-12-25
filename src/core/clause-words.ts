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
  /** `I`, `II`, …; an alternate written with a digit is given its numeral. */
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
}

/** How much text is read for one clause; what lies beyond is reported as unread. */
const MAX_WORDS_CHARS = 4_000;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_NAME =
  '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
/**
 * `NOV 2021`, `Nov. 8, 2021`, `8 NOV 2021`, `NOV/2021`, Excel's `Nov-21` and
 * `8-Nov-21`, `11/2021`, `11/8/2021`, `11/8/21`, `11-8-2021`, `2021-11-08`.
 */
const DATE_RE = new RegExp(
  '[([]?\\b(?:' +
    [
      `(?:\\d{1,2}[ -])?${MONTH_NAME}(?:\\.?,?[\\s/-]{0,2}(?:\\d{1,2}(?:, ?| ))?((?:19|20)\\d\\d)|(?:-| ?')(\\d\\d))`,
      '(?<![\\d/.-])(\\d{1,2})/(?:\\d{1,2}/)?((?:19|20)\\d\\d)',
      '(?<![\\d/.-])(\\d{1,2})[/-]\\d{1,2}[/-]((?:19|20)?\\d\\d)',
      '(?<![\\d/.-])((?:19|20)\\d\\d)-(\\d\\d)(?:-\\d\\d)?',
    ].join('|') +
    ')\\b(?![/-]\\d)(?:[ T]\\d{1,2}:\\d\\d(?::\\d\\d)?)?[)\\]]?',
  'gi',
);

/** The month and year in a DATE_RE match, or null for a month that does not exist. */
function dateFrom(match: RegExpExecArray): ClauseDate | null {
  const [, name, ...numbers] = match;
  const [longYear, shortYear, slashMonth, slashYear, dayMonth, dayYear, isoYear, isoMonth] =
    numbers;
  const month =
    name === undefined
      ? Number(slashMonth ?? dayMonth ?? isoMonth)
      : MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
  const written = Number(longYear ?? shortYear ?? slashYear ?? dayYear ?? isoYear);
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
    return date === null ? [] : [{ date, start: match.index, end: match.index + match[0].length }];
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

/** Stands where a date, an alternate, a deviation or a statute was read and taken out. */
const TAKEN = '\ue000';

/** `Alternate I`, `Alt. III`, `ALT-VII`, `Alternates I`, `Alternate 7`. */
const ALTERNATE_RE = /\balt(?:ernate)?s?[\s.:#(-]{1,4}([ivx]{1,5}|\d{1,2})(?!\w|[-./]\d)/gi;
/** The next name in `Alternates I, II and VII`. */
const NEXT_ALTERNATE_RE = /[\s,]{0,3}(?:[,/&]|\band\b)\s{0,3}([ivx]{1,5}|\d{1,2})(?!\w|[-./]\d)/iy;
const NUMERALS = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];

function alternateName(written: string): string {
  return NUMERALS[Number(written)] ?? written.toUpperCase();
}

/** The names that follow the word `Alternate`, and where they end. */
function readNames(text: string, match: RegExpExecArray): { names: Set<string>; end: number } {
  const names = new Set([alternateName(match[1] ?? '')]);
  let end = match.index + match[0].length;
  for (;;) {
    NEXT_ALTERNATE_RE.lastIndex = end;
    const next = NEXT_ALTERNATE_RE.exec(text);
    if (next === null) return { names, end };
    names.add(alternateName(next[1] ?? ''));
    end += next[0].length;
  }
}

interface Taken {
  /** The text with {@link TAKEN} in place of what was read. */
  readonly text: string;
  readonly unread: readonly string[];
}

/** Take out every alternate, each with the date right behind it. */
function takeAlternates(text: string): Taken & { readonly alternates: ListedAlternate[] } {
  const alternates = new Map<string, ClauseDate | null>();
  const unread: string[] = [];
  let kept = '';
  let from = 0;
  for (const match of text.matchAll(ALTERNATE_RE)) {
    if (match.index < from) continue;
    const { names, end } = readNames(text, match);
    const near = text.slice(end, end + 40);
    const found = findClauseDate(near);
    const dated = found !== null && /^[\s,:;|()-]*$/.test(near.slice(0, found.start));
    const [name = ''] = names;
    const earlier = alternates.get(name) ?? null;
    // One date behind two alternates, or two dates for one, cannot be told apart.
    const clear =
      !dated || (names.size === 1 && (earlier === null || sameDate(earlier, found.date)));
    if (!clear) unread.push(text.slice(match.index, end + found.end));
    for (const each of names) alternates.set(each, alternates.get(each) ?? null);
    if (dated && clear) alternates.set(name, found.date);
    kept += text.slice(from, match.index) + TAKEN;
    from = dated ? end + found.end : end;
  }
  return {
    text: kept + text.slice(from),
    unread,
    alternates: [...alternates].map(([name, date]) => ({ name, date })),
  };
}

/** Take out the clause's own date. A second date that differs is unread. */
function takeDates(text: string): Taken & { readonly date: ClauseDate | null } {
  const dates = findDates(text);
  const own = dates[0]?.date ?? null;
  const unread = dates.filter(({ date }) => own !== null && !sameDate(date, own));
  let kept = '';
  let from = 0;
  for (const { start, end } of dates) {
    kept += text.slice(from, start) + TAKEN;
    from = end;
  }
  return {
    text: kept + text.slice(from),
    date: own,
    unread: unread.map(({ date }) => formatClauseDate(date)),
  };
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
    if (!STATUTE_RE.test(inside) || /\/|\b20\d\d-/.test(inside)) continue;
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

/** `Title:` and the like, where an entry is written as a form. */
const LABEL_RE = /^\W*(?:title|name|description|date|effective date) ?:/i;

/** The runs of words in what is left, but for those that only join or close an entry. */
function runsOf(text: string): string[] {
  return text
    .replace(JOINER_RE, '')
    .split(RUN_END_RE)
    .map((run) => trimRun(run.replace(LABEL_RE, '')))
    .filter(hasWords)
    .filter(
      (run) =>
        !/^\(?(?:with|and|or|of|end of (?:clause|provision)|(?:incorporated )?by reference)\)?$/i.test(
          run,
        ),
    );
}

/** As much of the text as is read, and one character more to tell that there was more. */
export function clipWords(text: string): string {
  return text.replace(/ {2,}/g, ' ').slice(0, MAX_WORDS_CHARS + 1);
}

/** Read the words listed for a clause. */
export function readDetails(raw: string): ListedDetails {
  const whole = clipWords(raw);
  const text = whole.slice(0, MAX_WORDS_CHARS).replaceAll(TAKEN, ' ');
  const named = takeStatutes(text);
  const plain = named.replace(DEVIATION_RE, TAKEN);
  const alternates = takeAlternates(plain);
  const dates = takeDates(alternates.text);
  const title = dates.text.split(TAKEN, 1)[0] ?? '';
  // A footnote mark sends the reader to words that are not here.
  const footnote = /[*†‡]/.exec(text);
  return {
    words: runsOf(dates.text),
    titleRuns: runsOf(title + TAKEN).length,
    date: dates.date,
    alternates: alternates.alternates,
    deviation: plain !== named,
    statute: named !== text,
    unread: [
      ...alternates.unread,
      ...dates.unread,
      ...(footnote === null ? [] : [footnote[0]]),
      ...(whole.length > MAX_WORDS_CHARS ? ['what follows the first 4,000 characters'] : []),
    ],
  };
}

/** True when the text names a date, an alternate or a deviation. */
export function namesVersion(text: string): boolean {
  const { date, alternates, deviation } = readDetails(text);
  return date !== null || alternates.length > 0 || deviation;
}

/** True when a line opens with a date, or names an alternate or a deviation. */
export function startsWithVersion(line: string): boolean {
  if (!/\d\d|\balt|deviation/i.test(line)) return false;
  const { alternates, deviation } = readDetails(line.slice(0, 300));
  if (alternates.length > 0 || deviation) return true;
  const start = findClauseDate(line.slice(0, 40))?.start;
  return start !== undefined && !hasWords(line.slice(0, start));
}

const CHANGED_RE =
  /amend|chang|delet|except|modif|remov|replac|revis|supersed|tailor|\b(?:dev|rev|not|n\/a)\b/i;

/** True for a short text that says a clause is not used as it stands. */
export function saysChanged(text: string): boolean {
  return text.length <= 120 && CHANGED_RE.test(text);
}
