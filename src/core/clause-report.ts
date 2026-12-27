import { shorten, type ListedClause, type UnreadLine } from './clause-entry.js';
import { type ClauseList } from './clause-list.js';
import { findClauseDate, formatClauseDate, sameDate, type ClauseDate } from './clause-words.js';
import type { SectionRow, Store } from './store.js';
import { sourceUrlFor } from './urls.js';

/**
 * Compare a listed clause with the clause the local index holds.
 *
 * The index carries the current CFR text and nothing else, so a difference is
 * something to check and never a verdict: a solicitation may be right to
 * carry an older date, a deviation or a local clause. In the same way,
 * `same_as_index` is said only when the number, the title and the date of the
 * clause are all the same as the ones the index holds; what was not read is
 * quoted, and left to a person.
 */

/** The FAR and every agency supplement to it. */
export const CLAUSE_TITLE = 48;

export type ClauseStatus =
  'same_as_index' | 'date differs' | 'title differs' | 'not found' | 'needs a person to look';

/** The statuses in the order a report counts them. */
export const CLAUSE_STATUSES: readonly ClauseStatus[] = [
  'same_as_index',
  'date differs',
  'title differs',
  'not found',
  'needs a person to look',
];

/** What each status says, and says only what was compared. */
export const CLAUSE_STATUS_TEXT: Readonly<Record<ClauseStatus, string>> = {
  same_as_index: 'same number, title and date as the index',
  'date differs': 'the date differs from the index',
  'title differs': 'the title differs from the index',
  'not found': 'not in the index',
  'needs a person to look': 'a person has to look at it',
};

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
  readonly link: string | null;
  /** Why the status is not `same_as_index`, what was not read, or what was not listed. */
  readonly note: string | null;
}

export interface ClauseReport {
  /** What the report does and does not say. It is at the top, and it is said once. */
  readonly notice: string;
  readonly title: number;
  /** The eCFR issue date of the indexed text. */
  readonly indexDate: string | null;
  readonly total: number;
  readonly counts: Readonly<Record<ClauseStatus, number>>;
  readonly clauses: readonly ClauseRow[];
  /** The lines that were not read. */
  readonly linesNotRead: {
    readonly total: number;
    /** The first of them; `total` counts them all. */
    readonly lines: readonly UnreadLine[];
  };
}

/** How many of the lines that were not read a report shows. */
const MAX_LINES_SHOWN = 100;

export const CLAUSE_NOTICE =
  'This compares numbers, titles and dates. It does not say whether a clause applies to you, ' +
  'or whether the document changes it.';

/** What the indexed clause prints about itself. */
interface PrintedClause {
  readonly heading: string;
  readonly title: string;
  readonly date: ClauseDate | null;
}

/** Where a clause's own words begin, so its title and date are behind us. */
const BODY_START_RE = /^(?:\((?:a|1|i|End of)\b|Alternate\b)/i;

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

function readPrinted(row: SectionRow): PrintedClause {
  const lines = row.text.split('\n');
  const heading = row.heading.replace(/^[\d.-]+\s+/, '').replace(/\.$/, '');
  return { heading, ...readTitleLine(lines) };
}

/** Two titles are the same when their words are: case and punctuation vary by writing system. */
function sameShape(text: string): string {
  return text
    .toLowerCase()
    .replace(/&(?:amp;)?/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** The listed title is the indexed one when it is the heading, or the title the clause prints. */
function sameTitle(text: string, printed: PrintedClause): boolean {
  const names = [printed.heading, printed.title].map(sameShape).filter((name) => name !== '');
  return names.includes(sameShape(text));
}

interface Verdict {
  readonly status: ClauseStatus;
  readonly notes: readonly string[];
}

/** The lines of the block that the reader did not understand, quoted. */
function unreadNote(items: readonly UnreadLine[]): string {
  const shown = items
    .slice(0, 3)
    .map(({ line, text }) => `line ${line}: "${text}"`)
    .join('; ');
  const more = items.length - 3;
  return `not read: ${shown}${more > 0 ? ` and ${more} more line(s)` : ''}`;
}

/**
 * The status of a clause that is in the index, and what to say about it.
 *
 * A clause is called `same_as_index` only when its number, its title and its
 * date are all the same as the ones the index holds. What the list did not
 * say, or what the reader did not understand, is left to a person.
 */
function judge(listed: ListedClause, printed: PrintedClause): Verdict {
  const unsure: string[] = [];
  if (listed.unclear.length > 0) unsure.push(unreadNote(listed.unclear));
  if (listed.title === '') unsure.push('no title was listed');
  if (listed.date === null) unsure.push('no date was listed');
  else if (printed.date === null) unsure.push('no date could be read in the indexed clause');
  if (/^\[?reserved\]?$/i.test(printed.heading)) unsure.push('the indexed section is reserved');
  const titleDiffers = listed.title !== '' && !sameTitle(listed.title, printed);
  const dateDiffers =
    listed.date !== null && printed.date !== null && !sameDate(listed.date, printed.date);
  const notes: string[] = [];
  if (titleDiffers) notes.push('the listed title is not the indexed heading');
  if (dateDiffers) {
    notes.push(
      `date listed ${formatClauseDate(listed.date as ClauseDate)}, indexed ${formatClauseDate(
        printed.date as ClauseDate,
      )}`,
    );
  }
  if (unsure.length > 0) return { status: 'needs a person to look', notes: [...unsure, ...notes] };
  if (titleDiffers) return { status: 'title differs', notes };
  if (dateDiffers) {
    return { status: 'date differs', notes: [...notes, 'an older date can be intentional'] };
  }
  return { status: 'same_as_index', notes: [] };
}

const NOT_FOUND_NOTE =
  `not in the indexed Title ${CLAUSE_TITLE}: it may be a local clause, or a clause since ` +
  'removed or renumbered';
const UNREADABLE_NOTE = 'looks like a clause number, but cannot be read as one';

/** Compare one list entry with the clause it names, or with nothing when there is none. */
function compareClause(listed: ListedClause, indexed: PrintedClause | null): ClauseRow {
  const printed = listed.conflict === null && listed.readable ? indexed : null;
  const { status, notes } = printed === null ? verdictOnMissing(listed) : judge(listed, printed);
  // The header of the table is shown, so that the way its columns were
  // understood is never hidden.
  const headed =
    listed.header === null ? [] : [`the table it came from was headed: ${listed.header}`];
  return {
    line: listed.line,
    otherLines: [],
    clause: listed.number,
    status,
    listedTitle: listed.title === '' ? null : listed.title,
    listedDate: listed.date === null ? null : formatClauseDate(listed.date),
    indexedHeading: printed?.heading ?? null,
    indexedDate: printed?.date === null || printed === null ? null : formatClauseDate(printed.date),
    link: printed === null ? null : sourceUrlFor(listed.number, 'section', CLAUSE_TITLE),
    note: [...notes, ...headed].join('; ') || null,
  };
}

/** A clause that is not in the index, or that cannot be read as a clause number. */
function verdictOnMissing(listed: ListedClause): Verdict {
  // What was left over is shown next to the clause, so that no word of the
  // list is lost.
  const unsure = listed.unclear.length > 0 ? [unreadNote(listed.unclear)] : [];
  if (listed.conflict !== null || !listed.readable) {
    return {
      status: 'needs a person to look',
      notes: [listed.conflict ?? UNREADABLE_NOTE, ...unsure],
    };
  }
  return { status: 'not found', notes: [NOT_FOUND_NOTE, ...unsure] };
}

/** True for an entry that is a number and nothing else. */
function isBare({ readable, conflict, title, date }: ListedClause): boolean {
  return readable && title === '' && date === null && conflict === null;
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
    notice: CLAUSE_NOTICE,
    title: CLAUSE_TITLE,
    indexDate: store.getMeta(`title.${CLAUSE_TITLE}.issue_date`),
    total: clauses.length,
    counts: {
      same_as_index: count('same_as_index'),
      'date differs': count('date differs'),
      'title differs': count('title differs'),
      'not found': count('not found'),
      'needs a person to look': count('needs a person to look'),
    },
    clauses,
    linesNotRead: {
      total: notRead.length,
      lines: notRead
        .slice(0, MAX_LINES_SHOWN)
        .map(({ line, text }) => ({ line, text: shorten(text) })),
    },
  };
}
