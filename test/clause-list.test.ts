import { describe, expect, it } from 'vitest';
import type { ListedClause } from '../src/core/clause-entry.js';
import { parseClauseText as parseList } from '../src/core/clause-list.js';
import { findClauseDate, formatClauseDate } from '../src/core/clause-words.js';

/**
 * Every solicitation here is made up. The clause numbers and titles are the
 * public ones; the lists, the offices and the dates are not from any contract.
 */

const parseClauseText = (text: string): readonly ListedClause[] => parseList(text).clauses;
const notRead = (text: string): string[] =>
  parseList(text).notRead.map(({ line, text: words }) => `${line} ${words}`);
/** One line per clause: number, title, date, and the lines that were not read. */
function summary(clauses: readonly ListedClause[]): string[] {
  return clauses.map(({ number, title, date, unclear }) => {
    const cells = [number, title, date === null ? '' : formatClauseDate(date)];
    const rest = unclear.map(({ line, text }) => `not read ${line}: ${text}`);
    return [...cells, ...rest].join(' | ').replace(/[ |]+$/, '');
  });
}

describe('dates as a clause list writes them', () => {
  it.each([
    ['(NOV 2021)', 'NOV 2021'],
    ['(Nov. 2021)', 'NOV 2021'],
    ['(JUNE 2020)', 'JUN 2020'],
    ['SEPT 2006', 'SEP 2006'],
    ['Nov 8, 2021', 'NOV 2021'],
    ['JUN/2020', 'JUN 2020'],
    ['11/2021', 'NOV 2021'],
    ['11/8/2021', 'NOV 2021'],
    ['2021-11-08', 'NOV 2021'],
    ['Nov-21', 'NOV 2021'],
    ['Apr-84', 'APR 1984'],
    ['1-Oct-16', 'OCT 2016'],
    ['1 Oct 2016', 'OCT 2016'],
    ['(Oct\n2016)', 'OCT 2016'],
  ])('reads %s', (text, expected) => {
    const found = findClauseDate(text);
    expect(found === null ? null : formatClauseDate(found.date)).toBe(expected);
  });

  it.each(['marking 2021', '13/2021', 'may apply', '10/1/16', 'NOV 21', '2026-O0001'])(
    'does not read a date in %s',
    (text) => {
      expect(findClauseDate(text)).toBeNull();
    },
  );
});

describe('a plain-text clause list', () => {
  it('reads number, title and date in the common layouts', () => {
    const text = [
      'SECTION I - CONTRACT CLAUSES',
      '52.204-21  BASIC SAFEGUARDING  NOV 2021',
      'FAR 52.204-25 Prohibition on Contracting (Nov. 2021)',
      '252.204\u20137012 -- Safeguarding Covered Defense Information, (Jan 2023)',
      '52.232-33 JUN/2020 Payment by Electronic Funds Transfer',
      '52.232-39--Unenforceability of Unauthorized Obligations 06/2013',
      '5352.201-9101 Ombudsman (JUL 2023)',
    ].join('\n');
    expect(summary(parseClauseText(text))).toEqual([
      '52.204-21 | BASIC SAFEGUARDING | NOV 2021',
      '52.204-25 | Prohibition on Contracting | NOV 2021',
      '252.204-7012 | Safeguarding Covered Defense Information | JAN 2023',
      '52.232-33 | Payment by Electronic Funds Transfer | JUN 2020',
      '52.232-39 | Unenforceability of Unauthorized Obligations | JUN 2013',
      '5352.201-9101 | Ombudsman | JUL 2023',
    ]);
  });

  it('gives a clause only what is on its own line', () => {
    const text = [
      '52.204-21 Basic Safeguarding of Covered Contractor Information Systems (NOV 2021)',
      '           CONTRACTOR SYSTEMS',
    ].join('\n');
    const [clause] = parseClauseText(text);
    expect(clause?.title).toBe('Basic Safeguarding of Covered Contractor Information Systems');
    // The line below may belong to the clause above it: only a person can say.
    expect(clause?.unclear.map(({ line, text }) => `${line} ${text}`)).toEqual([
      '2 CONTRACTOR SYSTEMS',
    ]);
  });

  it('finds every number in running text, and keeps the words around it', () => {
    const clauses = parseClauseText('Comply with 52.222-26 always.\n(viii) 52.219-8 Utilization');
    expect(clauses.map((each) => [each.number, each.title])).toEqual([
      ['52.222-26', 'always'],
      ['52.219-8', 'Utilization'],
    ]);
    // Words before the number are not a title: the reader does not know what
    // they are, so the block goes to a person.
    expect(clauses[0]?.unclear.length).toBe(1);
    // The whole block goes to a person, not only the clause it stands over.
    expect(clauses[1]?.unclear.length).toBe(1);
  });

  it('marks a name that disagrees with its number', () => {
    const [conflict] = parseClauseText('FAR clause 252.204-7012');
    expect(conflict?.conflict).toContain('FAR covers Title 48 parts 1-99');
    const [cell] = parseClauseText('| DFARS | 52.204-21 | Safeguarding |');
    expect(cell?.conflict).toContain('DFARS covers Title 48 parts 200-299');
  });
});

describe('the blocks of a list', () => {
  const TITLE = 'Basic Safeguarding';

  it('cuts the list into blocks by the neutral headings alone', () => {
    const text = [
      'Clauses',
      `52.204-21 ${TITLE} (NOV 2021)`,
      'This clause is waived for this order.',
      'Provisions',
      '52.204-7 System for Award Management (NOV 2024)',
    ].join('\n');
    const clauses = parseClauseText(text);
    expect(clauses.map(({ number, unclear }) => [number, unclear.length])).toEqual([
      ['52.204-21', 1],
      ['52.204-7', 0],
    ]);
  });

  it('sends every clause of a block to a person when one line is not understood', () => {
    const text = [
      'Clauses',
      `52.204-21 ${TITLE} (NOV 2021)`,
      'This clause is waived for this order.',
      '52.204-7 System for Award Management (NOV 2024)',
    ].join('\n');
    expect(parseClauseText(text).map(({ unclear }) => unclear.length)).toEqual([1, 1]);
  });

  it('reads a table as a block of its own', () => {
    const text = [
      'Clauses',
      `52.204-21 ${TITLE} (NOV 2021)`,
      '',
      '| Clause | Title | Date |',
      '| 52.204-7 | System for Award Management | NOV 2024 |',
    ].join('\n');
    const clauses = parseClauseText(text);
    expect(clauses.map(({ number, unclear }) => [number, unclear.length])).toEqual([
      ['52.204-21', 0],
      ['52.204-7', 0],
    ]);
  });

  it('counts the text around a table for the table as well', () => {
    const text = [
      '| Clause | Title | Date |',
      '| 52.204-7 | System for Award Management | NOV 2024 |',
      'This clause is waived for this order.',
    ].join('\n');
    expect(parseClauseText(text).map(({ unclear }) => unclear.length)).toEqual([1]);
  });
});

describe('a table of clauses', () => {
  const TITLE = 'Basic Safeguarding of Covered Contractor Information Systems';

  it('reads a table by its header, and by the look of the cells without one', () => {
    const text = [
      '| No | Name | Date |',
      '| --- | --- | --- |',
      `| 52.204-21 | ${TITLE} | NOV 2021 |`,
    ].join('\n');
    expect(summary(parseClauseText(text))).toEqual([`52.204-21 | ${TITLE} | NOV 2021`]);
  });

  it.each([
    ['| Clause | Title | Date |', 'a table with a header row'],
    ['| No. | Name | Date |', 'a table with close spellings'],
    ['| Clause | Title | Date |\n| --- | --- | --- |', 'a table with a rule row'],
  ])('reads %s: %s', (header) => {
    const text = [`${header}`, `| 52.204-21 | ${TITLE} | NOV 2021 |`].join('\n');
    expect(summary(parseClauseText(text))).toEqual([`52.204-21 | ${TITLE} | NOV 2021`]);
  });

  it('reads a header row of a plain-text table', () => {
    const text = ['Number   Title   Date', '52.204-21   Basic Safeguarding   NOV 2021'].join('\n');
    expect(summary(parseClauseText(text))).toEqual(['52.204-21 | Basic Safeguarding | NOV 2021']);
  });

  it('reads a table without a header row by the look of its cells', () => {
    const text = `| 52.204-21 | ${TITLE} | NOV 2021 |`;
    expect(summary(parseClauseText(text))).toEqual([`52.204-21 | ${TITLE} | NOV 2021`]);
  });

  it.each([
    ['by reference', 'a cell that only says by reference'],
    ['Basic', 'a cell that only says Basic'],
    ['(End of clause)', 'a cell that ends the clause'],
    ['(41 U.S.C. 4704)', 'a cell that names a statute'],
    ['Alt I', 'a cell that names an alternate'],
  ])('never reads %s as a title: %s', (cell) => {
    const text = [`| 52.204-21 | ${TITLE} | NOV 2021 | ${cell} |`].join('\n');
    expect(parseClauseText(text).map(({ unclear }) => unclear.length)).toEqual([1]);
  });

  it('never reads a cell of a column it does not know', () => {
    const text = [
      '| Clause | Title | Date | Alt |',
      `| 52.204-21 | ${TITLE} | NOV 2021 | I |`,
    ].join('\n');
    // The header row names a column the reader does not know, and the row
    // below it cannot be read.
    expect(parseClauseText(text).map(({ unclear }) => unclear.length)).toEqual([2]);
  });

  it('allows an empty cell only under a header it knows', () => {
    const known = ['| Clause | Title | Date |', `| 52.204-21 | ${TITLE} | |`].join('\n');
    expect(parseClauseText(known).map(({ unclear }) => unclear.length)).toEqual([0]);
    const unknown = [
      '| Clause | Title | Date | Applied |',
      `| 52.204-21 | ${TITLE} | NOV 2021 | |`,
    ].join('\n');
    // The header names a column the reader does not know, and the row below it
    // has an empty cell in it.
    expect(parseClauseText(unknown).map(({ unclear }) => unclear.length)).toEqual([2]);
  });
});

describe('clause numbers as files spell them', () => {
  it.each([
    ['252.204-\n7012', '252.204-7012'],
    ['252.204\n-7012', '252.204-7012'],
    ['52.\n204-21', '52.204-21'],
    ['52.204 -21', '52.204-21'],
    ['52.204\u200b-21', '52.204-21'],
    ['52.204\u00ad21', '52.204-21'],
    ['52.204\u201421', '52.204-21'],
    ['\uff15\uff12.204\uff0d21', '52.204-21'],
    ['I.2.52.204-21', '52.204-21'],
    ['1.52.204-7', '52.204-7'],
    ['FAR52.204-21', '52.204-21'],
    ['752.7001', '752.7001'],
    ['970.5232-2', '970.5232-2'],
    ['[Title](https://example.test/52.204-21)', '52.204-21'],
    ['Page 52\n52.204-21', '52.204-21'],
    ['Page 52 of 97\n52.204-21', '52.204-21'],
    ['FAR PART 52\n52.204-21', '52.204-21'],
    ['See FAR Part 52.\n52.204-21', '52.204-21'],
    ['W52P1J-21-R-18\n52.204-21', '52.204-21'],
  ])('reads %j', (text, number) => {
    expect(parseClauseText(text).map((clause) => [clause.number, clause.readable])).toEqual([
      [number, true],
    ]);
  });

  it.each([
    '52.2O4-21',
    '52,204-21',
    '52.204.21',
    '52204-21',
    '252-204-7012',
    '5 2.204-7',
    '52.2 04-7',
    '52 .204-7',
    '52..204-7',
    '252.20-7012',
    '25.204-7012',
    '52.204',
    '52.204-XX',
    '52.204-21000',
    '52.204-21-1',
    '970.5232',
    '53.204-21',
    '25.204-21',
    '225.204-7012',
    '5.204-21',
    '53.204-7',
  ])('reports %s as something it could not read', (text) => {
    const found = parseClauseText(`${text} Title`);
    expect(found.map((clause) => [clause.number, clause.readable])).toEqual([[text, false]]);
  });

  it('leaves money, telephone numbers, dates and other citations alone', () => {
    const text =
      '16.203-4 4.1903 38.101 $52,204 $1,252.25 (555) 252-2047 5/2/2024 Part 52.2 38 CFR 4.130';
    expect(parseClauseText(text)).toEqual([]);
  });
});

describe('a Markdown clause list', () => {
  it('reads bullets, emphasis and links', () => {
    expect(
      summary(parseClauseText('- **52.204-25** [Prohibition](https://example.test/a) (NOV 2021)')),
    ).toEqual(['52.204-25 | Prohibition | NOV 2021']);
  });
});

describe('a hostile or very long file', () => {
  it('returns a long list whole', () => {
    const lines = Array.from(
      { length: 5_000 },
      (_, i) => `52.2${String(i % 100).padStart(2, '0')}-${i + 1} Title ${i}`,
    );
    expect(parseClauseText(lines.join('\n'))).toHaveLength(5_000);
  });

  it.each([
    '52.204-21 ',
    '52.',
    '(',
    '[',
    '](',
    '|',
    'a|',
    '52.204-21|',
    '*',
    ' ',
    '\n',
    '-',
    'alt ',
    'alternate i ',
    '(NOV ',
    '(deviation ',
    '1/',
    '2021-',
    'FAR ',
    '52.204-21\nalt i\n',
    '52.204-\n',
    '52.2O4-21 ',
    '52.204-21\n\n',
    '52.204-21; ',
    '(1 U.S.C. 2(',
    'alternates i, ii and iii ',
    'a\n\n',
    'section i ',
    'clause no. ',
    '# deviations:\n52.204-21\n',
    '| title | number |\n',
    '10/1/16 ',
    '_*_',
    '<a ',
    'https:',
    '\u200b',
  ])('reads 200,000 characters of %j in linear time', (unit) => {
    const text = unit.repeat(Math.ceil(200_000 / unit.length)).slice(0, 200_000);
    const started = performance.now();
    parseClauseText(text);
    parseClauseText(`52.204-21 ${text}`);
    parseClauseText(`${text} 52.204-21 Title (NOV 2021)`);
    // A quadratic scan of this size takes minutes; this bound is for slow machines.
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it.each([
    ['one line', `${'52.204-21, '.repeat(15_000)}52.204-7 ${'word '.repeat(10_000)}`],
    ['one table row', `| ${'52.204-21 '.repeat(15_000)}|${' word |'.repeat(10_000)}`],
    ['one long table entry', `| 52.204-21 | a |\n${'| | b |\n'.repeat(30_000)}`],
  ])('shares the words of %s out in linear time', (_, text) => {
    const started = performance.now();
    parseClauseText(text);
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it('drops control characters, so a title cannot drive a terminal', () => {
    const [clause] = parseClauseText('52.204-21 Basic\u001b[31m Safeguarding\u0007');
    expect(clause?.title).toBe('Basic [31m Safeguarding');
  });
});

describe('the place of every line', () => {
  it('reports what belongs to no clause, with its line', () => {
    const text = `Offer due Friday.\n\nPage 1 of 9\n\n52.204-21 A\n\nFirst.\n\nSecond.\nThird.`;
    expect(notRead(text)).toEqual([
      '1 Offer due Friday.',
      '5 52.204-21 A',
      '7 First.',
      '9 Second.',
      '10 Third.',
    ]);
  });

  it('is with a clause, a neutral shape, or in the report, for any mix of lines', () => {
    // `@` becomes a word that is found nowhere else.
    const shapes =
      '- 6 -|7|Page 52|Page 52 of 97|FAR PART 52|DFARS PART 252|---|(End of clause)|SECTION I - CONTRACT CLAUSES|# FAR Clauses|The following clauses are incorporated by reference:'.split(
        '|',
      );
    const rows = ['| --- | --- |', '| Clause | Title | Type | Alt | Deviation |'];
    const words = [
      ...['@', '@:', '# @', '(@)', '~~@~~', '☒ @', 'Alternate I of @', 'Alternate @', '1. @ 2021'],
      ...['This clause is waived @.', 'Section H tailors @ of this clause.', 'W52P1J-21-R-@'],
      ...['Deviations to @ clauses', 'https://example.test/@', '[@](https://example.test/a)'],
      ...['| | @ |', '| @ | N/A | |', '| | | | | @ |', '| | | @ |', '| Clause | Title | @ |'],
    ];
    const numbers = [
      ...['52.204-21', '52.204-21 @', 'X 52.204-21 @ (NOV 2021)', '@ 52.204-21', '52.204-\n21 @'],
      ...['52.204-21, 52.204-7', '52.204-21 and 52.204-7 @', '53.204-21 @', '52.2O4-21 (@)'],
      ...['| 52.204-21 | @ | NOV 2021 |', '| 52.204-21 | A | @ | | |', '| 52.204-21 | | | | @ |'],
    ];
    let seed = 7;
    const pick = <Item>(items: readonly Item[]): Item => {
      seed = (seed * 48_271) % 2_147_483_647;
      return items[seed % items.length] as Item;
    };
    const kinds = [[''], shapes, rows, words, words, numbers, numbers];
    for (let round = 0; round < 3_000; round += 1) {
      const lines = Array.from({ length: 12 }, (_, at) =>
        pick(pick(kinds)).replace('@', `zq${at}z`),
      );
      const text = lines.join('\n');
      const list = parseList(text);
      const report = list.notRead.map((line) => line.text);
      const kept = [
        ...list.clauses.map((clause) => clause.title),
        ...list.clauses.flatMap((clause) => clause.unclear.map(({ text }) => text)),
      ].join('\n');
      const lost = [...text.matchAll(/zq\d+z/g)].filter(
        ([word]) => !kept.includes(word) && !report.some((line) => line.includes(word)),
      );
      expect({ text, lost }).toEqual({ text, lost: [] });
    }
  });
});
