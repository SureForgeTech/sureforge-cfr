import { afterAll, describe, expect, it } from 'vitest';
import { parseClauseCsv, parseClauseText } from '../src/core/clause-list.js';
import { checkClauses, type ClauseRow } from '../src/core/clause-report.js';
import { parseTitleXml } from '../src/core/xml.js';
import { openTempStore } from './helpers.js';

/**
 * The round rule: a clause is called a match only when everything that can
 * qualify it is understood. The lists here are made up, and the index holds
 * shortened, made-up copies of clause sections put through the real parser.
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
  '52.225-1',
  'Buy American—Supplies.',
  '<P>As prescribed, insert the following clause:</P><HD1>BUY AMERICAN—SUPPLIES—BASIC (FEB 2024)</HD1><P>(a) Text.</P>',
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

/** The clean lists: they must still be called a match. */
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

describe('a clean list is still called a match', () => {
  it('calls a plain list under a neutral heading a match', () => {
    const list = [NEUTRAL, ...CLEAN].join('\n');
    expect(check(list).clauses.map((row) => row.status)).toEqual(['match', 'match']);
  });

  it('calls a table with only the number, the title and the date a match', () => {
    const list = [
      '| Clause | Title | Date |',
      `| 52.204-21 | ${TITLE} | NOV 2021 |`,
      '| 52.204-7 | System for Award Management | NOV 2024 |',
    ].join('\n');
    expect(check(list).clauses.map((row) => row.status)).toEqual(['match', 'match']);
  });

  it('calls a table with no header row a match', () => {
    const list = [
      `| 52.204-21 | ${TITLE} | NOV 2021 |`,
      '| 52.204-7 | System for Award Management | NOV 2024 |',
    ].join('\n');
    expect(check(list).clauses.map((row) => row.status)).toEqual(['match', 'match']);
  });
});

describe('the cases of the independent review', () => {
  it.each([
    ['an empty cell under a column the reader does not know', ''],
    ['a checked box under it', '[X]'],
    ['an empty box under it', '[ ]'],
    ['a ticked box under it', '☑'],
    ['the word Yes under it', 'Yes'],
  ])('never calls a clause of a table with such a column a match: %s', (_, cell) => {
    const list = [
      '| Clause | Title | Date | Applies if checked |',
      `| 52.204-21 | ${TITLE} | NOV 2021 | ${cell} |`,
    ].join('\n');
    const row = only(list);
    expect(row.status).toBe('needs a person to look');
    expect(row.note).toContain('Applies if checked');
  });

  it.each(['Used in this RFP', 'Remarks', 'Section', 'Type', 'Included', 'Version'])(
    'never calls a clause of a table with the column %s a match',
    (name) => {
      const list = [
        `| Clause | Title | Date | ${name} |`,
        `| 52.204-21 | ${TITLE} | NOV 2021 | |`,
      ].join('\n');
      expect(only(list).status).toBe('needs a person to look');
    },
  );

  it('never calls a clause of a CSV with such a column a match', () => {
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
  ])('never calls a clause under a heading the reader does not know a match: %s', (_, heading) => {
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
  it('is never called a match, in every place the unknown thing can stand', () => {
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
              status: expect.not.stringMatching(/^match$/),
            });
          }
        }
      }
    }
    expect(count).toBeGreaterThanOrEqual(500);
  });

  it('is never called a match when the unknown thing stands over the whole list', () => {
    for (const unknown of UNKNOWN) {
      const list = [unknown, ...CLEAN].join('\n');
      expect(check(list).clauses.map((row) => row.status)).toEqual([
        'needs a person to look',
        'needs a person to look',
      ]);
    }
  });

  it('is never called a match when the table has a column the reader does not know', () => {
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

  it('is never called a match when a table without a header has a cell it cannot read', () => {
    for (const cell of ['', '—', '-', 'X', '[X]', 'Yes']) {
      const list = [`| 52.204-21 | ${TITLE} | NOV 2021 | ${cell} |`].join('\n');
      expect(only(list).status).toBe('needs a person to look');
    }
  });
});
