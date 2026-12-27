import { describe, expect, it } from 'vitest';
import {
  parseClauseCsv,
  parseClauseText,
  headerRole,
  type ClauseIndex,
} from '../src/core/clause-list.js';
import { splitCsv } from '../src/core/csv.js';
import { index } from './clause-fixture.js';

/**
 * The reader reads a clause list out of a solicitation: plain text, Markdown
 * or CSV. Nothing is taken out of a line: a line is read only when it holds
 * the number, the title and the date in one piece, and then the parts are
 * compared with the index as plain text.
 *
 * Every example here comes from a review of this pull request, or from the
 * layout the pull request says it reads.
 */

const SAME = 'same_as_index';
const DATE = 'date differs';
const TITLE = 'title differs';
const NOT_FOUND = 'not found';
const PERSON = 'needs a person to look';

const CLAUSE = '52.204-21';
const TITLE_TEXT = 'Basic Safeguarding of Covered Contractor Information Systems';
const LINE = `${CLAUSE} ${TITLE_TEXT} (NOV 2021)`;

const read = (text: string) => parseClauseText(text, index);
const readCsv = (text: string) => parseClauseCsv(text, index);
const statuses = (text: string): readonly string[] => read(text).clauses.map((c) => c.status);
const texts = (text: string): readonly string[] => [
  ...read(text).clauses.map((c) => c.text),
  ...read(text).notRead.map((l) => l.text),
];

/** Every line of the input that is not empty, as it was written. */
const lines = (text: string): readonly string[] =>
  text.split(/\r\n|\r|\n/).filter((line) => line.trim() !== '');

describe('a plain line', () => {
  it('reads the clause that is the clause the index holds', () => {
    const { clauses } = read(LINE);
    expect(clauses).toHaveLength(1);
    expect(clauses[0]).toEqual({
      number: CLAUSE,
      line: 1,
      text: LINE,
      status: SAME,
      mark: '',
      regulation: '',
      listedTitle: TITLE_TEXT,
      listedDate: { month: 11, year: 2021 },
      indexedTitle: TITLE_TEXT,
      indexedDate: { month: 11, year: 2021 },
      alternate: null,
      readable: true,
      note: null,
    });
  });

  it.each([
    ['the case of the title does not matter', LINE.toUpperCase()],
    [
      'a run of spaces in the title does not matter',
      `${CLAUSE} Basic  Safeguarding of Covered Contractor Information Systems (NOV 2021)`,
    ],
    ['a full stop at the end of the title is allowed', `${CLAUSE} ${TITLE_TEXT}. (NOV 2021)`],
    ['spaces around the line are allowed', `   ${LINE}   `],
    ['one list mark is allowed', `- ${LINE}`],
    ['a star is a list mark', `* ${LINE}`],
    ['a numbered list mark is allowed', `1. ${LINE}`],
    ['a numbered list mark with a bracket is allowed', `12) ${LINE}`],
    ['the name of the regulation is allowed when it fits', `FAR ${LINE}`],
    ['a lower case month is allowed', `${CLAUSE} ${TITLE_TEXT} (Nov 2021)`],
    ['a full month name is allowed', `${CLAUSE} ${TITLE_TEXT} (November 2021)`],
  ])('%s', (_name, line) => {
    expect(statuses(line)).toEqual([SAME]);
  });

  it('shows the mark and the name of the regulation it read', () => {
    const { clauses } = read(`1. FAR ${LINE}`);
    expect(clauses[0]?.mark).toBe('1.');
    expect(clauses[0]?.regulation).toBe('FAR');
  });

  it.each([
    ['a word beside the number', `${CLAUSE} DELETED ${TITLE_TEXT} (NOV 2021)`],
    ['a word that joins the title to the date', `${CLAUSE} ${TITLE_TEXT} with (NOV 2021)`],
    ['a link in the title', `${CLAUSE} <a href="gate-access-page">${TITLE_TEXT}</a> (NOV 2021)`],
    ['an ellipsis beside the number', `${CLAUSE} … ${TITLE_TEXT} (NOV 2021)`],
    ['another title', `${CLAUSE} Another Title (NOV 2021)`],
  ])('says the title differs when there is %s', (_name, line) => {
    const { clauses } = read(line);
    expect(clauses).toHaveLength(1);
    expect(clauses[0]?.status).toBe(TITLE);
    // The row shows the complete title text as written, and the index's title.
    const written = line.replace(/^\S+\s*/, '').replace(/\s*\([^)]*\)\s*$/, '');
    expect(clauses[0]?.listedTitle).toBe(written);
    expect(clauses[0]?.indexedTitle).toBe(TITLE_TEXT);
    expect(clauses[0]?.text).toBe(line);
  });

  it.each([
    ['the name of the other regulation', `DFARS ${LINE}`],
    ['a word beside the date', `${CLAUSE} ${TITLE_TEXT} (NOV 2021) by reference`],
    ['a mark beside the date', `${CLAUSE} ${TITLE_TEXT} (NOV 2021) *`],
    ['a footnote beside the date', `${CLAUSE} ${TITLE_TEXT} (NOV 2021) ¹`],
    ['the end of a clause', `${CLAUSE} ${TITLE_TEXT} (NOV 2021) (End of clause)`],
    ['an alternate', `${CLAUSE} ${TITLE_TEXT} (NOV 2021) Alt I`],
    ['a statute', `${CLAUSE} ${TITLE_TEXT} (NOV 2021) (41 U.S.C. 4704)`],
    ['an empty box', `${CLAUSE} ${TITLE_TEXT} (NOV 2021) [ ]`],
    ['an address after the date', `${LINE} https://example.test/extra-information`],
    [
      'a link on the number',
      `[${CLAUSE}](https://www.acquisition.gov/far/${CLAUSE}) ${TITLE_TEXT} (NOV 2021)`,
    ],
    ['an ellipsis after the date', `${LINE}…`],
    ['a bracket that does not close', `[${LINE}`],
    ['no title and no date', CLAUSE],
    ['a struck out line', `~~${LINE}~~`],
    ['a tab where a space belongs', `${CLAUSE}\t${TITLE_TEXT} (NOV 2021)`],
    ['two clauses on one line', `${LINE} and ${LINE}`],
  ])('gives a person the whole line when there is %s', (_name, line) => {
    const { clauses } = read(line);
    expect(clauses).toHaveLength(1);
    expect(clauses[0]?.status).toBe(PERSON);
    expect(clauses[0]?.text).toBe(line);
  });

  it('says the date differs, and it is not an error', () => {
    const line = `${CLAUSE} ${TITLE_TEXT} (OCT 2018)`;
    const { clauses } = read(line);
    expect(clauses[0]?.status).toBe(DATE);
    expect(clauses[0]?.listedDate).toEqual({ month: 10, year: 2018 });
    expect(clauses[0]?.indexedDate).toEqual({ month: 11, year: 2021 });
    expect(clauses[0]?.note).toContain('something to check');
  });

  it('says both differ when the title and the date differ', () => {
    const { clauses } = read(`${CLAUSE} Another Title (OCT 2018)`);
    expect(clauses[0]?.status).toBe(TITLE);
    expect(clauses[0]?.note).toContain('the dates');
  });

  it('says the number is not in the index, and shows the whole line', () => {
    const line = '52.204-9001 Gate Access (JAN 2020)';
    const { clauses } = read(line);
    expect(clauses[0]?.status).toBe(NOT_FOUND);
    expect(clauses[0]?.note).toContain('not in the indexed Title 48');
    expect(clauses[0]?.text).toBe(line);
    expect(clauses[0]?.listedTitle).toBe('Gate Access');
  });

  it('gives a person a number it cannot read', () => {
    const { clauses } = read(
      'S2.204-21 Basic Safeguarding of Covered Contractor Information Systems (NOV 2021)',
    );
    expect(clauses[0]?.status).toBe(PERSON);
    expect(clauses[0]?.note).toContain('cannot be read');
  });

  it('gives a person a clause whose title or date the index does not print', () => {
    expect(statuses('52.232-20 Limitation of Cost (JUN 2020)')).toEqual([PERSON]);
    expect(statuses('52.204-5 [Reserved] (JUN 2020)')).toEqual([PERSON]);
  });
});

describe('an alternate', () => {
  it('is a line for a person when it is in the line', () => {
    const line = `${LINE} Alternate I (NOV 2021)`;
    const { clauses } = read(line);
    expect(clauses[0]?.status).toBe(PERSON);
    expect(clauses[0]?.note).toContain('an alternate is named');
    expect(clauses[0]?.alternate).toBe('Alternate I (NOV 2021)');
  });

  it('is a line for a person when it is behind the line', () => {
    const list = `${LINE}\nAlternate I (NOV 2021)`;
    const { clauses, notRead } = read(list);
    expect(clauses[0]?.status).toBe(PERSON);
    expect(clauses[0]?.note).toContain('an alternate is named');
    expect(clauses[0]?.alternate).toBe('Alternate I (NOV 2021)');
    // The line of the alternate is in the output too, word for word.
    expect(notRead.map((l) => l.text)).toEqual(['Alternate I (NOV 2021)']);
  });
});

describe('a table', () => {
  const head = '| Clause | Title | Date |';
  const row = `| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 |`;

  it('reads a row whose header names the columns', () => {
    expect(statuses(`${head}\n${row}`)).toEqual([SAME]);
  });

  it('reads the columns in the order the header gives them', () => {
    expect(statuses(`| Title | Clause | Date |\n| ${TITLE_TEXT} | ${CLAUSE} | NOV 2021 |`)).toEqual(
      [SAME],
    );
  });

  it('reads a header that names the columns in other words', () => {
    expect(statuses(`| No | Name | Date |\n| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 |`)).toEqual([
      SAME,
    ]);
  });

  it.each([
    [
      'a column the reader does not know',
      `| Clause | Title | Date | Applies if checked |\n| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 | |`,
    ],
    [
      'a mark in that column',
      `| Clause | Title | Date | Applies if checked |\n| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 | [X] |`,
    ],
    [
      'a word in that column',
      `| Clause | Title | Date | Applies if checked |\n| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 | Yes |`,
    ],
    [
      'another header the reader does not know',
      `| Clause | Title | Date | Used in this RFP |\n| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 | Yes |`,
    ],
    [
      'a word beside the number',
      `| Clause | Title | Date |\n| ${CLAUSE} DELETED | ${TITLE_TEXT} | NOV 2021 |`,
    ],
    [
      'a word beside the date',
      `| Clause | Title | Date |\n| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 by reference |`,
    ],
    [
      'the end of a clause in a cell',
      `| Clause | Title | Date |\n| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 | (End of clause) |`,
    ],
    [
      'a statute in a cell',
      `| Clause | Title | Date |\n| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 | (41 U.S.C. 4704) |`,
    ],
    ['an empty title', `| Clause | Title | Date |\n| ${CLAUSE} |  | NOV 2021 |`],
    ['a date that is not a date', `| Clause | Title | Date |\n| ${CLAUSE} | ${TITLE_TEXT} | TBD |`],
    [
      'a number that is a link',
      `| Clause | Title | Date |\n| [${CLAUSE}](https://www.acquisition.gov/far/${CLAUSE}) | ${TITLE_TEXT} | NOV 2021 |`,
    ],
    ['no header at all', `| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 |`],
  ])('gives a person every row when there is %s', (_name, table) => {
    const { clauses } = read(table);
    expect(clauses.length).toBeGreaterThan(0);
    for (const clause of clauses) expect(clause.status).toBe(PERSON);
  });

  it.each([
    [
      'a by-reference date cell under a column the reader does not know',
      `| Clause | Title | Revised | Date |\n| ${CLAUSE} | ${TITLE_TEXT} | NOV 2019 by reference | NOV 2021 |`,
    ],
    [
      'a by-reference date cell beside a column the reader does not know',
      `| Clause | Title | Date | Revised |\n| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 by reference | NOV 2019 |`,
    ],
  ])('gives a person every row when there is %s', (_name, table) => {
    // The header gate: a column the reader does not know sends every row of
    // the table to a person, whatever the cells of the row hold.
    const { clauses } = read(table);
    expect(clauses.length).toBeGreaterThan(0);
    for (const clause of clauses) expect(clause.status).toBe(PERSON);
  });

  it('gives a clause whose number is a link an entry', () => {
    const { clauses } = read(
      `| Clause | Title | Date |\n| [${CLAUSE}](https://www.acquisition.gov/far/${CLAUSE}) | ${TITLE_TEXT} | NOV 2021 |`,
    );
    expect(clauses).toHaveLength(1);
    expect(clauses[0]?.status).toBe(PERSON);
  });

  it('says the title differs when the title cell holds another title', () => {
    const { clauses } = read(`| Clause | Title | Date |\n| ${CLAUSE} | Another Title | NOV 2021 |`);
    expect(clauses[0]?.status).toBe(TITLE);
    expect(clauses[0]?.listedTitle).toBe('Another Title');
    expect(clauses[0]?.indexedTitle).toBe(TITLE_TEXT);
  });

  it('says the date differs when the date cell holds another date', () => {
    const { clauses } = read(`| Clause | Title | Date |\n| ${CLAUSE} | ${TITLE_TEXT} | OCT 2018 |`);
    expect(clauses[0]?.status).toBe(DATE);
    expect(clauses[0]?.listedDate).toEqual({ month: 10, year: 2018 });
    expect(clauses[0]?.indexedDate).toEqual({ month: 11, year: 2021 });
  });

  it('counts the same line twice in one row', () => {
    const { clauses } = read(`${head}\n${row}\n${row}`);
    expect(clauses).toHaveLength(2);
    expect(clauses[0]?.status).toBe(SAME);
    expect(clauses[1]?.status).toBe(SAME);
  });
});

describe('a CSV file', () => {
  it('reads a row whose header names the columns', () => {
    expect(
      readCsv(
        'Clause,Title,Date\n52.204-21,Basic Safeguarding of Covered Contractor Information Systems,NOV 2021',
      ).clauses.map((c) => c.status),
    ).toEqual([SAME]);
  });

  it.each([
    [
      'no header',
      '52.204-21,Basic Safeguarding of Covered Contractor Information Systems,NOV 2021',
    ],
    [
      'a word beside the number',
      'Clause,Title,Date\n52.204-21 DELETED,Basic Safeguarding of Covered Contractor Information Systems,NOV 2021',
    ],
    [
      'a column the reader does not know',
      'Clause,Title,Date,Applied\n52.204-21,Basic Safeguarding of Covered Contractor Information Systems,NOV 2021,',
    ],
    [
      'a word in that column',
      'Clause,Title,Date,Applied\n52.204-21,Basic Safeguarding of Covered Contractor Information Systems,NOV 2021,Yes',
    ],
  ])('gives a person every row when there is %s', (_name, csv) => {
    const { clauses } = readCsv(csv);
    expect(clauses.length).toBeGreaterThan(0);
    for (const clause of clauses) expect(clause.status).toBe(PERSON);
  });

  it('says the title differs and the date differs in a CSV row too', () => {
    const { clauses } = readCsv('Clause,Title,Date\n52.204-21,Another Title,OCT 2018');
    expect(clauses[0]?.status).toBe(TITLE);
    expect(clauses[0]?.note).toContain('the dates');
  });
});

describe('the examples of the reviews of this pull request', () => {
  it.each([
    [
      'a line that changes the clause above it',
      'Clauses overridden by this solicitation:\n' + LINE,
    ],
    ['a line that waives the clause below it', 'This clause is waived for this order.\n' + LINE],
    [
      'a line that deletes the clause below it',
      'The following clause is deleted from this solicitation\n' + LINE,
    ],
    ['a line that says the clause does not apply', 'Not applicable to this order.\n' + LINE],
    ['a line that says the clause is reserved', 'This clause is reserved\n' + LINE],
    ['a neutral heading', 'Clauses\n' + LINE],
    ['a part of the FAR', 'DFARS PART 252\n' + LINE],
    ['a word that says nothing', 'contract\n' + LINE],
    ['the name of a solicitation', 'SOLICITATION NO. 12345\n' + LINE],
  ])('shows %s as a line that was not read', (_name, list) => {
    const { clauses, notRead } = read(list);
    // The clause itself is the clause the index holds; the line above it is
    // shown, with its line number, and nothing is lost.
    expect(clauses.map((c) => c.status)).toEqual([SAME]);
    expect(notRead).toHaveLength(1);
    expect(notRead[0]?.line).toBe(1);
    expect(notRead[0]?.text).toBe(lines(list)[0]);
  });
});

describe('a number and its title on two lines', () => {
  it('gives a person the number and shows the title as a line that was not read', () => {
    const list = `${CLAUSE}\n${TITLE_TEXT} (NOV 2021)`;
    const { clauses, notRead } = read(list);
    expect(clauses.map((c) => c.status)).toEqual([PERSON]);
    expect(notRead).toHaveLength(1);
    expect(notRead[0]?.text).toBe(`${TITLE_TEXT} (NOV 2021)`);
  });
});

describe('every line of the input is in the output', () => {
  const lists = [
    LINE,
    `SECTION I - CONTRACT CLAUSES\n${LINE}\n\n${LINE}`,
    'Clauses overridden by this solicitation:\n' + LINE,
    `| Clause | Title | Date |\n| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 |\n| 52.204-9001 | Gate Access | JAN 2020 |`,
    `| Clause | Title | Date | Applies if checked |\n| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 | [X] |`,
    '| 52.204-21 | Basic Safeguarding of Covered Contractor Information Systems | NOV 2021 |',
    '52.204-21 Basic Safeguarding of Covered Contractor Information Systems (NOV 2021) https://example.test/x',
    'a line with nothing in it',
    `${LINE}\nAlternate I (NOV 2021)`,
    [
      '| Clause | Title | Date |',
      `| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 |`,
      '',
      '| Clause | Local change | Date |',
      `| ${CLAUSE} | Another Title | NOV 2021 |`,
      'text between the tables',
      '| Clause | Title | Date |',
      `| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 |`,
    ].join('\n'),
  ];

  it.each(lists)('holds every non-empty line of the list', (list) => {
    expect([...texts(list)].sort()).toEqual([...lines(list)].sort());
  });

  it('holds every line of a CSV file', () => {
    const csv =
      'Clause,Title,Date\n52.204-21,Basic Safeguarding of Covered Contractor Information Systems,NOV 2021';
    const found = [
      ...readCsv(csv).clauses.map((c) => c.text),
      ...readCsv(csv).notRead.map((l) => l.text),
    ];
    expect(found.sort()).toEqual([...lines(csv)].sort());
    const two = [
      'Clause,Title,Date',
      '52.204-21,Basic Safeguarding of Covered Contractor Information Systems,NOV 2021',
      'Clause,Title,Date',
      '52.204-21,Basic Safeguarding of Covered Contractor Information Systems,NOV 2021',
    ].join('\r\n');
    const both = [
      ...readCsv(two).clauses.map((c) => c.text),
      ...readCsv(two).notRead.map((l) => l.text),
    ];
    expect(both.sort()).toEqual([...lines(two)].sort());
  });
});

describe('the date the index prints', () => {
  it('comes from the title line of the clause, and from nowhere else', () => {
    // The body paragraph of 52.252-2 ends in a date; it is not the title line,
    // so the index prints no date for that clause.
    const { clauses } = read('52.252-2 Clauses Incorporated by Reference (FEB 1998)');
    expect(clauses[0]?.status).toBe(PERSON);
    expect(clauses[0]?.note).toContain('prints no date');
    expect(clauses[0]?.indexedDate).toBeNull();
  });

  it('is not the date of an alternate', () => {
    // The section of 52.204-30 names an alternate before its title line; the
    // date of the clause is the one of its own title line.
    const { clauses } = read('52.204-30 Procurement Integrity (JAN 2023)');
    expect(clauses[0]?.status).toBe(SAME);
    expect(clauses[0]?.indexedDate).toEqual({ month: 1, year: 2023 });
  });

  it('is no date when two title lines print different dates', () => {
    const { clauses } = read('52.204-31 Integrity Clause (JAN 2023)');
    expect(clauses[0]?.status).toBe(PERSON);
    expect(clauses[0]?.note).toContain('prints no date');
    expect(clauses[0]?.indexedDate).toBeNull();
  });

  it('does not matter that the title line differs in case, in spaces or in a full stop', () => {
    // The title line of 52.225-1 is in capitals; the title line of 52.204-30
    // holds a run of spaces and a full stop.
    expect(read('52.225-1 Buy American—Supplies (FEB 2024)').clauses[0]?.status).toBe(SAME);
    expect(read('52.204-30 Procurement Integrity (JAN 2023)').clauses[0]?.status).toBe(SAME);
  });

  it('is the date of the title line that stands under the usual preamble', () => {
    // The section of 52.204-21 opens with "As prescribed in 4.1903, insert the
    // following clause:"; the date is further down, on the title line.
    const { clauses } = read(LINE);
    expect(clauses[0]?.status).toBe(SAME);
    expect(clauses[0]?.indexedDate).toEqual({ month: 11, year: 2021 });
  });
});

describe('a header cell that names a column the reader does not know', () => {
  it('is not a column the reader knows, whatever the name inherits from', () => {
    // A name the map inherits from elsewhere is not a name of a column.
    expect(headerRole('constructor')).toBeNull();
    expect(headerRole('toString')).toBeNull();
    expect(headerRole('__proto__')).toBeNull();
    expect(headerRole('Clause')).toBe('number');
  });

  it('gives a person every row of a table whose header names such a column', () => {
    const table = `| Clause | Title | Date | constructor |\n| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 | NOV 2021 |`;
    const { clauses } = read(table);
    expect(clauses.length).toBeGreaterThan(0);
    for (const clause of clauses) expect(clause.status).toBe(PERSON);
    expect(clauses[0]?.note).toContain('no header row');
  });
});

describe('a cell of a CSV file', () => {
  it('holds the marks inside a quoted cell, and the separator is chosen outside it', () => {
    // The first line holds a quoted cell with three semicolons in it; the
    // separator is the comma that stands outside the cell.
    expect(splitCsv('"Notes; see; below; now",x')).toEqual([['Notes; see; below; now', 'x']]);
  });

  it('ends at the closing quote: text behind it makes the row a row for a person', () => {
    const row = `"52.204-2"1,${TITLE_TEXT},NOV 2021`;
    const { clauses } = readCsv(`Clause,Title,Date\n${row}`);
    expect(clauses.length).toBeGreaterThan(0);
    for (const clause of clauses) expect(clause.status).toBe(PERSON);
    // The row keeps its text word for word.
    expect(clauses[0]?.text).toBe(row);
  });

  it('keeps a cell that is quoted and closed properly', () => {
    const { clauses } = readCsv(`Clause,Title,Date\n"${CLAUSE}","${TITLE_TEXT}",NOV 2021`);
    expect(clauses[0]?.status).toBe(SAME);
  });
});

describe('a long line', () => {
  const readTime = (line: string): number => {
    const start = performance.now();
    read(line);
    return performance.now() - start;
  };

  it('is read in time that has nothing to do with its length', () => {
    const short = '52.204-21 ' + 'a '.repeat(500) + '(NOV 2021)';
    const long = '52.204-21 ' + 'a '.repeat(50_000) + '(NOV 2021)';
    expect(long.length).toBeGreaterThan(100_000);
    const small = readTime(short);
    const big = readTime(long);
    // A hundred thousand characters must stay well inside a second, and four
    // times the length must not cost sixteen times the time.
    expect(big).toBeLessThan(5_000);
    expect(big).toBeLessThan(small * 16 + 100);
  });

  it.each([
    ['letters', 'x'.repeat(100_000)],
    ['brackets', '('.repeat(100_000)],
    ['spaces', ' '.repeat(100_000)],
    ['colons', ':'.repeat(100_000)],
    ['a number and nothing else', '52.204-21 ' + ' '.repeat(99_990)],
  ])('is read in time when it holds only %s', (_name, line) => {
    expect(line.length).toBeGreaterThanOrEqual(100_000);
    expect(readTime(line)).toBeLessThan(5_000);
  });
});

describe('a long hostile line', () => {
  /** A line of 200,000 characters: spaces, tabs, digits, brackets, quotes and pipes. */
  const HOSTILE = `52.204-21${' '.repeat(60_000)}\tx ${'[]"0|'.repeat(28_000)}`;

  const time = (read: (text: string) => unknown, text: string): number => {
    const start = performance.now();
    read(text);
    return performance.now() - start;
  };

  it('is read in time as a plain line, as a table row and as a cell of a CSV file', () => {
    expect(HOSTILE.length).toBeGreaterThan(200_000);
    // A plain line: the number, the run of spaces, the tab, and the date.
    expect(time(read, `${HOSTILE} (NOV 2021)`)).toBeLessThan(1_000);
    // A row of a table.
    expect(time(read, `| Clause | Title | Date |\n| Clause | ${HOSTILE} | Date |`)).toBeLessThan(
      1_000,
    );
    // A cell of a CSV file.
    expect(time(readCsv, `Clause,${HOSTILE},NOV 2021`)).toBeLessThan(1_000);
  });
});

describe('a header that names the same column twice', () => {
  it.each([
    [
      'two titles',
      `| Clause | Title | Title | Date |\n| ${CLAUSE} | DELETED | ${TITLE_TEXT} | NOV 2021 |`,
    ],
    [
      'two dates',
      `| Clause | Title | Date | Date |\n| ${CLAUSE} | ${TITLE_TEXT} | TBD | NOV 2021 |`,
    ],
    [
      'two numbers',
      `| Clause | Clause | Title | Date |\n| ${CLAUSE} | ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 |`,
    ],
  ])('gives a person every row of the table when there are %s', (_name, table) => {
    const { clauses } = read(table);
    expect(clauses.length).toBeGreaterThan(0);
    for (const clause of clauses) expect(clause.status).toBe(PERSON);
  });

  it('gives a person every row of a table whose header names a column twice and a row holds fewer cells', () => {
    // The fourth column of the header would never be compared, so the row is
    // not judged at all.
    const table = `| Clause | Title | Date | Clause |\n| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 |`;
    const { clauses } = read(table);
    expect(clauses.length).toBeGreaterThan(0);
    for (const clause of clauses) expect(clause.status).toBe(PERSON);
  });

  it('gives a person every row of a CSV file whose header names a column twice', () => {
    const { clauses } = readCsv(
      `Clause,Title,Title,Date\n${CLAUSE},DELETED,${TITLE_TEXT},NOV 2021`,
    );
    expect(clauses.length).toBeGreaterThan(0);
    for (const clause of clauses) expect(clause.status).toBe(PERSON);
  });
});

describe('a header belongs to one table', () => {
  const other = '| Clause | Local change | Date |';

  it('gives a person every row of a second table with another header', () => {
    const list = [
      '| Clause | Title | Date |',
      '| --- | --- | --- |',
      `| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 |`,
      '',
      other,
      '| --- | --- | --- |',
      `| ${CLAUSE} | Another Title | NOV 2021 |`,
    ].join('\n');
    const { clauses } = read(list);
    // The first table keeps its own header.
    expect(clauses[0]?.status).toBe(SAME);
    // The second table has a header of its own, and the reader does not know it.
    expect(clauses[1]?.status).toBe(PERSON);
    expect(clauses[1]?.note).toContain('no header row');
  });

  it('gives a person every row of a table that stands right after another one', () => {
    const list = [
      '| Clause | Title | Date |',
      '| --- | --- | --- |',
      `| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 |`,
      other,
      `| ${CLAUSE} | Another Title | NOV 2021 |`,
    ].join('\n');
    const { clauses } = read(list);
    expect(clauses[0]?.status).toBe(SAME);
    expect(clauses[1]?.status).toBe(PERSON);
    expect(clauses[1]?.note).toContain('no header row');
  });

  it('gives a person every row of a table that has no header of its own', () => {
    const list = [
      '| Clause | Title | Date |',
      `| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 |`,
      '',
      `| ${CLAUSE} | Another Title | NOV 2021 |`,
    ].join('\n');
    const { clauses } = read(list);
    // The header of the first table does not reach into the second one.
    expect(clauses[0]?.status).toBe(SAME);
    expect(clauses[1]?.status).toBe(PERSON);
    expect(clauses[1]?.note).toContain('no header row');
  });

  it('gives every table of a file its own header', () => {
    const list = [
      '| Clause | Title | Date |',
      `| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 |`,
      '| Clause | Title | Date |',
      `| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 |`,
    ].join('\n');
    const { clauses } = read(list);
    expect(clauses.map((c) => c.status)).toEqual([SAME, SAME]);
  });

  it('gives a person every row of a CSV file under a second header line', () => {
    const csv = [
      'Clause,Title,Date',
      `${CLAUSE},${TITLE_TEXT},NOV 2021`,
      'Clause,Local change,Date',
      `${CLAUSE},Another Title,NOV 2021`,
    ].join('\r\n');
    const { clauses } = readCsv(csv);
    expect(clauses[0]?.status).toBe(SAME);
    expect(clauses[1]?.status).toBe(PERSON);
    expect(clauses[1]?.note).toContain('no header row');
  });

  it('gives every table of a CSV file its own header', () => {
    const csv = [
      'Clause,Title,Date',
      `${CLAUSE},${TITLE_TEXT},NOV 2021`,
      'Clause,Title,Date',
      `${CLAUSE},${TITLE_TEXT},NOV 2021`,
    ].join('\r\n');
    const { clauses } = readCsv(csv);
    expect(clauses.map((c) => c.status)).toEqual([SAME, SAME]);
  });
});

describe('a row the reader may not judge under one column', () => {
  it.each([
    ['a cell more than the header names', `| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 | extra |`],
    ['a cell more, and it holds nothing', `| ${CLAUSE} | ${TITLE_TEXT} | NOV 2021 |  |`],
    ['a cell less than the header names', `| ${CLAUSE} | ${TITLE_TEXT} |  |`],
    ['cells in the wrong columns', `| ${TITLE_TEXT} | ${CLAUSE} | NOV 2021 |`],
    ['a cell with an escaped pipe', `| ${CLAUSE} | A \\| B | NOV 2021 |`],
  ])('gives a person the row when there is %s', (_name, row) => {
    const { clauses } = read(`| Clause | Title | Date |\n${row}`);
    expect(clauses).toHaveLength(1);
    expect(clauses[0]?.status).toBe(PERSON);
  });

  it('reads the columns in the order the header gives them', () => {
    expect(statuses(`| Title | Clause | Date |\n| ${TITLE_TEXT} | ${CLAUSE} | NOV 2021 |`)).toEqual(
      [SAME],
    );
  });
});

describe('a quoted cell of a CSV file', () => {
  it('holds a comma and a line break, and the row is still read', () => {
    const comma = readCsv(`Clause,Title,Date\r\n${CLAUSE},"Example, Title",NOV 2021`);
    expect(comma.clauses[0]?.status).toBe(TITLE);
    expect(comma.clauses[0]?.listedTitle).toBe('Example, Title');
    const broken = readCsv(`Clause,Title,Date\r\n${CLAUSE},"Example\r\nTitle",NOV 2021`);
    expect(broken.clauses[0]?.status).toBe(TITLE);
    expect(broken.clauses[0]?.listedTitle).toBe('Example\r\nTitle');
  });
});

describe('a supplement that names a part of four digits', () => {
  const number = '5352.204-9000';
  const title = 'Example Supplement Title';
  const supplement: ClauseIndex = {
    record: (asked: string) =>
      asked === number ? { number, title, date: { month: 11, year: 2021 } } : null,
  };

  it('is read in a plain line', () => {
    const { clauses } = parseClauseText(`${number} ${title} (NOV 2021)`, supplement);
    expect(clauses).toHaveLength(1);
    expect(clauses[0]?.status).toBe(SAME);
    expect(clauses[0]?.number).toBe(number);
  });

  it('is read in a cell of a number column', () => {
    const { clauses } = parseClauseText(
      `| Clause | Title | Date |\n| ${number} | ${title} | NOV 2021 |`,
      supplement,
    );
    expect(clauses).toHaveLength(1);
    expect(clauses[0]?.status).toBe(SAME);
    expect(clauses[0]?.number).toBe(number);
  });
});
