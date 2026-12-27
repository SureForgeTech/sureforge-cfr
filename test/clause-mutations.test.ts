import { describe, expect, it } from 'vitest';
import { parseClauseCsv, parseClauseText } from '../src/core/clause-list.js';
import type { ClauseIndex } from '../src/core/clause-list.js';

/**
 * A line that is one character away from a line the index holds is not a line
 * the index holds. The check is written out here, in the test, from the rule in
 * docs/SPEC.md §3; the reader is not asked.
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

const NUMBER_CELL = /^ *52\.204-21 *$/;
const TITLE_CELL = /^ *Basic +Safeguarding +of +Covered +Contractor +Information +Systems\.? *$/i;
const DATE_CELL = /^ *(?:\( *NOV(?:EMBER)?\.? *2021 *\)|NOV(?:EMBER)?\.? *2021) *$/i;

/**
 * The plain line the index holds, written out again here from the rule in
 * docs/SPEC.md §3: optional spaces, optionally ONE list mark, optionally the
 * name of the regulation, the number, the index's title, the index's date in
 * brackets, optional spaces.
 */
function allowedLine(line: string): boolean {
  let rest = line.replace(/^ */, '');
  const mark = /^(?:[-*]|[0-9][.)]|[0-9][0-9][.)]|[0-9][0-9][0-9][.)]) +/i.exec(rest);
  if (mark !== null) rest = rest.slice(mark[0].length);
  const name = /^FAR */i.exec(rest);
  if (name !== null) rest = rest.slice(name[0].length);
  return /^52\.204-21 +Basic +Safeguarding +of +Covered +Contractor +Information +Systems\.? +\( *NOV(?:EMBER)?\.? *2021 *\) *$/i.test(
    rest,
  );
}

/** The cells of a Markdown row, written out again here. */
function tableCells(row: string): readonly string[] {
  const cells = row.split('|').map((cell) => cell.trim());
  if (cells[0] === '' && cells.length > 1) {
    return cells[cells.length - 1] === '' ? cells.slice(1, -1) : cells.slice(1);
  }
  return cells;
}

function tableAllowed(row: string): boolean {
  const cells = tableCells(row);
  return (
    cells.length === 3 &&
    NUMBER_CELL.test(cells[0] ?? '') &&
    TITLE_CELL.test(cells[1] ?? '') &&
    DATE_CELL.test(cells[2] ?? '')
  );
}

function csvAllowed(row: string): boolean {
  const cells = row.split(',').map((cell) => cell.trim());
  return (
    cells.length === 3 &&
    NUMBER_CELL.test(cells[0] ?? '') &&
    TITLE_CELL.test(cells[1] ?? '') &&
    DATE_CELL.test(cells[2] ?? '')
  );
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

const LAYOUTS = [
  {
    name: 'a plain line',
    valid: LINE,
    list: (row: string) => row,
    read: (list: string) => parseClauseText(list, index),
    allowed: (row: string) => allowedLine(row),
  },
  {
    name: 'a table row',
    valid: TABLE_ROW,
    list: (row: string) => `| Clause | Title | Date |\n${row}`,
    read: (list: string) => parseClauseText(list, index),
    allowed: (row: string) => tableAllowed(row),
  },
  {
    name: 'a CSV row',
    valid: CSV_ROW,
    list: (row: string) => `Clause,Title,Date\n${row}`,
    read: (list: string) => parseClauseCsv(list, index),
    allowed: (row: string) => csvAllowed(row),
  },
] as const;

describe('one character away from the clause the index holds', () => {
  for (const layout of LAYOUTS) {
    it(`reads ${layout.name} that is the clause the index holds`, () => {
      const { clauses } = layout.read(layout.list(layout.valid));
      expect(clauses).toHaveLength(1);
      expect(clauses[0]?.status).toBe('same_as_index');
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
});
