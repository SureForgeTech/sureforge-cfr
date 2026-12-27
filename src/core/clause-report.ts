import { formatClauseDate, readPrintedDate, type ClauseDate } from './clause-pattern.js';
import type { ClauseList, ClauseStatus, ListedClause } from './clause-list.js';
import type { SectionRow, Store } from './store.js';
import { sourceUrlFor } from './urls.js';

/**
 * Check a listed clause against the clause the local index holds.
 *
 * The index carries the current CFR text and nothing else, so a difference is
 * something to check and never a verdict. A clause is called `same_as_index`
 * only when its whole line says so; a date or a title that differs is said in
 * its own words; and every other clause goes to a person, with the whole line
 * quoted.
 */

/** The FAR and every agency supplement to it. */
export const CLAUSE_TITLE = 48;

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
  'date differs': 'the listed date and the indexed date differ: something to check, not an error',
  'title differs': 'the listed title and the indexed title differ',
  'not found': 'the number is not in the index',
  'needs a person to look': 'a person has to look at it',
};

export interface ClauseRow {
  readonly line: number;
  /** The other lines that say exactly the same. */
  readonly otherLines: readonly number[];
  readonly clause: string;
  readonly status: ClauseStatus;
  /** The line or row as it was written, word for word. */
  readonly text: string;
  /** The list mark of the line, or an empty string when it has none. */
  readonly mark: string;
  /** The name of the regulation the line gave, or an empty string. */
  readonly regulation: string;
  /** The title as the line wrote it. */
  readonly listedTitle: string | null;
  /** The date as the line wrote it. */
  readonly listedDate: string | null;
  readonly indexedTitle: string | null;
  readonly indexedDate: string | null;
  /** The alternate the line names, when it names one. */
  readonly alternate: string | null;
  readonly link: string | null;
  /** Why a person has to look at it, when a person has to. */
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

/** A line of the list that holds no clause. */
export interface UnreadLine {
  readonly line: number;
  readonly text: string;
}

/** How many of the lines that were not read a report shows. */
const MAX_LINES_SHOWN = 100;

export const CLAUSE_NOTICE =
  'This compares numbers, titles and dates. It does not say whether a clause applies to you, ' +
  'or whether the document changes it. The tool prefers to ask a person: a clause is called ' +
  'the same as the index only when its whole line says so.';

/**
 * The index's own record of a clause: the heading it has, and the date it
 * prints. A clause the index does not hold has no record.
 */
function readRecord(row: SectionRow): {
  readonly title: string;
  readonly date: ClauseDate | null;
} {
  const heading = row.heading.replace(/^[\d.-]+\s+/, '').replace(/\.$/, '');
  return { title: heading, date: readPrintedDate(row.text) };
}

/** The index the reader reads from: the local store. */
export function storeIndex(store: Store): {
  record(number: string): { number: string; title: string; date: ClauseDate | null } | null;
} {
  const known = new Map<
    string,
    { number: string; title: string; date: ClauseDate | null } | null
  >();
  return {
    record(number: string) {
      const held = known.get(number);
      if (held !== undefined) return held;
      const row = store.getSection(number, 'section', CLAUSE_TITLE);
      const record = row === null ? null : { number, ...readRecord(row) };
      known.set(number, record);
      return record;
    },
  };
}

/**
 * Check a whole clause list against the index: every clause is reported, in
 * the order of the list, and every line that names one is in the report.
 */
export function checkClauses(listed: ClauseList, indexDate: string | null): ClauseReport {
  const clauses = fold(listed.clauses);
  const count = (status: ClauseStatus): number =>
    clauses.filter((row) => row.status === status).length;
  return {
    notice: CLAUSE_NOTICE,
    title: CLAUSE_TITLE,
    indexDate,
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
      total: listed.notRead.length,
      lines: listed.notRead.slice(0, MAX_LINES_SHOWN),
    },
  };
}

/**
 * Bring the entries that say exactly the same into one row. An entry that a
 * person has to look at is never folded into another one.
 */
function fold(listed: readonly ListedClause[]): ClauseRow[] {
  const built: { readonly row: ClauseRow; readonly lines: number[] }[] = [];
  const homes = new Map<string, number>();
  for (const entry of listed) {
    const key = `${entry.status}\u0000${entry.text}`;
    const home = entry.status === 'same_as_index' ? homes.get(key) : undefined;
    if (home === undefined) {
      if (entry.status === 'same_as_index') homes.set(key, built.length);
      built.push({ row: rowOf(entry), lines: [] });
      continue;
    }
    built[home]?.lines.push(entry.line);
  }
  return built.map(({ row, lines }) => ({ ...row, otherLines: lines }));
}

/** One row of the report, out of one entry of the list. */
function rowOf(entry: ListedClause): ClauseRow {
  return {
    line: entry.line,
    otherLines: [],
    clause: entry.number,
    status: entry.status,
    text: entry.text,
    mark: entry.mark,
    regulation: entry.regulation,
    listedTitle: entry.listedTitle,
    listedDate: entry.listedDate === null ? null : formatClauseDate(entry.listedDate),
    indexedTitle: entry.indexedTitle,
    indexedDate: entry.indexedDate === null ? null : formatClauseDate(entry.indexedDate),
    alternate: entry.alternate,
    link: entry.readable ? sourceUrlFor(entry.number, 'section', CLAUSE_TITLE) : null,
    note: entry.note,
  };
}
