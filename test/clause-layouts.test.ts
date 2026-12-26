import { afterAll, describe, expect, it } from 'vitest';
import { parseClauseCsv, parseClauseText } from '../src/core/clause-list.js';
import { checkClauses, type ClauseRow } from '../src/core/clause-report.js';
import { parseTitleXml } from '../src/core/xml.js';
import { openTempStore } from './helpers.js';

/**
 * The block rule: a clause is called `same_as_index` only when the number,
 * the title and the date are the same as the ones the index holds, and when
 * nothing in its block was left unread. The lists here are made up, and the
 * index holds shortened, made-up copies of clause sections put through the
 * real parser.
 */

const section = (citation: string, heading: string, body: string): string =>
  `<DIV8 N="${citation}" TYPE="SECTION"><HEAD>§ ${citation} ${heading}</HEAD>${body}</DIV8>`;

const XML = `<ECFR><DIV1 N="48" TYPE="TITLE"><HEAD>Title 48</HEAD><DIV3 N="1" TYPE="CHAPTER"><HEAD>Chapter 1</HEAD><DIV5 N="52" TYPE="PART"><HEAD>Part 52</HEAD>
${section(
  '52.204-21',
  'Basic Safeguarding of Covered Contractor Information Systems.',
  '<P>As prescribed in 4.1903, insert the following clause:</P><EXTRACT><HD1>Basic Safeguarding of Covered Contractor Information Systems (NOV 2021)</HD1><P>(a) <I>Definitions.</I> As used in this clause.</P><P>(b) See FAR 1.1 (JAN 1999)</P><FP>(End of clause)</FP></EXTRACT>',
)}
${section(
  '52.204-7',
  'System for Award Management.',
  '<P>As prescribed in 4.1105, insert the following clause:</P><HD1>System for Award Management (NOV 2024)</HD1><P>(a) Text.</P><FP>(End of clause)</FP>',
)}
${section(
  '52.219-9',
  'Small Business Subcontracting Plan.',
  '<P>As prescribed, insert the following clause:</P><HD1>Small Business Subcontracting Plan (SEP 2023)</HD1><P>(a) Text.</P>',
)}
${section(
  '52.232-33',
  'Payment by Electronic Funds Transfer.',
  '<P>As prescribed, insert the following clause:</P><HD1>Payment by Electronic Funds Transfer (JUN 2020)</HD1><P>(a) Text.</P>',
)}
${section(
  '52.232-39',
  'Unenforceability of Unauthorized Obligations.',
  '<P>As prescribed, insert the following clause:</P><HD1>Unenforceability of Unauthorized Obligations (JUN 2013)</HD1><P>(a) Text.</P>',
)}
${section(
  '52.203-6',
  'Restrictions on Sales.',
  '<P>As prescribed, insert the following clause:</P><HD1>Restrictions on Sales (JUN 2020)</HD1><P>(a) Text.</P>',
)}
</DIV5></DIV3></DIV1></ECFR>`;

const temp = openTempStore({
  sections: parseTitleXml(XML).map((row) => ({ ...row, title: 48 })),
});
temp.store.setMeta('title.48.issue_date', '2026-12-01');
afterAll(() => temp.cleanup());

const TITLE = 'Basic Safeguarding of Covered Contractor Information Systems';

/** The clean lists: they must still be called the same as the index. */
const CLEAN = [`52.204-21 ${TITLE} (NOV 2021)`, '52.204-7 System for Award Management (NOV 2024)'];

const check = (list: string) => checkClauses(temp.store, parseClauseText(list));
const checkCsv = (list: string) => checkClauses(temp.store, parseClauseCsv(list));

function only(list: string): ClauseRow {
  const { clauses } = check(list);
  expect(clauses).toHaveLength(1);
  return clauses[0] as ClauseRow;
}

/** The headings that say nothing about the clauses under them. */
const NEUTRAL = 'Clauses';

describe('a clean list is still called the same as the index', () => {
  it('calls a plain list under a neutral heading the same as the index', () => {
    const list = [NEUTRAL, ...CLEAN].join('\n');
    expect(check(list).clauses.map((row) => row.status)).toEqual([
      'same_as_index',
      'same_as_index',
    ]);
  });

  it('calls a table with only the number, the title and the date the same as the index', () => {
    const list = [
      '| Clause | Title | Date |',
      `| 52.204-21 | ${TITLE} | NOV 2021 |`,
      '| 52.204-7 | System for Award Management | NOV 2024 |',
    ].join('\n');
    expect(check(list).clauses.map((row) => row.status)).toEqual([
      'same_as_index',
      'same_as_index',
    ]);
  });

  it('calls a table with no header row the same as the index', () => {
    const list = [
      `| 52.204-21 | ${TITLE} | NOV 2021 |`,
      '| 52.204-7 | System for Award Management | NOV 2024 |',
    ].join('\n');
    expect(check(list).clauses.map((row) => row.status)).toEqual([
      'same_as_index',
      'same_as_index',
    ]);
  });

  it('calls a table with close spellings of the headers the same as the index', () => {
    const list = ['| No | Name | Date |', `| 52.204-21 | ${TITLE} | NOV 2021 |`].join('\n');
    expect(check(list).clauses.map((row) => row.status)).toEqual(['same_as_index']);
  });

  it('calls a list under a neutral label the same as the index', () => {
    for (const heading of ['DFARS PART 252', 'FAR PART 52', 'Section H']) {
      const list = [heading, ...CLEAN].join('\n');
      expect(check(list).clauses.map((row) => row.status)).toEqual([
        'same_as_index',
        'same_as_index',
      ]);
    }
  });
});

describe('the cases of the independent review', () => {
  it.each([
    ['an empty cell under a column the reader does not know', ''],
    ['a checked box under it', '[X]'],
    ['an empty box under it', '[ ]'],
    ['a ticked box under it', '☑'],
    ['the word Yes under it', 'Yes'],
  ])('never calls a clause of a table with such a column the same as the index: %s', (_, cell) => {
    const list = [
      '| Clause | Title | Date | Applies if checked |',
      `| 52.204-21 | ${TITLE} | NOV 2021 | ${cell} |`,
    ].join('\n');
    const row = only(list);
    expect(row.status).toBe('needs a person to look');
    expect(row.note).toContain('Applies if checked');
  });

  it.each(['Used in this RFP', 'Remarks', 'Section', 'Type', 'Included', 'Version'])(
    'never calls a clause of a table with the column %s the same as the index',
    (name) => {
      const list = [
        `| Clause | Title | Date | ${name} |`,
        `| 52.204-21 | ${TITLE} | NOV 2021 | |`,
      ].join('\n');
      expect(only(list).status).toBe('needs a person to look');
    },
  );

  it('never calls a clause of a CSV with such a column the same as the index', () => {
    for (const cell of ['', 'Yes']) {
      const list = ['Clause,Title,Date,Applied', `52.204-21,${TITLE},NOV 2021,${cell}`].join('\n');
      const { clauses } = checkCsv(list);
      expect(clauses).toHaveLength(1);
      expect(clauses[0]?.status).toBe('needs a person to look');
    }
  });

  it.each([
    ['without a blank line', 'Clauses overridden by this solicitation:'],
    ['with a blank line', 'Clauses overridden by this solicitation:\n'],
  ])('never calls a clause under a heading the reader does not know the same: %s', (_, heading) => {
    const list = [heading, ...CLEAN].join('\n');
    expect(check(list).clauses.map((row) => row.status)).toEqual([
      'needs a person to look',
      'needs a person to look',
    ]);
  });

  it('quotes the heading it did not understand', () => {
    const list = ['Clauses overridden by this solicitation:', ...CLEAN].join('\n');
    expect(check(list).clauses[0]?.note).toContain('Clauses overridden by this solicitation');
  });
});

/** The things the reader cannot understand, put into a list that is clean. */
const UNKNOWN: readonly string[] = [
  'Zorblax',
  'shall be used in this order',
  'Clauses overridden by this solicitation:',
  'Clauses deleted by this solicitation:',
  '## Deviations',
  'SECTION X - SPECIAL CONDITIONS',
  'The contractor shall furnish the following:',
  'Part 1',
  '[X]',
  '[ ]',
  '☐',
  '¹',
];

/** The clean lines the unknown thing is put into, one clause each. */
const BASES: readonly string[] = [
  `52.204-21 ${TITLE} (NOV 2021)`,
  '52.204-7 System for Award Management (NOV 2024)',
  '52.219-9 Small Business Subcontracting Plan (SEP 2023)',
  '52.232-33 Payment by Electronic Funds Transfer (JUN 2020)',
  '52.232-39 Unenforceability of Unauthorized Obligations (JUN 2013)',
  '52.203-6 Restrictions on Sales (JUN 2020)',
];

/**
 * Every place in a clause line where something unknown could stand, and the
 * line that comes from it.
 */
function variants(base: string, unknown: string): readonly string[] {
  const number = /^([\d.]+)/.exec(base)?.[1] ?? base;
  const title = base.slice(number.length).replace(/\s*\([^)]*\)\s*$/, '');
  const date = /\(([^)]*)\)\s*$/.exec(base)?.[1] ?? '';
  const at = (text: string, mark: string): string => text.replace(mark, `${unknown} ${mark}`);
  return [
    `${unknown}\n${base}`,
    `${unknown} ${base}`,
    at(base, number),
    at(base, title),
    `${number} ${unknown} ${title} (${date})`,
    `${base} ${unknown}`,
    `${base}\n${unknown}`,
  ];
}

describe('a list with something unknown in it', () => {
  it('is never called the same as the index, in every place the unknown thing can stand', () => {
    let count = 0;
    for (const base of BASES) {
      for (const unknown of UNKNOWN) {
        for (const list of variants(base, unknown)) {
          count += 1;
          const { clauses } = check(list);
          expect(clauses.length).toBeGreaterThan(0);
          for (const row of clauses) {
            expect({ list, clause: row.clause, status: row.status }).toEqual({
              list,
              clause: row.clause,
              status: expect.not.stringMatching(/^same_as_index$/),
            });
          }
        }
      }
    }
    expect(count).toBeGreaterThanOrEqual(500);
  });

  it('is never called the same as the index when the unknown thing stands over the whole list', () => {
    for (const unknown of UNKNOWN) {
      const list = [unknown, ...CLEAN].join('\n');
      expect(check(list).clauses.map((row) => row.status)).toEqual([
        'needs a person to look',
        'needs a person to look',
      ]);
    }
  });

  it('is never called the same as the index when the table has a column the reader does not know', () => {
    for (const name of [
      'Applied',
      'Applies if checked',
      'Used in this RFP',
      'Remarks',
      'Notes',
      'Section',
      'Type',
      'Included',
      'Version',
      'Deviation',
    ]) {
      const list = [
        `| Clause | Title | Date | ${name} |`,
        `| 52.204-21 | ${TITLE} | NOV 2021 | |`,
      ].join('\n');
      expect(only(list).status).toBe('needs a person to look');
    }
  });

  it('is never called the same as the index when a table without a header has a cell it cannot read', () => {
    for (const cell of ['', '—', '-', 'X', '[X]', 'Yes']) {
      const list = [`| 52.204-21 | ${TITLE} | NOV 2021 | ${cell} |`].join('\n');
      expect(only(list).status).toBe('needs a person to look');
    }
  });
});

/** The headings that cut a list into blocks. */
const HEADINGS = ['Clauses', 'Provisions'];

/** The block a line stands in: the text is cut by the neutral headings alone. */
function blockOf(lines: readonly string[], line: number): number {
  let block = 0;
  for (const [at, each] of lines.entries()) {
    if (at + 1 === line) return block;
    if (HEADINGS.includes(each.trim())) block += 1;
  }
  return block;
}

/** The clean lists the unknown sentence is put into. */
const LISTS: readonly (readonly string[])[] = [
  ['Clauses', ...CLEAN],
  CLEAN,
  ['Clauses', ...CLEAN, 'Provisions', '52.219-9 Small Business Subcontracting Plan (SEP 2023)'],
];

/** The sentences that are not a title, a date or a number. */
const SENTENCES: readonly string[] = [
  'Offers are due Friday.',
  'This clause is waived for this order.',
  'Clauses overridden by this solicitation:',
  'The contractor shall furnish the following:',
  'Part 1',
  'This clause is deleted from this solicitation',
  'Not applicable to this order.',
  'This clause is reserved',
  'The following clauses apply to this order:',
  'Section H tailors paragraph (b) of this clause.',
  'See FAR Part 52.',
  'Deviations to 52.204-21 clauses',
];

/**
 * Every place an unknown sentence can stand in a clean list: before it, after
 * it, between any two lines, with and without a blank line, and with and
 * without a colon.
 */
function* sentencesInLists(): Generator<{ list: string; at: number }> {
  for (const list of LISTS) {
    for (const sentence of SENTENCES) {
      for (const colon of ['', ':']) {
        for (let at = 0; at <= list.length; at += 1) {
          for (const blankBefore of [false, true]) {
            for (const blankAfter of [false, true]) {
              const lines = [...list.slice(0, at)];
              if (blankBefore) lines.push('');
              lines.push(`${sentence}${colon}`);
              const atLine = lines.length;
              if (blankAfter) lines.push('');
              lines.push(...list.slice(at));
              yield { list: lines.join('\n'), at: atLine };
            }
          }
        }
      }
    }
  }
}

describe('an unknown sentence anywhere in a clean list', () => {
  it('leaves no clause of its block called the same as the index', () => {
    let count = 0;
    for (const { list, at } of sentencesInLists()) {
      count += 1;
      const lines = list.split('\n');
      const block = blockOf(lines, at);
      const { clauses } = check(list);
      expect(clauses.length).toBeGreaterThan(0);
      for (const row of clauses) {
        const inBlock = blockOf(lines, row.line) === block;
        expect({ list, clause: row.clause, status: row.status, inBlock }).toEqual({
          list,
          clause: row.clause,
          // The block of the sentence goes to a person; the other blocks do not.
          status: inBlock ? expect.not.stringMatching(/^same_as_index$/) : 'same_as_index',
          inBlock,
        });
      }
    }
    expect(count).toBeGreaterThanOrEqual(1_000);
  });

  it('leaves no clause of a table called the same as the index', () => {
    let count = 0;
    for (const sentence of SENTENCES) {
      for (const colon of ['', ':']) {
        for (const at of [0, 1, 2, 3, 4]) {
          count += 1;
          const rows = [
            '| Clause | Title | Date |',
            `| 52.204-21 | ${TITLE} | NOV 2021 |`,
            `| Note 1 | ${sentence}${colon} | |`,
          ];
          rows.splice(at, 0, `| ${sentence}${colon} | | |`);
          const list = rows.join('\n');
          const { clauses } = check(list);
          expect(clauses.length).toBeGreaterThan(0);
          for (const clause of clauses) {
            expect({ list, status: clause.status }).toEqual({
              list,
              status: expect.not.stringMatching(/^same_as_index$/),
            });
          }
        }
      }
    }
    expect(count).toBeGreaterThanOrEqual(100);
  });

  it('still answers for the clean block of a file with two blocks', () => {
    const list = [
      'Clauses',
      `52.204-21 ${TITLE} (NOV 2021)`,
      'Provisions',
      '52.204-7 System for Award Management (NOV 2024)',
      'This clause is waived for this order.',
    ].join('\n');
    const { clauses } = check(list);
    expect(clauses.map((row) => [row.clause, row.status])).toEqual([
      ['52.204-21', 'same_as_index'],
      ['52.204-7', 'needs a person to look'],
    ]);
  });
});
