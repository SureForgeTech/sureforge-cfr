import { afterAll, describe, expect, it } from 'vitest';
import { parseClauseText } from '../src/core/clause-list.js';
import { checkClauses, type ClauseRow } from '../src/core/clause-report.js';
import { parseTitleXml } from '../src/core/xml.js';
import { openTempStore } from './helpers.js';

/**
 * The five faults of the reader, with a solicitation made up for each.
 *
 * The index holds shortened, made-up copies of clause sections, put through
 * the real parser, so that the title line and the alternates look the way the
 * sync stores them. Nothing here is from a real contract.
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
</DIV5></DIV3></DIV1></ECFR>`;

const temp = openTempStore({
  sections: parseTitleXml(XML).map((row) => ({ ...row, title: 48 })),
});
temp.store.setMeta('title.48.issue_date', '2026-12-01');
afterAll(() => temp.cleanup());

const TITLE = 'Basic Safeguarding of Covered Contractor Information Systems';
const LINE = `52.204-21 ${TITLE} (NOV 2021)`;

const check = (list: string) => checkClauses(temp.store, parseClauseText(list));
function only(list: string): ClauseRow {
  const { clauses } = check(list);
  expect(clauses).toHaveLength(1);
  return clauses[0] as ClauseRow;
}

describe('fault 1: an X under a column headed "No" is dropped', () => {
  const list = ['| Clause | Title | Date | No |', `| 52.204-21 | ${TITLE} | NOV 2021 | X |`].join(
    '\n',
  );

  it('keeps the X, and does not call the clause a match', () => {
    const row = only(list);
    expect(row.status).toBe('needs a person to look');
    expect(row.note).toContain('X');
  });

  it('shows the header the reader guessed the columns from', () => {
    expect(only(list).note).toContain('read by guesswork');
  });
});

describe('fault 2: a table header such as "Deviation Clause" is swallowed', () => {
  const list = [
    '| Clause | Title | Date | Deviation Clause |',
    `| 52.204-21 | ${TITLE} | NOV 2021 | |`,
  ].join('\n');

  it('shows the header, and does not call the clause a match', () => {
    const row = only(list);
    expect(row.status).toBe('needs a person to look');
    expect(row.note).toContain('Deviation Clause');
  });
});

describe('fault 3: an empty check box beside or after a clause is dropped', () => {
  it.each([
    ['before the number', `[ ] ${LINE}`],
    ['after the number', `${LINE} [ ]`],
    ['after the title', `52.204-21 ${TITLE} [ ] (NOV 2021)`],
  ])('keeps the box %s, and does not call the clause a match', (_, list) => {
    const row = only(list);
    expect(row.status).toBe('needs a person to look');
    expect(row.note).toMatch(/\[ \]|mark/);
  });
});

describe('fault 4: a "Deviations" heading is lost when a neutral subheading follows it', () => {
  const list = ['## Deviations', 'List of Deviations', LINE].join('\n');

  it('keeps the heading over the clause', () => {
    const row = only(list);
    expect(row.note).toContain('## Deviations');
    expect(row.status).toBe('needs a person to look');
  });

  it('keeps it when a neutral subheading follows it under a clause', () => {
    const list = [
      LINE,
      '## Deviations:',
      'Part 1',
      '52.204-7 System for Award Management (NOV 2024)',
    ].join('\n');
    const row = check(list).clauses.find((each) => each.clause === '52.204-7');
    expect(row?.note).toContain('## Deviations');
    expect(row?.status).toBe('needs a person to look');
  });
});

describe('fault 5: a long line of colons', () => {
  it.each([10_000, 20_000, 40_000])('reads %i colons in time in proportion to its size', (n) => {
    const text = ':'.repeat(n);
    const started = performance.now();
    parseClauseText(text);
    const took = performance.now() - started;
    // A quadratic scan of this size takes minutes; this bound is for slow machines.
    expect(took).toBeLessThan(2_000);
  });

  it('grows in line with the size of the file, and not faster', () => {
    const time = (n: number): number => {
      const text = ':'.repeat(n);
      const started = performance.now();
      parseClauseText(text);
      parseClauseText(`52.204-21 ${text}`);
      parseClauseText(`${text} 52.204-21 Title (NOV 2021)`);
      return performance.now() - started;
    };
    const small = time(10_000);
    const large = time(40_000);
    // Four times the size may not cost four times the time; a quadratic scan
    // would cost sixteen times as much.
    expect(large).toBeLessThan(Math.max(small * 3, 250));
  });

  it('reads the other patterns of the reader the same way', () => {
    const units = [
      '52.204-21 ',
      '52.',
      '(',
      '[',
      '|',
      'a|',
      '*',
      ' ',
      '-',
      'alt ',
      '(NOV ',
      '1/',
      'FAR ',
      'a:b:c',
      '::',
      ':alt:',
    ];
    for (const unit of units) {
      const time = (n: number): number => {
        const text = unit.repeat(Math.ceil(n / unit.length)).slice(0, n);
        const started = performance.now();
        parseClauseText(text);
        parseClauseText(`52.204-21 ${text}`);
        parseClauseText(`${text} 52.204-21 Title (NOV 2021)`);
        return performance.now() - started;
      };
      const small = time(10_000);
      const large = time(40_000);
      expect({ unit, large, bound: Math.max(small * 3, 250) }).toEqual({
        unit,
        large: expect.any(Number),
        bound: expect.any(Number),
      });
      expect(large).toBeLessThan(Math.max(small * 3, 250));
    }
  });
});

describe('only the written-down layouts may be called a match', () => {
  it.each([
    ['a clause line', LINE],
    ['a clause line with the title on the next line', `52.204-21 ${TITLE}\n  (NOV 2021)`],
    ['a table row with no header row', `| 52.204-21 | ${TITLE} | NOV 2021 |`],
    [
      'a table row whose columns are read as written',
      `| Clause | Title | Date |\n| 52.204-21 | ${TITLE} | NOV 2021 |`,
    ],
  ])('calls %s a match', (_, list) => {
    expect(only(list).status).toBe('match');
  });

  it.each([
    ['a mark before the number', `[X] ${LINE}`],
    ['an empty box after the number', `${LINE} [ ]`],
    [
      'a column the reader had to interpret',
      `| Clause | Title | Date | Alt |\n| 52.204-21 | ${TITLE} | NOV 2021 | I |`,
    ],
    ['a heading over the clause', `# Tailored clauses\n${LINE}`],
    ['two clauses on one line', `${LINE}; 52.204-21 ${TITLE}`],
    [
      'a table with a column the reader had to interpret',
      `| Clause | Title | Date | Section |\n| 52.204-21 | ${TITLE} | NOV 2021 | I.2 |`,
    ],
  ])('does not call %s a match', (_, list) => {
    const row = only(list);
    expect(row.status).not.toBe('match');
    expect(row.status).toBe('needs a person to look');
  });
});

describe('no line is lost', () => {
  it('reports every line that looks like a clause, or counts it as not read', () => {
    const text = [
      '| Clause | Title | Date | No |',
      `| 52.204-21 | ${TITLE} | NOV 2021 | X |`,
      '',
      '| | | | |',
      '## Deviations',
      'List of Deviations',
      `52.204-21 ${TITLE} (NOV 2021) [ ]`,
      '',
      'a note that goes with no clause',
    ].join('\n');
    const list = parseClauseText(text);
    const report = checkClauses(temp.store, list);
    const said = [
      ...list.clauses.flatMap((clause) => [
        ...clause.details.words,
        ...clause.details.unread,
        clause.mark ?? '',
      ]),
      ...list.notRead.map(({ text }) => text),
      ...report.clauses.flatMap((row) => [row.note ?? '', row.listedTitle ?? '']),
    ].join('\n');
    for (const word of ['X', '[ ]', 'Deviations', 'a note that goes with no clause']) {
      expect({ word, said: said.includes(word) }).toEqual({ word, said: true });
    }
  });
});
