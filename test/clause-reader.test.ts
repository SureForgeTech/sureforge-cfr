import { describe, expect, it } from 'vitest';
import { parseClauseCsv, parseClauseText } from '../src/core/clause-list.js';
import { index } from './clause-fixture.js';

/**
 * The reader reads a clause list out of a solicitation: plain text, Markdown
 * or CSV. Nothing is taken out of a line: a clause is the same as the index
 * only when its whole line is the index's own record of that clause.
 *
 * Every example here comes from a review of this pull request, or from the
 * layout the pull request says it reads.
 */

const SAME = 'same_as_index';
const PERSON = 'needs a person to look';

const CLAUSE = '52.204-21';
const TITLE = 'Basic Safeguarding of Covered Contractor Information Systems';
const LINE = `${CLAUSE} ${TITLE} (NOV 2021)`;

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
      title: TITLE,
      date: { month: 11, year: 2021 },
      note: null,
    });
  });

  it.each([
    ['the case of the title does not matter', LINE.toUpperCase()],
    [
      'a run of spaces in the title does not matter',
      `${CLAUSE} Basic  Safeguarding of Covered Contractor Information Systems (NOV 2021)`,
    ],
    ['a full stop at the end of the title is allowed', `${CLAUSE} ${TITLE}. (NOV 2021)`],
    ['spaces around the line are allowed', `   ${LINE}   `],
    ['one list mark is allowed', `- ${LINE}`],
    ['a star is a list mark', `* ${LINE}`],
    ['a numbered list mark is allowed', `1. ${LINE}`],
    ['a numbered list mark with a bracket is allowed', `12) ${LINE}`],
    ['the name of the regulation is allowed when it fits', `FAR ${LINE}`],
    ['a lower case month is allowed', `${CLAUSE} ${TITLE} (Nov 2021)`],
  ])('%s', (_name, line) => {
    expect(statuses(line)).toEqual([SAME]);
  });

  it.each([
    ['the name of the other regulation', `DFARS ${LINE}`],
    ['a word beside the number', `${CLAUSE} DELETED ${TITLE} (NOV 2021)`],
    ['a word beside the date', `${CLAUSE} ${TITLE} (NOV 2021) by reference`],
    ['a mark beside the date', `${CLAUSE} ${TITLE} (NOV 2021) *`],
    ['a footnote beside the date', `${CLAUSE} ${TITLE} (NOV 2021) ¹`],
    ['the end of a clause', `${CLAUSE} ${TITLE} (NOV 2021) (End of clause)`],
    ['an alternate', `${CLAUSE} ${TITLE} (NOV 2021) Alt I`],
    ['a statute', `${CLAUSE} ${TITLE} (NOV 2021) (41 U.S.C. 4704)`],
    ['an empty box', `${CLAUSE} ${TITLE} (NOV 2021) [ ]`],
    ['a word that joins the title to the date', `${CLAUSE} ${TITLE} with (NOV 2021)`],
    ['an address after the date', `${LINE} https://example.test/extra-information`],
    ['a link in the title', `${CLAUSE} <a href="gate-access-page">${TITLE}</a> (NOV 2021)`],
    [
      'a link on the number',
      `[${CLAUSE}](https://www.acquisition.gov/far/${CLAUSE}) ${TITLE} (NOV 2021)`,
    ],
    ['an ellipsis beside the number', `${CLAUSE} … ${TITLE} (NOV 2021)`],
    ['an ellipsis after the date', `${LINE}…`],
    ['a bracket that does not close', `[${LINE}`],
    ['another title', `${CLAUSE} Another Title (NOV 2021)`],
    ['another date', `${CLAUSE} ${TITLE} (OCT 2018)`],
    ['no title and no date', CLAUSE],
    ['a struck out line', `~~${LINE}~~`],
    ['a tab where a space belongs', `${CLAUSE}\t${TITLE} (NOV 2021)`],
    ['two clauses on one line', `${LINE} and ${LINE}`],
  ])('gives a person the whole line when there is %s', (_name, line) => {
    const { clauses } = read(line);
    expect(clauses).toHaveLength(1);
    expect(clauses[0]?.status).toBe(PERSON);
    expect(clauses[0]?.text).toBe(line);
  });

  it('gives a person a clause the index does not hold', () => {
    const { clauses } = read('52.204-9001 Gate Access (JAN 2020)');
    expect(clauses[0]?.status).toBe(PERSON);
    expect(clauses[0]?.note).toContain('not in the indexed Title 48');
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

describe('a table', () => {
  const head = '| Clause | Title | Date |';
  const row = `| ${CLAUSE} | ${TITLE} | NOV 2021 |`;

  it('reads a row whose header names the columns', () => {
    expect(statuses(`${head}\n${row}`)).toEqual([SAME]);
  });

  it('reads the columns in the order the header gives them', () => {
    expect(statuses(`| Title | Clause | Date |\n| ${TITLE} | ${CLAUSE} | NOV 2021 |`)).toEqual([
      SAME,
    ]);
  });

  it('reads a header that names the columns in other words', () => {
    expect(statuses(`| No | Name | Date |\n| ${CLAUSE} | ${TITLE} | NOV 2021 |`)).toEqual([SAME]);
  });

  it.each([
    [
      'a column the reader does not know',
      `| Clause | Title | Date | Applies if checked |\n| ${CLAUSE} | ${TITLE} | NOV 2021 | |`,
    ],
    [
      'a mark in that column',
      `| Clause | Title | Date | Applies if checked |\n| ${CLAUSE} | ${TITLE} | NOV 2021 | [X] |`,
    ],
    [
      'a word in that column',
      `| Clause | Title | Date | Applies if checked |\n| ${CLAUSE} | ${TITLE} | NOV 2021 | Yes |`,
    ],
    [
      'another header the reader does not know',
      `| Clause | Title | Date | Used in this RFP |\n| ${CLAUSE} | ${TITLE} | NOV 2021 | Yes |`,
    ],
    [
      'a word beside the number',
      `| Clause | Title | Date |\n| ${CLAUSE} DELETED | ${TITLE} | NOV 2021 |`,
    ],
    [
      'a word beside the date',
      `| Clause | Title | Date |\n| ${CLAUSE} | ${TITLE} | NOV 2021 by reference |`,
    ],
    [
      'the end of a clause in a cell',
      `| Clause | Title | Date |\n| ${CLAUSE} | ${TITLE} | NOV 2021 | (End of clause) |`,
    ],
    [
      'a statute in a cell',
      `| Clause | Title | Date |\n| ${CLAUSE} | ${TITLE} | NOV 2021 | (41 U.S.C. 4704) |`,
    ],
    ['an empty title', `| Clause | Title | Date |\n| ${CLAUSE} |  | NOV 2021 |`],
    ['a date that is not a date', `| Clause | Title | Date |\n| ${CLAUSE} | ${TITLE} | TBD |`],
    [
      'a number that is a link',
      `| Clause | Title | Date |\n| [${CLAUSE}](https://www.acquisition.gov/far/${CLAUSE}) | ${TITLE} | NOV 2021 |`,
    ],
    ['no header at all', `| ${CLAUSE} | ${TITLE} | NOV 2021 |`],
  ])('gives a person every row when there is %s', (_name, table) => {
    const { clauses } = read(table);
    expect(clauses.length).toBeGreaterThan(0);
    for (const clause of clauses) expect(clause.status).toBe(PERSON);
  });

  it('gives a clause whose number is a link an entry', () => {
    const { clauses } = read(
      `| Clause | Title | Date |\n| [${CLAUSE}](https://www.acquisition.gov/far/${CLAUSE}) | ${TITLE} | NOV 2021 |`,
    );
    expect(clauses).toHaveLength(1);
    expect(clauses[0]?.status).toBe(PERSON);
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
    const list = `${CLAUSE}\n${TITLE} (NOV 2021)`;
    const { clauses, notRead } = read(list);
    expect(clauses.map((c) => c.status)).toEqual([PERSON]);
    expect(notRead).toHaveLength(1);
    expect(notRead[0]?.text).toBe(`${TITLE} (NOV 2021)`);
  });
});

describe('every line of the input is in the output', () => {
  const lists = [
    LINE,
    `SECTION I - CONTRACT CLAUSES\n${LINE}\n\n${LINE}`,
    'Clauses overridden by this solicitation:\n' + LINE,
    `| Clause | Title | Date |\n| ${CLAUSE} | ${TITLE} | NOV 2021 |\n| 52.204-9001 | Gate Access | JAN 2020 |`,
    `| Clause | Title | Date | Applies if checked |\n| ${CLAUSE} | ${TITLE} | NOV 2021 | [X] |`,
    '| 52.204-21 | Basic Safeguarding of Covered Contractor Information Systems | NOV 2021 |',
    '52.204-21 Basic Safeguarding of Covered Contractor Information Systems (NOV 2021) https://example.test/x',
    'a line with nothing in it',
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
  });
});
