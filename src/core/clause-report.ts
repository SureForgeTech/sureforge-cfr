import {
  findClauseDate,
  formatClauseDate,
  type ClauseDate,
  type ListedClause,
  type ListedDetails,
} from './clause-list.js';
import type { SectionRow, Store } from './store.js';
import { sourceUrlFor } from './urls.js';

/**
 * Compare a listed clause with the clause the local index holds.
 *
 * The index carries the current CFR text and nothing else, so a difference is
 * something to check and never a verdict: a solicitation may be right to
 * carry an older date, a deviation or a local clause.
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
  /** Why the status is not `match`, or what could not be compared. */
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
  'check, not an error in the solicitation: an older date or a deviation can be intentional.';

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
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/ basic ?$/, '')
    .trim();
}

function sameDate(left: ClauseDate, right: ClauseDate): boolean {
  return left.year === right.year && left.month === right.month;
}

/** The reading of a listed entry that fits the indexed clause, and whether its title does. */
function chooseReading(
  listed: ListedClause,
  printed: PrintedClause,
): { readonly details: ListedDetails; readonly titleFits: boolean } {
  const names = [printed.heading, printed.title].map(sameWords).filter((name) => name !== '');
  const fits = listed.readings.filter(({ title }) => names.includes(sameWords(title)));
  const best = fits.find(({ date }) => date !== null) ?? fits[0];
  if (best !== undefined) return { details: best, titleFits: true };
  const details =
    listed.readings.find(({ date }) => date !== null) ?? (listed.readings[0] as ListedDetails);
  // Prose after a number (`52.204-21 applies to …`) is not a title to compare.
  const prose = details.date === null && (!listed.entry || /^[a-z]/.test(details.title));
  return { details: prose ? { ...details, title: '' } : details, titleFits: prose };
}

/** What keeps a clause from being compared at all; empty when nothing does. */
function reviewNotes(details: ListedDetails, printed: PrintedClause): string[] {
  const notes: string[] = [];
  if (details.deviation) {
    notes.push('listed as a deviation; the CFR does not carry deviation text');
  }
  if (/^\[?reserved\]?$/i.test(printed.heading)) notes.push('the indexed section is reserved');
  if (details.alternate !== null && !printed.alternates.has(details.alternate)) {
    notes.push(`the indexed clause prints no Alternate ${details.alternate}`);
  }
  if (details.date !== null && printed.date === null) {
    notes.push('no date could be read in the indexed clause');
  }
  const alternateDate = printed.alternates.get(details.alternate ?? '');
  if (details.alternateDate !== null && alternateDate === null) {
    notes.push('no date could be read for the indexed alternate');
  }
  return notes;
}

function dateNotes(details: ListedDetails, printed: PrintedClause): string[] {
  const pairs = [
    ['', details.date, printed.date],
    ['alternate ', details.alternateDate, printed.alternates.get(details.alternate ?? '')],
  ] as const;
  return pairs.flatMap(([name, listed, indexed]) =>
    listed === null || indexed === null || indexed === undefined || sameDate(listed, indexed)
      ? []
      : [`${name}date listed ${formatClauseDate(listed)}, indexed ${formatClauseDate(indexed)}`],
  );
}

/** The status of a clause that is in the index, and what to say about it. */
function judge(
  details: ListedDetails,
  titleFits: boolean,
  printed: PrintedClause,
): { readonly status: ClauseStatus; readonly notes: readonly string[] } {
  const review = reviewNotes(details, printed);
  const titles =
    details.title === '' || titleFits ? [] : ['the listed title is not the indexed heading'];
  const dates = dateNotes(details, printed);
  const notes = [...review, ...titles, ...dates];
  if (review.length > 0) return { status: 'needs a person to look', notes };
  if (titles.length > 0) return { status: 'title differs', notes };
  if (dates.length > 0) {
    return { status: 'date differs', notes: [...notes, 'an older date can be intentional'] };
  }
  return {
    status: 'match',
    notes: isNumberOnly(details)
      ? ['only the number was listed, so nothing else was compared']
      : [],
  };
}

function isNumberOnly({ title, date, alternate }: ListedDetails): boolean {
  return title === '' && date === null && alternate === null;
}

const NOT_FOUND_NOTE =
  `not in the indexed Title ${CLAUSE_TITLE}: it may be a local clause, or a clause since ` +
  'removed or renumbered';

/** Compare one list entry with the clause it names, or with nothing when there is none. */
function compareClause(
  listed: ListedClause,
  printed: PrintedClause | null,
): { readonly row: ClauseRow; readonly numberOnly: boolean } {
  const { details, titleFits } =
    printed === null
      ? { details: listed.readings[0] as ListedDetails, titleFits: false }
      : chooseReading(listed, printed);
  const verdict =
    printed === null
      ? { status: 'not found' as const, notes: [NOT_FOUND_NOTE] }
      : judge(details, titleFits, printed);
  const { status, notes } =
    listed.conflict === null
      ? verdict
      : { status: 'needs a person to look' as const, notes: [listed.conflict] };
  const row: ClauseRow = {
    line: listed.line,
    clause: listed.number,
    status,
    listedTitle: details.title || null,
    listedDate: showDate(details.date),
    alternate: details.alternate && `Alternate ${details.alternate}`,
    alternateListedDate: showDate(details.alternateDate),
    ...indexedSide(listed.number, details.alternate, printed),
    note: notes.join('; ') || null,
  };
  return { row, numberOnly: isNumberOnly(details) };
}

function showDate(date: ClauseDate | null | undefined): string | null {
  return date === null || date === undefined ? null : formatClauseDate(date);
}

/** The columns that come from the index; all empty when the clause is not in it. */
function indexedSide(number: string, alternate: string | null, printed: PrintedClause | null) {
  if (printed === null) {
    return { indexedHeading: null, indexedDate: null, alternateIndexedDate: null, link: null };
  }
  return {
    indexedHeading: printed.heading,
    indexedDate: showDate(printed.date),
    alternateIndexedDate: showDate(printed.alternates.get(alternate ?? '')),
    link: sourceUrlFor(number, 'section', CLAUSE_TITLE),
  };
}

/**
 * Check a whole clause list against the index: every clause is reported, in
 * the order of the list. An entry that repeats an earlier one word for word
 * is reported once, and so is a bare number whose clause is listed elsewhere.
 */
export function checkClauses(store: Store, listed: readonly ListedClause[]): ClauseReport {
  const indexed = new Map<string, PrintedClause | null>();
  const compared = listed.map((entry) => {
    let printed = indexed.get(entry.number);
    if (printed === undefined) {
      const row = store.getSection(entry.number, 'section', CLAUSE_TITLE);
      printed = row === null ? null : readPrinted(row);
      indexed.set(entry.number, printed);
    }
    return compareClause(entry, entry.conflict === null ? printed : null);
  });
  const described = new Set(
    compared.filter((entry) => !entry.numberOnly).map((entry) => entry.row.clause),
  );
  const rows = new Map<string, ClauseRow>();
  for (const { row, numberOnly } of compared) {
    if (numberOnly && described.has(row.clause)) continue;
    const key = JSON.stringify({ ...row, line: 0 });
    if (!rows.has(key)) rows.set(key, row);
  }
  const clauses = [...rows.values()];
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
