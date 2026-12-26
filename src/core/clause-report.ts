import { shorten, type ListedClause } from './clause-entry.js';
import { type ClauseList, type UnreadLine } from './clause-list.js';
import {
  findClauseDate,
  formatClauseDate,
  sameDate,
  type ClauseDate,
  type ListedDetails,
} from './clause-words.js';
import type { SectionRow, Store } from './store.js';
import { sourceUrlFor } from './urls.js';

/**
 * Compare a listed clause with the clause the local index holds.
 *
 * The index carries the current CFR text and nothing else, so a difference is
 * something to check and never a verdict: a solicitation may be right to
 * carry an older date, a deviation or a local clause. In the same way, `match`
 * is said only when every word listed for the clause was read and agrees; what
 * was not read is quoted, and left to a person. A line that belongs to no
 * clause is not weighed: it is listed in the report, and the reader decides.
 */

/** The FAR and every agency supplement to it. */
export const CLAUSE_TITLE = 48;

/**
 * Words that say a clause is not used as it stands. They are read as such, so
 * that the words are never taken for a title.
 */
const CHANGES_RE =
  /deviat|\b20\d\d-o\d{4}|\bdev\b|alternate|tailor|waive|delet|modified|amended|changed|remov|replac|revised|supersed|except|exempt|cancel|\bvoid|omit|in lieu|reserved|\bn[o']t (?:be )?(?:appl|us|incl|incorp)/i;

function saysChanged(text: string): boolean {
  return CHANGES_RE.test(text);
}

export type ClauseStatus =
  'match' | 'date differs' | 'title differs' | 'not found' | 'needs a person to look';

/** The statuses in the order a report counts them. */
export const CLAUSE_STATUSES: readonly ClauseStatus[] = [
  'match',
  'date differs',
  'title differs',
  'not found',
  'needs a person to look',
];

export interface ClauseRow {
  readonly line: number;
  /** The other lines that say the same, or have nothing but the number. */
  readonly otherLines: readonly number[];
  readonly clause: string;
  readonly status: ClauseStatus;
  readonly listedTitle: string | null;
  readonly listedDate: string | null;
  readonly indexedHeading: string | null;
  /** The date printed in the indexed clause. */
  readonly indexedDate: string | null;
  readonly alternate: string | null;
  readonly alternateListedDate: string | null;
  readonly alternateIndexedDate: string | null;
  readonly link: string | null;
  /** Why the status is not `match`, what was not read, or what was not listed. */
  readonly note: string | null;
}

export interface ClauseReport {
  readonly title: number;
  /** The eCFR issue date of the indexed text. */
  readonly indexDate: string | null;
  readonly total: number;
  readonly counts: Readonly<Record<ClauseStatus, number>>;
  readonly notice: string;
  readonly clauses: readonly ClauseRow[];
  /** Lines that go with no clause and are no page number, bare heading or the like. */
  readonly linesNotRead: {
    readonly total: number;
    /** The first of them; `total` counts them all. */
    readonly lines: readonly UnreadLine[];
  };
}

/** How many of the lines that were not read a report shows. */
const MAX_LINES_SHOWN = 100;

export const CLAUSE_NOTICE =
  'This compares the list with the CFR text on the index date. "Date differs" is something to ' +
  'check, not an error in the solicitation: an older date or a deviation can be intentional. ' +
  '"Match" means that the words listed for the clause, on its line and right under it, agree with ' +
  'that text. It does not weigh the lines that were not read: look at those yourself.';

/** What the indexed clause prints about itself. */
interface PrintedClause {
  readonly heading: string;
  readonly title: string;
  readonly date: ClauseDate | null;
  /** Every alternate the clause prints, with its date when it has one. */
  readonly alternates: ReadonlyMap<string, ClauseDate | null>;
}

/** Where a clause's own words begin, so its title and date are behind us. */
const BODY_START_RE = /^(?:\((?:a|1|i|End of)\b|Alternate\b)/i;
const ALTERNATE_LINE_RE = /^Alternate ([IVX]+)\b/i;
const ALTERNATE_TITLE_RE = /[-–—] ?Alternate ([IVX]+) ?$/i;

/** A line's words before the first date in it, that date, and whether the line ends there. */
function readDatedLine(line: string) {
  const found = findClauseDate(line.slice(0, 400));
  if (found === null) return { title: '', date: null, ends: false };
  const ends = line.length - found.end <= 1;
  return { title: line.slice(0, found.start), date: found.date, ends };
}

/**
 * Read the title line: `Basic Safeguarding … (NOV 2021)`, before the clause's own words begin.
 * Its date is in brackets. A sentence that ends `as of June 12, 2024.` is no title.
 */
function readTitleLine(lines: readonly string[]): { title: string; date: ClauseDate | null } {
  for (const line of lines) {
    const { title, date, ends } = readDatedLine(line);
    // `(a) Insert the following clause:` is the prescription, not the clause.
    if (BODY_START_RE.test(line) && !/following (?:clause|provision)/i.test(line)) break;
    if (ends && line.trimEnd().endsWith(')')) return { title, date };
  }
  return { title: '', date: null };
}

/** Read the alternates a clause prints, each with its date when it has one. */
function readAlternates(lines: readonly string[]): ReadonlyMap<string, ClauseDate | null> {
  const alternates = new Map<string, ClauseDate | null>();
  for (const line of lines) {
    const { title, date, ends } = readDatedLine(line);
    // `Alternate I (APR 1984). As prescribed …`, or a full title that ends `—Alternate I (DEC 2022)`.
    const name = ALTERNATE_LINE_RE.exec(line) ?? (ends ? ALTERNATE_TITLE_RE.exec(title) : null);
    if (name === null) continue;
    const key = (name[1] ?? '').toUpperCase();
    const own = /\bAlternate [IVX]+\.? ?$/i.test(title) ? date : null;
    alternates.set(key, alternates.get(key) ?? own);
  }
  return alternates;
}

function readPrinted(row: SectionRow): PrintedClause {
  const lines = row.text.split('\n');
  const heading = row.heading.replace(/^[\d.-]+\s+/, '').replace(/\.$/, '');
  return { heading, ...readTitleLine(lines), alternates: readAlternates(lines) };
}

/** Two titles are the same when their words are: case and punctuation vary by writing system. */
function sameWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/&(?:amp;)?/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/ basic ?$/, '')
    .trim();
}

/** What a listed entry says, once the indexed heading has told where its title ends. */
interface Reading {
  readonly details: ListedDetails;
  readonly title: string;
  readonly titleFits: boolean;
  /** Every word that was neither compared nor part of the title. */
  readonly unread: readonly string[];
}

/** How many runs of words one title may be broken into. */
const MAX_TITLE_RUNS = 12;

/** Where the runs that make up an indexed name start and end; null when they do not. */
function findTitle(words: readonly string[], printed: PrintedClause): [number, number] | null {
  const names = [printed.heading, printed.title].map(sameWords).filter((name) => name !== '');
  for (let start = 0; start < Math.min(words.length, 4); start += 1) {
    for (let end = start + 1; end <= Math.min(words.length, start + MAX_TITLE_RUNS); end += 1) {
      if (names.includes(sameWords(words.slice(start, end).join(' ')))) return [start, end];
    }
  }
  return null;
}

function readTitle(listed: ListedClause, printed: PrintedClause | null): Reading {
  const { details } = listed;
  const { words, titleRuns, unread } = details;
  const found = printed === null ? null : findTitle(words, printed);
  if (found !== null) {
    const [start, end] = found;
    // `Basic` names the version that is not an alternate, in a cell of its own.
    const rest = [...words.slice(0, start), ...words.slice(end)].filter(
      (run) => run.toLowerCase() !== 'basic',
    );
    const title = words.slice(start, end).join(' ');
    return { details, title, titleFits: true, unread: [...rest, ...unread] };
  }
  // `52.204-21 applies to …`, `Under 52.204-21` and `52.204-21 Deleted` give no title.
  const [first = ''] = words;
  const prose = !listed.entry || !/^\P{Ll}.*\p{L}{3}/u.test(first) || saysChanged(first);
  const runs = prose ? 0 : Math.min(words.length, Math.max(titleRuns, 1));
  return {
    details,
    title: words.slice(0, runs).join(' '),
    titleFits: false,
    unread: [...words.slice(runs), ...unread],
  };
}

/** `Alternate I`, or `Alternate I, Alternate II`. */
function nameAlternates(details: ListedDetails): string {
  return details.alternates.map(({ name }) => `Alternate ${name}`).join(', ');
}

const MAX_NOTE_CHARS = 300;

function unreadNote(unread: readonly string[]): string[] {
  if (unread.length === 0) return [];
  const words = [...new Set(unread)].map((run) => `"${run}"`).join(', ');
  const cut = words.length > MAX_NOTE_CHARS ? `${words.slice(0, MAX_NOTE_CHARS)}… and more` : words;
  return [`words not read: ${cut}`];
}

/** What keeps a clause from being compared in full; empty when nothing does. */
function reviewNotes({ details, unread }: Reading, printed: PrintedClause): string[] {
  const notes: string[] = [];
  if (details.deviation) {
    notes.push('listed as a deviation; the CFR does not carry deviation text');
  }
  if (/^\[?reserved\]?$/i.test(printed.heading)) notes.push('the indexed section is reserved');
  if (details.date !== null && printed.date === null) {
    notes.push('no date could be read in the indexed clause');
  }
  for (const { name, date } of details.alternates) {
    const indexed = printed.alternates.get(name);
    if (indexed === undefined) notes.push(`the indexed clause prints no Alternate ${name}`);
    if (indexed === null && date !== null) {
      notes.push(`no date could be read for the indexed Alternate ${name}`);
    }
  }
  return [...notes, ...unreadNote(unread)];
}

function dateNotes(details: ListedDetails, printed: PrintedClause): string[] {
  const pairs = [
    { name: 'date', listed: details.date, indexed: printed.date },
    ...details.alternates.map(({ name, date }) => ({
      name: `Alternate ${name} date`,
      listed: date,
      indexed: printed.alternates.get(name) ?? null,
    })),
  ];
  return pairs.flatMap(({ name, listed, indexed }) =>
    listed === null || indexed === null || sameDate(listed, indexed)
      ? []
      : [`${name} listed ${formatClauseDate(listed)}, indexed ${formatClauseDate(indexed)}`],
  );
}

/** What a matching entry did not list, so nobody takes it for compared. */
function gapNotes({ details, title }: Reading): string[] {
  const { date, alternates, statute } = details;
  if (title === '' && date === null && alternates.length === 0) {
    return ['only the number was listed, so nothing else was compared'];
  }
  const undated = alternates.filter((alternate) => alternate.date === null);
  const notes = undated.map(({ name }) => `no date was listed for Alternate ${name}`);
  // `…—Alternate I (DEC 2022)`: an alternate's date can stand for the clause's.
  if (date === null && undated.length === alternates.length) notes.unshift('no date was listed');
  if (title === '') notes.unshift('no title was listed');
  if (statute) notes.push('the statute named beside it was not compared');
  return notes;
}

interface Verdict {
  readonly status: ClauseStatus;
  readonly notes: readonly string[];
}

/**
 * What the reader did not understand: a sign beside the clause, a table whose
 * columns it read by guesswork, or a layout it does not know. None of these
 * may be called a match.
 */
function unclearNotes(
  mark: string | null,
  guessed: boolean,
  header: string | null,
  unclear: readonly string[],
): string[] {
  return [
    ...(mark === null ? [] : [`what the mark "${mark}" before it means was not read`]),
    ...(guessed && header !== null
      ? [`the columns of the table were read by guesswork: ${header}`]
      : []),
    ...unclear,
  ];
}

/** The status of a clause that is in the index, and what to say about it. */
function judge(
  reading: Reading,
  printed: PrintedClause,
  mark: string | null,
  guessed: boolean,
  header: string | null,
  unclear: readonly string[],
): Verdict {
  const review = reviewNotes(reading, printed);
  const titles =
    reading.title === '' || reading.titleFits
      ? []
      : ['the listed title is not the indexed heading'];
  const dates = dateNotes(reading.details, printed);
  const notes = [...review, ...titles, ...dates];
  const unsure = unclearNotes(mark, guessed, header, unclear);
  if (review.length > 0 || unsure.length > 0) {
    return { status: 'needs a person to look', notes: [...notes, ...unsure] };
  }
  if (titles.length > 0) return { status: 'title differs', notes };
  if (dates.length > 0) {
    return { status: 'date differs', notes: [...notes, 'an older date can be intentional'] };
  }
  return { status: 'match', notes: gapNotes(reading) };
}

const NOT_FOUND_NOTE =
  `not in the indexed Title ${CLAUSE_TITLE}: it may be a local clause, or a clause since ` +
  'removed or renumbered';
const UNREADABLE_NOTE = 'looks like a clause number, but cannot be read as one';

/** Compare one list entry with the clause it names, or with nothing when there is none. */
function compareClause(listed: ListedClause, indexed: PrintedClause | null): ClauseRow {
  const printed = listed.conflict === null && listed.readable ? indexed : null;
  const reading = readTitle(listed, printed);
  const { details, title } = reading;
  const { status, notes } = verdictOn(listed, reading, printed);
  // The header of the table is shown, so that the way its columns were
  // understood is never hidden.
  const headed =
    listed.header === null || listed.guessed
      ? []
      : [`the table it came from was headed: ${listed.header}`];
  return {
    line: listed.line,
    otherLines: [],
    clause: listed.number,
    status,
    listedTitle: title || null,
    listedDate: showDate(details.date),
    alternate: nameAlternates(details) || null,
    alternateListedDate: showDates(details.alternates.map(({ date }) => date)),
    ...indexedSide(listed.number, details, printed),
    note: [...notes, ...headed].join('; ') || null,
  };
}

function verdictOn(listed: ListedClause, reading: Reading, printed: PrintedClause | null): Verdict {
  if (printed !== null) {
    return judge(reading, printed, listed.mark, listed.guessed, listed.header, listed.unclear);
  }
  const unread = unreadNote(reading.unread);
  if (listed.conflict !== null || !listed.readable) {
    const reason = listed.conflict ?? UNREADABLE_NOTE;
    return { status: 'needs a person to look', notes: [reason, ...unread] };
  }
  const deviation = reading.details.deviation ? ['listed as a deviation'] : [];
  return { status: 'not found', notes: [NOT_FOUND_NOTE, ...deviation, ...unread] };
}

function showDate(date: ClauseDate | null | undefined): string | null {
  return date === null || date === undefined ? null : formatClauseDate(date);
}

/** The dates of the alternates in the order they are named, with `-` for one without. */
function showDates(dates: readonly (ClauseDate | null | undefined)[]): string | null {
  if (dates.every((date) => date === null || date === undefined)) return null;
  return dates.map((date) => showDate(date) ?? '-').join(', ');
}

/** The columns that come from the index; all empty when the clause is not in it. */
function indexedSide(number: string, details: ListedDetails, printed: PrintedClause | null) {
  if (printed === null) {
    return { indexedHeading: null, indexedDate: null, alternateIndexedDate: null, link: null };
  }
  return {
    indexedHeading: printed.heading,
    indexedDate: showDate(printed.date),
    alternateIndexedDate: showDates(
      details.alternates.map(({ name }) => printed.alternates.get(name)),
    ),
    link: sourceUrlFor(number, 'section', CLAUSE_TITLE),
  };
}

/** True for an entry that is a number and nothing else. */
function isBare({ readable, conflict, mark, details }: ListedClause): boolean {
  const { words, alternates, unread, date, deviation, statute } = details;
  const said = words.length + alternates.length + unread.length > 0 || deviation || statute;
  return readable && !said && date === null && conflict === null && mark === null;
}

/**
 * Bring the entries that say the same into one row, and a bare number into the
 * first row of its clause that says more. A row keeps every line it stands for.
 */
function groupRows(rows: readonly ClauseRow[], bare: readonly boolean[]): ClauseRow[] {
  const keys = rows.map((row) => JSON.stringify({ ...row, line: 0 }));
  const homes = new Map<string, string>();
  const groups = new Map<string, { readonly row: ClauseRow; readonly lines: Set<number> }>();
  for (const [at, row] of rows.entries()) {
    if (bare[at] === false && !homes.has(row.clause)) homes.set(row.clause, keys[at] ?? '');
  }
  const homeOf = (at: number, clause: string) => (bare[at] ? homes.get(clause) : undefined);
  for (const [at, row] of rows.entries()) {
    const key = keys[at] ?? '';
    if (homeOf(at, row.clause) !== undefined) continue;
    const group = groups.get(key) ?? { row, lines: new Set() };
    groups.set(key, group);
    group.lines.add(row.line);
  }
  for (const [at, { clause, line }] of rows.entries()) {
    groups.get(homeOf(at, clause) ?? '')?.lines.add(line);
  }
  return [...groups.values()].map(({ row, lines }) => {
    lines.delete(row.line);
    return { ...row, otherLines: [...lines].sort((left, right) => left - right) };
  });
}

/**
 * Check a whole clause list against the index: every clause is reported, in
 * the order of the list, and every line that names one is in the report.
 */
export function checkClauses(store: Store, { clauses: listed, notRead }: ClauseList): ClauseReport {
  const indexed = new Map<string, PrintedClause | null>();
  const rows = listed.map((entry) => {
    let printed = indexed.get(entry.number);
    if (printed === undefined) {
      const row = store.getSection(entry.number, 'section', CLAUSE_TITLE);
      printed = row === null ? null : readPrinted(row);
      indexed.set(entry.number, printed);
    }
    return compareClause(entry, printed);
  });
  const clauses = groupRows(rows, listed.map(isBare));
  const count = (status: ClauseStatus): number =>
    clauses.filter((row) => row.status === status).length;
  return {
    title: CLAUSE_TITLE,
    indexDate: store.getMeta(`title.${CLAUSE_TITLE}.issue_date`),
    total: clauses.length,
    counts: {
      match: count('match'),
      'date differs': count('date differs'),
      'title differs': count('title differs'),
      'not found': count('not found'),
      'needs a person to look': count('needs a person to look'),
    },
    notice: CLAUSE_NOTICE,
    clauses,
    linesNotRead: {
      total: notRead.length,
      lines: notRead
        .slice(0, MAX_LINES_SHOWN)
        .map(({ line, text }) => ({ line, text: shorten(text) })),
    },
  };
}
