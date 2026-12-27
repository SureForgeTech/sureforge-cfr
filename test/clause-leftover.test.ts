import { afterAll, describe, expect, it } from 'vitest';
import { parseClauseCsv, parseClauseText } from '../src/core/clause-list.js';
import { checkClauses, type ClauseRow } from '../src/core/clause-report.js';
import { parseTitleXml } from '../src/core/xml.js';
import { openTempStore } from './helpers.js';

/**
 * What is left over when a cell holds a number, a title or a date, and
 * something else as well.
 *
 * The rule is one rule: an entry may be called the same as the index only
 * when every visible character of its line or row is part of the number, the
 * title, the date, or plain layout. What is left over is shown next to the
 * clause, and a person has to look at it.
 *
 * The index holds shortened, made-up copies of clause sections, put through
 * the real parser. The lists are made up.
 */

const section = (citation: string, heading: string, body: string): string =>
  '<DIV8 N="' +
  citation +
  '" TYPE="SECTION"><HEAD>§ ' +
  citation +
  ' ' +
  heading +
  '</HEAD>' +
  body +
  '</DIV8>';

const XML =
  '<ECFR><DIV1 N="48" TYPE="TITLE"><HEAD>Title 48</HEAD><DIV3 N="1" TYPE="CHAPTER"><HEAD>Chapter 1</HEAD><DIV5 N="52" TYPE="PART"><HEAD>Part 52</HEAD>' +
  section(
    '52.204-21',
    'Basic Safeguarding of Covered Contractor Information Systems.',
    '<P>As prescribed in 4.1903, insert the following clause:</P><EXTRACT><HD1>Basic Safeguarding of Covered Contractor Information Systems (NOV 2021)</HD1><P>(a) <I>Definitions.</I> As used in this clause.</P><P>(b) See FAR 1.1 (JAN 1999)</P><FP>(End of clause)</FP></EXTRACT>',
  ) +
  section(
    '52.204-7',
    'System for Award Management.',
    '<P>As prescribed in 4.1105, insert the following clause:</P><HD1>System for Award Management (NOV 2024)</HD1><P>(a) Text.</P><FP>(End of clause)</FP>',
  ) +
  '</DIV5></DIV3></DIV1></ECFR>';

const temp = openTempStore({
  sections: parseTitleXml(XML).map((row) => ({ ...row, title: 48 })),
});
temp.store.setMeta('title.48.issue_date', '2026-12-01');
afterAll(() => temp.cleanup());

const TITLE = 'Basic Safeguarding of Covered Contractor Information Systems';
const LINE = '52.204-21 ' + TITLE + ' (NOV 2021)';
const HEAD = '| Clause | Title | Date |';
const ROW = '| 52.204-21 | ' + TITLE + ' | NOV 2021 |';

const check = (list: string) => checkClauses(temp.store, parseClauseText(list));
const checkCsv = (list: string) => checkClauses(temp.store, parseClauseCsv(list));
function only(list: string): ClauseRow {
  const { clauses } = check(list);
  expect(clauses).toHaveLength(1);
  return clauses[0] as ClauseRow;
}

/** The whole report, as it is printed. */
const output = (report: { clauses: readonly ClauseRow[] }): string => JSON.stringify(report);

describe('what a cell leaves over', () => {
  it.each([
    ['a word after the number', '| 52.204-21 DELETED | ' + TITLE + ' | NOV 2021 |', 'DELETED'],
    ['a word before the number', '| DELETED 52.204-21 | ' + TITLE + ' | NOV 2021 |', 'DELETED'],
    ['a word after the date', '| 52.204-21 | ' + TITLE + ' | NOV 2021 DELETED |', 'DELETED'],
    [
      'the words by reference',
      '| 52.204-21 | ' + TITLE + ' | NOV 2021 by reference |',
      'by reference',
    ],
    ['an alternate', '| 52.204-21 | ' + TITLE + ' | NOV 2021 Alt I |', 'Alt I'],
    ['a paragraph mark', '| 52.204-21 | ' + TITLE + ' | NOV 2021 (b)(1) |', '(b)(1)'],
    ['an empty box', '| 52.204-21 [ ] | ' + TITLE + ' | NOV 2021 |', '[ ]'],
    ['a star', '| * 52.204-21 | ' + TITLE + ' | NOV 2021 |', '*'],
  ])('never calls a clause of a table with %s the same as the index', (_, row, said) => {
    const report = check(HEAD + '\n' + row);
    expect(report.clauses[0]?.status).toBe('needs a person to look');
    // The words are shown next to the clause.
    expect(report.clauses[0]?.note).toContain(said);
  });

  it.each([
    ['a word after the title', '| 52.204-21 | ' + TITLE + ' DELETED | NOV 2021 |', 'DELETED'],
    [
      'the words end of clause',
      '| 52.204-21 | ' + TITLE + ' (End of clause) | NOV 2021 |',
      'End of clause',
    ],
  ])('never calls a clause of a table with %s the same as the index', (_, row, said) => {
    const report = check(HEAD + '\n' + row);
    expect(report.clauses[0]?.status).not.toBe('same_as_index');
    // The words are shown: they are the title the list gives.
    expect(output(report)).toContain(said);
  });

  it.each([
    ['a word after the number', '| 52.204-21 DELETED | ' + TITLE + ' | NOV 2021 |'],
    ['a word after the title', '| 52.204-21 | ' + TITLE + ' DELETED | NOV 2021 |'],
    ['the words by reference', '| 52.204-21 | ' + TITLE + ' | NOV 2021 by reference |'],
  ])('never calls a clause of a table without a header with %s the same as the index', (_, row) => {
    expect(check(row).clauses[0]?.status).not.toBe('same_as_index');
  });

  it.each([
    ['a word after the number', '52.204-21 DELETED,' + TITLE + ',NOV 2021', 'DELETED'],
    ['the words by reference', '52.204-21,' + TITLE + ',NOV 2021 by reference', 'by reference'],
  ])('never calls a clause of a CSV with %s the same as the index', (_, row, said) => {
    const report = checkCsv('Clause,Title,Date\n' + row);
    expect(report.clauses[0]?.status).toBe('needs a person to look');
    expect(report.clauses[0]?.note).toContain(said);
  });

  it('never calls a clause of a CSV with a word after the title the same as the index', () => {
    const report = checkCsv('Clause,Title,Date\n52.204-21,' + TITLE + ' DELETED,NOV 2021');
    expect(report.clauses[0]?.status).not.toBe('same_as_index');
    expect(output(report)).toContain('DELETED');
  });

  it('never calls a clause of a CSV without a header with a word after the number the same', () => {
    const report = checkCsv('52.204-21 DELETED,' + TITLE + ',NOV 2021');
    expect(report.clauses[0]?.status).not.toBe('same_as_index');
    expect(report.clauses[0]?.note).toContain('DELETED');
  });

  it('shows the words of a cell that is left over, and says a person has to look', () => {
    const report = check(HEAD + '\n| 52.204-21 DELETED | ' + TITLE + ' | NOV 2021 |');
    const row = report.clauses[0] as ClauseRow;
    expect(row.status).toBe('needs a person to look');
    expect(row.note).toContain('52.204-21 DELETED');
    expect(output(report)).toContain('DELETED');
  });

  it('keeps the number, the title and the date of the row it reads', () => {
    const report = check(HEAD + '\n| 52.204-21 DELETED | ' + TITLE + ' | NOV 2021 |');
    const row = report.clauses[0] as ClauseRow;
    expect(row.clause).toBe('52.204-21');
    expect(row.listedTitle).toBe(TITLE);
    expect(row.listedDate).toBe('NOV 2021');
  });

  it('says the same as the index when the cell holds nothing but the number', () => {
    expect(check(HEAD + '\n' + ROW).clauses[0]?.status).toBe('same_as_index');
  });
});

describe('the gate on a number that cannot be read', () => {
  it('never calls a number of the other regulation the same as the index', () => {
    const row = only('DFARS 52.204-21 ' + TITLE + ' (NOV 2021)');
    expect(row.status).toBe('needs a person to look');
    expect(row.note).toContain('DFARS covers Title 48 parts 200-299');
  });

  it('never calls a number that only looks like one the same as the index', () => {
    const row = only('52.2O4-21 ' + TITLE + ' (NOV 2021)');
    expect(row.status).toBe('needs a person to look');
    expect(row.note).toContain('cannot be read as one');
  });
});

/**
 * The layouts a list is written in. Each one holds a valid row, and the thing
 * that is put into it goes at a random place in the row.
 */
const LAYOUTS: readonly { readonly name: string; readonly rows: readonly string[] }[] = [
  { name: 'a plain list', rows: [LINE] },
  { name: 'a table with a header row', rows: [HEAD, ROW] },
  { name: 'a table without a header row', rows: [ROW] },
  {
    name: 'a CSV with a header row',
    rows: ['Clause,Title,Date', '52.204-21,' + TITLE + ',NOV 2021'],
  },
  { name: 'a CSV without a header row', rows: ['52.204-21,' + TITLE + ',NOV 2021'] },
];

/** The things that are put into a row: a word, a mark, a parenthesis. */
const THINGS: readonly string[] = ['Zorblax', 'Wibble', 'Florp', '*', '[X]', '☑', '(', ')'];

/** A number that always gives the same sequence, so that the run can be read. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

describe('something put into a valid row of every layout', () => {
  it('is never called the same as the index, and is always shown', () => {
    const pick = random(20261227);
    let count = 0;
    for (const layout of LAYOUTS) {
      for (let round = 0; round < 260; round += 1) {
        const thing = THINGS[Math.floor(pick() * THINGS.length)] as string;
        const at = Math.floor(pick() * layout.rows.length);
        const row = layout.rows[at] as string;
        const where = Math.floor(pick() * (row.length + 1));
        const rows = [...layout.rows];
        rows[at] = row.slice(0, where) + thing + row.slice(where);
        const text = rows.join('\n');
        const csv = layout.name.startsWith('a CSV');
        const report = csv ? checkCsv(text) : check(text);
        count += 1;
        for (const clause of report.clauses) {
          expect({ text, clause: clause.clause, status: clause.status }).toEqual({
            text,
            clause: clause.clause,
            status: expect.not.stringMatching(/^same_as_index$/),
          });
        }
        // The thing that was put in is shown, next to the clause.
        for (const clause of report.clauses) {
          const said = [clause.note ?? '', clause.listedTitle ?? '', clause.clause].join(' ');
          expect({ text, thing, said: said.includes(thing) }).toEqual({
            text,
            thing,
            said: true,
          });
        }
        // When the thing broke the number itself, the line is not read at all;
        // it is still reported, and nothing is lost.
        expect(output(report)).toContain(thing);
      }
    }
    expect(count).toBeGreaterThanOrEqual(1_000);
  });
});
