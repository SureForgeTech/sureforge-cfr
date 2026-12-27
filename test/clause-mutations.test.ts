import { describe, expect, it } from 'vitest';
import { parseClauseCsv, parseClauseText } from '../src/core/clause-list.js';
import type { ClauseIndex, ListedClause } from '../src/core/clause-list.js';

/**
 * A line that is one character away from a line the index holds is not a line
 * the index holds. The check is written out here, in the test, from the rule in
 * docs/SPEC.md §3; the reader is not asked.
 *
 * The parts the tool shows must also put the line back together: the mark, the
 * name of the regulation, the number, the title and the date rebuild the
 * original line, except for the spaces and the punctuation of the layout.
 */

const NUMBER = '52.204-21';
const TITLE = 'Basic Safeguarding of Covered Contractor Information Systems';

const record = {
  number: NUMBER,
  title: TITLE,
  date: { month: 11, year: 2021 },
};
const index: ClauseIndex = {
  record: (number: string) => (number === NUMBER ? record : null),
};

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * The parts of a clause line, written out again here from the rule in
 * docs/SPEC.md §3: optional spaces, one list mark, the name of the regulation,
 * the number, spaces, the title, spaces, the date in brackets, optional
 * spaces, and nothing else.
 */
const LINE_PARTS_RE =
  /^ *(?:([-*]|[0-9][0-9][0-9][.)]|[0-9][0-9][.)]|[0-9][.)]) )?(?:(FAR|DFARS) )?(\d{1,3}\.\d{2,4}(?:-\d{1,5}|)) +(.+) +\( *((?:january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)) *\.? +((?:19|20)\d{2}) *\) *$/i;

interface Parts {
  readonly mark: string;
  readonly regulation: string;
  readonly number: string;
  readonly title: string;
  readonly date: string;
}

/** The parts of a line, written out again here. */
function splitInTest(line: string): Parts | null {
  const match = LINE_PARTS_RE.exec(line);
  if (match === null) return null;
  const month = MONTHS.indexOf((match[5] ?? '').slice(0, 3).toLowerCase()) + 1;
  if (month === 0) return null;
  return {
    mark: match[1] ?? '',
    regulation: (match[2] ?? '').toUpperCase(),
    number: match[3] ?? '',
    title: match[4] ?? '',
    date: `${(MONTHS[month - 1] ?? '').toUpperCase()} ${match[6] ?? ''}`,
  };
}

/** The title as plain strings, written out again here. */
function sameTitle(listed: string, indexed: string): boolean {
  const plain = (text: string): string =>
    text.replace(/ +/g, ' ').trim().replace(/\.$/, '').trim().toLowerCase();
  return plain(listed) === plain(indexed);
}

/**
 * The plain line the index holds, written out again here from the rule in
 * docs/SPEC.md §3.
 */
function allowedLine(line: string): boolean {
  const parts = splitInTest(line);
  if (parts === null) return false;
  if (parts.number !== NUMBER) return false;
  if (!sameTitle(parts.title, TITLE)) return false;
  return parts.date === 'NOV 2021';
}

/** The cells of a Markdown row, written out again here. */
function tableCells(row: string): readonly string[] {
  const cells = row.split('|').map((cell) => cell.trim());
  if (cells[0] === '' && cells.length > 1) {
    return cells[cells.length - 1] === '' ? cells.slice(1, -1) : cells.slice(1);
  }
  return cells;
}

function csvCells(row: string): readonly string[] {
  return row.split(',').map((cell) => cell.trim());
}

const NUMBER_CELL_RE = /^\d{1,3}\.\d{2,4}(?:-\d{1,5}|)$/;

/** The date of a cell of a date column, written out again here. */
function dateCellValue(cell: string): string | null {
  const trimmed = cell.trim();
  const bare =
    trimmed.startsWith('(') && trimmed.endsWith(')') ? trimmed.slice(1, -1).trim() : trimmed;
  const match =
    /^ *((?:january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)) *\.? +((?:19|20)\d{2}) *$/i.exec(
      bare,
    );
  if (match === null) return null;
  return `${(match[1] ?? '').slice(0, 3).toUpperCase()} ${match[2] ?? ''}`;
}

/** A row of a table, written out again here from the rule in the SPEC. */
function tableAllowed(row: string): boolean {
  const cells = tableCells(row);
  if (cells.length !== 3) return false;
  if (NUMBER_CELL_RE.test(cells[0] ?? '') === false) return false;
  if (sameTitle(cells[1] ?? '', TITLE) === false) return false;
  return dateCellValue(cells[2] ?? '') === 'NOV 2021';
}

/** A row of a CSV file, written out again here from the rule in the SPEC. */
function csvAllowed(row: string): boolean {
  const cells = csvCells(row);
  if (cells.length !== 3) return false;
  if (NUMBER_CELL_RE.test(cells[0] ?? '') === false) return false;
  if (sameTitle(cells[1] ?? '', TITLE) === false) return false;
  return dateCellValue(cells[2] ?? '') === 'NOV 2021';
}

/**
 * The text without the spaces, the punctuation of the layout and the one full
 * stop the rules allow at the end of a title or after a month.
 */
function squash(text: string): string {
  return text.replace(/[\s().]/g, '');
}

/** A random number generator with a fixed seed, so that the run is the same every time. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CHARACTERS = ['x', ' ', '.', '|', ',', '(', ')', '-', '*', '1', 'A', '\t', '…'];
const WORDS = ['DELETED', 'with', 'and', 'by reference', 'Alt I', 'X', 'TBD', 'NOV 2020', 'FIR'];
const PAYLOADS = [...CHARACTERS, ...WORDS];

const LINE = `${NUMBER} ${TITLE} (NOV 2021)`;
const TABLE_ROW = `| ${NUMBER} | ${TITLE} | NOV 2021 |`;
const CSV_ROW = `${NUMBER},${TITLE},NOV 2021`;

/** The line with one character or word changed, deleted or put in. */
function mutate(text: string, kind: number, at: number, payload: string): string {
  if (kind === 0) return `${text.slice(0, at)}${payload}${text.slice(at)}`;
  if (kind === 1) return `${text.slice(0, at)}${text.slice(at + payload.length)}`;
  return `${text.slice(0, at)}${payload}${text.slice(at + payload.length)}`;
}

/** The date the tool shows, as the FAR prints it. */
function shownDate(clause: ListedClause): string {
  const date = clause.listedDate;
  return `${(MONTHS[(date?.month ?? 1) - 1] ?? '').toUpperCase()} ${date?.year ?? 0}`;
}

/** The parts the tool shows: the number, the title and the date. */
function shownParts(
  clause: ListedClause,
): { readonly number: string; readonly title: string; readonly date: string } | null {
  if (clause.listedTitle === null || clause.listedDate === null) return null;
  return {
    number: [clause.regulation, clause.number].filter((part) => part !== '').join(' '),
    title: clause.listedTitle,
    date: shownDate(clause),
  };
}

const LAYOUTS = [
  {
    name: 'a plain line',
    valid: LINE,
    list: (row: string) => row,
    read: (list: string) => parseClauseText(list, index),
    allowed: (row: string) => allowedLine(row),
    compare: (row: string, clause: ListedClause): readonly (readonly [string, string])[] | null => {
      const parts = shownParts(clause);
      if (parts === null) return null;
      const shown = [clause.mark, parts.number, parts.title, `(${parts.date})`]
        .filter((part) => part !== '')
        .join(' ');
      return [[row, shown]];
    },
  },
  {
    name: 'a table row',
    valid: TABLE_ROW,
    list: (row: string) => `| Clause | Title | Date |\n${row}`,
    read: (list: string) => parseClauseText(list, index),
    allowed: (row: string) => tableAllowed(row),
    compare: (row: string, clause: ListedClause): readonly (readonly [string, string])[] | null => {
      const parts = shownParts(clause);
      if (parts === null) return null;
      const cells = tableCells(row);
      if (cells.length !== 3) return null;
      return [
        [cells[0] ?? '', parts.number],
        [cells[1] ?? '', parts.title],
        [cells[2] ?? '', parts.date],
      ];
    },
  },
  {
    name: 'a CSV row',
    valid: CSV_ROW,
    list: (row: string) => `Clause,Title,Date\n${row}`,
    read: (list: string) => parseClauseCsv(list, index),
    allowed: (row: string) => csvAllowed(row),
    compare: (row: string, clause: ListedClause): readonly (readonly [string, string])[] | null => {
      const parts = shownParts(clause);
      if (parts === null) return null;
      const cells = csvCells(row);
      if (cells.length !== 3) return null;
      return [
        [cells[0] ?? '', parts.number],
        [cells[1] ?? '', parts.title],
        [cells[2] ?? '', parts.date],
      ];
    },
  },
] as const;

describe('one character away from the clause the index holds', () => {
  for (const layout of LAYOUTS) {
    it(`reads ${layout.name} that is the clause the index holds`, () => {
      const { clauses } = layout.read(layout.list(layout.valid));
      expect(clauses).toHaveLength(1);
      expect(clauses[0]?.status).toBe('same_as_index');
      expect(layout.allowed(layout.valid)).toBe(true);
    });
  }

  it('never calls a line that is one character away the same as the index', () => {
    const next = random(20261227);
    let cases = 0;
    for (const layout of LAYOUTS) {
      const row = layout.valid;
      for (let at = 0; at <= row.length; at += 1) {
        for (let kind = 0; kind < 3; kind += 1) {
          for (let pick = 0; pick < 30; pick += 1) {
            const payload = PAYLOADS[Math.floor(next() * PAYLOADS.length)] ?? 'x';
            const changed = mutate(row, kind, at, payload);
            if (changed === row) continue;
            cases += 1;
            const { clauses } = layout.read(layout.list(changed));
            const status = clauses[0]?.status;
            if (status === 'same_as_index') {
              expect(layout.allowed(changed)).toBe(true);
            }
          }
        }
      }
    }
    expect(cases).toBeGreaterThanOrEqual(20_000);
  });

  it('puts every changed line back together from the parts the tool shows', () => {
    const next = random(20261227);
    let checked = 0;
    for (const layout of LAYOUTS) {
      const row = layout.valid;
      for (let at = 0; at <= row.length; at += 1) {
        for (let kind = 0; kind < 3; kind += 1) {
          for (let pick = 0; pick < 30; pick += 1) {
            const payload = PAYLOADS[Math.floor(next() * PAYLOADS.length)] ?? 'x';
            const changed = mutate(row, kind, at, payload);
            if (changed === row) continue;
            const { clauses } = layout.read(layout.list(changed));
            const clause = clauses[0];
            if (clause === undefined) continue;
            const pairs = layout.compare(changed, clause);
            if (pairs === null) continue;
            checked += 1;
            for (const [expected, shown] of pairs) {
              expect(squash(shown)).toBe(squash(expected));
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThanOrEqual(1_000);
  });
});

/**
 * The rows the reader may not judge as the clause the index holds.
 *
 * A header that names the same column twice, a cell in the wrong column, a
 * cell more or less than the header names, a table that takes the header of
 * another table, an escaped pipe, and a quoted cell of a CSV file with a
 * comma and a line break in it. The rule is the same as the one above: a
 * row may be called `same_as_index` only when it still is the clause the
 * index holds.
 */
const MUST_NOT_MATCH = [
  {
    name: 'a header that names the title twice',
    status: 'needs a person to look',
    row: `| ${NUMBER} | DELETED | ${TITLE} | NOV 2021 |`,
    list: (row: string) => `| Clause | Title | Title | Date |\n${row}`,
    read: (list: string) => parseClauseText(list, index),
    line: 2,
    allowed: (row: string) => tableAllowed(row),
  },
  {
    name: 'a header that names the date twice',
    status: 'needs a person to look',
    row: `| ${NUMBER} | ${TITLE} | TBD | NOV 2021 |`,
    list: (row: string) => `| Clause | Title | Date | Date |\n${row}`,
    read: (list: string) => parseClauseText(list, index),
    line: 2,
    allowed: (row: string) => tableAllowed(row),
  },
  {
    name: 'cells in the wrong columns',
    status: 'needs a person to look',
    row: `| ${TITLE} | ${NUMBER} | NOV 2021 |`,
    list: (row: string) => `| Clause | Title | Date |\n${row}`,
    read: (list: string) => parseClauseText(list, index),
    line: 2,
    allowed: (row: string) => tableAllowed(row),
  },
  {
    name: 'a cell more than the header names',
    status: 'needs a person to look',
    row: `| ${NUMBER} | ${TITLE} | NOV 2021 | extra |`,
    list: (row: string) => `| Clause | Title | Date |\n${row}`,
    read: (list: string) => parseClauseText(list, index),
    line: 2,
    allowed: (row: string) => tableAllowed(row),
  },
  {
    name: 'a cell less than the header names',
    status: 'needs a person to look',
    row: `| ${NUMBER} | ${TITLE} |  |`,
    list: (row: string) => `| Clause | Title | Date |\n${row}`,
    read: (list: string) => parseClauseText(list, index),
    line: 2,
    allowed: (row: string) => tableAllowed(row),
  },
  {
    name: 'a second table with another header',
    status: 'needs a person to look',
    row: `| 52.204-22 | Another Title | NOV 2021 |`,
    list: (row: string) =>
      `| Clause | Title | Date |\n| --- | --- | --- |\n| ${NUMBER} | ${TITLE} | NOV 2021 |\n\n` +
      `| Clause | Local change | Date |\n| --- | --- | --- |\n${row}`,
    read: (list: string) => parseClauseText(list, index),
    line: 7,
    allowed: (row: string) => tableAllowed(row),
  },
  {
    name: 'a table that stands right after another one',
    status: 'needs a person to look',
    row: `| 52.204-22 | Another Title | NOV 2021 |`,
    list: (row: string) =>
      `| Clause | Title | Date |\n| --- | --- | --- |\n| ${NUMBER} | ${TITLE} | NOV 2021 |\n` +
      `| Clause | Local change | Date |\n${row}`,
    read: (list: string) => parseClauseText(list, index),
    line: 5,
    allowed: (row: string) => tableAllowed(row),
  },
  {
    name: 'a cell with an escaped pipe',
    status: 'needs a person to look',
    row: `| ${NUMBER} | A \\| B | NOV 2021 |`,
    list: (row: string) => `| Clause | Title | Date |\n${row}`,
    read: (list: string) => parseClauseText(list, index),
    line: 2,
    allowed: (row: string) => tableAllowed(row),
  },
  {
    name: 'a CSV cell with a comma in it',
    status: 'title differs',
    row: `${NUMBER},"Example, Title",NOV 2021`,
    list: (row: string) => `Clause,Title,Date\n${row}`,
    read: (list: string) => parseClauseCsv(list, index),
    line: 2,
    allowed: (row: string) => csvAllowed(row),
  },
  {
    name: 'a CSV cell with a line break in it',
    status: 'title differs',
    row: `${NUMBER},"Example\nTitle",NOV 2021`,
    list: (row: string) => `Clause,Title,Date\n${row}`,
    read: (list: string) => parseClauseCsv(list, index),
    line: 2,
    allowed: (row: string) => csvAllowed(row),
  },
] as const;

describe('a row the reader may not judge as the clause the index holds', () => {
  for (const layout of MUST_NOT_MATCH) {
    it(`does not call ${layout.name} the clause the index holds`, () => {
      const { clauses } = layout.read(layout.list(layout.row));
      const clause = clauses.find((c) => c.line === layout.line);
      expect(clause?.status).toBe(layout.status);
    });
  }

  it('never calls a changed such row the same as the index', () => {
    const next = random(20261227);
    let cases = 0;
    for (const layout of MUST_NOT_MATCH) {
      for (let at = 0; at <= layout.row.length; at += 1) {
        for (let kind = 0; kind < 3; kind += 1) {
          for (let pick = 0; pick < 30; pick += 1) {
            const payload = PAYLOADS[Math.floor(next() * PAYLOADS.length)] ?? 'x';
            const changed = mutate(layout.row, kind, at, payload);
            if (changed === layout.row) continue;
            cases += 1;
            const { clauses } = layout.read(layout.list(changed));
            const clause = clauses.find((c) => c.line === layout.line);
            if (clause?.status === 'same_as_index') {
              expect(layout.allowed(changed)).toBe(true);
            }
          }
        }
      }
    }
    expect(cases).toBeGreaterThanOrEqual(1_000);
  });
});
