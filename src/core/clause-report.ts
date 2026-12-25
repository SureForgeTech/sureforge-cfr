import type { ListedClause } from './clause-entry.js';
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
 * is said only when every word listed for the clause was read and compared;
 * what could not be read is named, and left to a person.
 */

/** The FAR and every agency supplement to it. */
export const CLAUSE_TITLE = 48;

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
  /** The other lines that repeat this entry, or only name its number. */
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
}

export const CLAUSE_NOTICE =
  'This compares the list with the CFR text on the index date. "Date differs" is something to ' +
  'check, not an error in the solicitation: an older date or a deviation can be intentional. ' +
  '"Match" means that every word read for the clause agrees with that text.';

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

/** Read the title line: `Basic Safeguarding … (NOV 2021)`, before the clause's own words begin. */
function readTitleLine(lines: readonly string[]): { title: string; date: ClauseDate | null } {
  for (const line of lines) {
    const { title, date, ends } = readDatedLine(line);
    // `(a) Insert the following clause:` is the prescription, not the clause.
    if (BODY_START_RE.test(line) && !/following (?:clause|provision)/i.test(line)) break;
    if (ends) return { title, date };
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
  // Words around a number in a sentence (`52.204-21 applies to …`) are not a title.
  const prose = !listed.entry || !/^\P{Ll}.*\p{L}{3}/u.test(words[0] ?? '');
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

/** The status of a clause that is in the index, and what to say about it. */
function judge(
  reading: Reading,
  printed: PrintedClause,
): { readonly status: ClauseStatus; readonly notes: readonly string[] } {
  const review = reviewNotes(reading, printed);
  const titles =
    reading.title === '' || reading.titleFits
      ? []
      : ['the listed title is not the indexed heading'];
  const dates = dateNotes(reading.details, printed);
  const notes = [...review, ...titles, ...dates];
  if (review.length > 0) return { status: 'needs a person to look', notes };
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

interface Compared {
  readonly row: ClauseRow;
  /** True when the entry adds nothing to one that lists the same clause in full. */
  readonly onlyNamed: boolean;
  /** True when every word of the entry has been accounted for. */
  readonly settled: boolean;
}

/** Give a number that stands alone the line above as its title, unless an earlier entry used it. */
function withLineAbove(listed: ListedClause, earlierSettled: boolean): ListedClause {
  if (listed.above === '' || (listed.aboveShared && earlierSettled)) return listed;
  const words = [listed.above];
  return { ...listed, entry: false, details: { ...listed.details, words, titleRuns: 0 } };
}

/** Compare one list entry with the clause it names, or with nothing when there is none. */
function compareClause(
  written: ListedClause,
  indexed: PrintedClause | null,
  earlierSettled: boolean,
): Compared {
  const listed = written.mention ? written : withLineAbove(written, earlierSettled);
  const printed = listed.conflict === null && listed.readable ? indexed : null;
  const reading = readTitle(listed, printed);
  const { details, title, unread } = reading;
  const { status, notes } = verdictOn(listed, reading, printed);
  const row: ClauseRow = {
    line: listed.line,
    otherLines: [],
    clause: listed.number,
    status,
    listedTitle: title || null,
    listedDate: showDate(details.date),
    alternate: nameAlternates(details) || null,
    alternateListedDate: showDates(details.alternates.map(({ date }) => date)),
    ...indexedSide(listed.number, details, printed),
    note: notes.join('; ') || null,
  };
  return {
    row,
    onlyNamed: isOnlyNamed(listed, reading),
    settled: unread.length === 0 && (title === '' || reading.titleFits),
  };
}

/** True for a mention or a bare number: nothing in it names a version of the clause. */
function isOnlyNamed(listed: ListedClause, { details, title, unread }: Reading): boolean {
  if (listed.conflict !== null || !listed.readable) return false;
  if (details.deviation || details.alternates.length > 0) return false;
  return listed.mention || (title === '' && details.date === null && unread.length === 0);
}

function verdictOn(
  listed: ListedClause,
  reading: Reading,
  printed: PrintedClause | null,
): { readonly status: ClauseStatus; readonly notes: readonly string[] } {
  if (printed !== null) return judge(reading, printed);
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

/** One row, and the lines that say the same or only name its number. */
interface Group {
  readonly row: ClauseRow;
  readonly repeats: number[];
  readonly mentions: number[];
}

/**
 * Bring the entries that say the same into one row, and a number that is only
 * named into the first row of the entry that lists it. A row keeps every line.
 */
function groupRows(compared: readonly Compared[]): ClauseRow[] {
  const listing = new Map<string, number>();
  for (const [at, { row, onlyNamed }] of compared.entries()) {
    if (!onlyNamed && !listing.has(row.clause)) listing.set(row.clause, at);
  }
  const groups = compared.map(({ row }): Group => ({ row, repeats: [], mentions: [] }));
  const first = new Map<string, number>();
  const kept = groups.filter(({ row }, at) => {
    const home = listing.get(row.clause) ?? at;
    if (compared[at]?.onlyNamed === true && !listing.has(row.clause)) listing.set(row.clause, at);
    if (compared[at]?.onlyNamed === true && home !== at) {
      groups[home]?.mentions.push(row.line);
      return false;
    }
    const key = JSON.stringify({ ...row, line: 0 });
    const same = first.get(key);
    if (same === undefined) first.set(key, at);
    else groups[same]?.repeats.push(row.line);
    return same === undefined;
  });
  return kept.map(finishRow);
}

function finishRow({ row, repeats, mentions }: Group): ClauseRow {
  if (repeats.length + mentions.length === 0) return row;
  const others = new Set([...repeats, ...mentions]);
  others.delete(row.line);
  const otherLines = [...others].sort((left, right) => left - right);
  if (mentions.length === 0) return { ...row, otherLines };
  const note = 'its number is also named elsewhere, where the words around it were not compared';
  return { ...row, otherLines, note: row.note === null ? note : `${row.note}; ${note}` };
}

/**
 * Check a whole clause list against the index: every clause is reported, in
 * the order of the list, and every line that names one is in the report.
 */
export function checkClauses(store: Store, listed: readonly ListedClause[]): ClauseReport {
  const indexed = new Map<string, PrintedClause | null>();
  let settled = true;
  const compared = listed.map((entry) => {
    let printed = indexed.get(entry.number);
    if (printed === undefined) {
      const row = store.getSection(entry.number, 'section', CLAUSE_TITLE);
      printed = row === null ? null : readPrinted(row);
      indexed.set(entry.number, printed);
    }
    const result = compareClause(entry, printed, settled);
    settled = result.settled;
    return result;
  });
  const clauses = groupRows(compared);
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
  };
}
