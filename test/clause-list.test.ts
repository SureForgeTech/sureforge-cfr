import { describe, expect, it } from 'vitest';
import type { ListedClause } from '../src/core/clause-entry.js';
import { parseClauseText } from '../src/core/clause-list.js';
import { findClauseDate, formatClauseDate } from '../src/core/clause-words.js';

/**
 * Every solicitation here is made up. The clause numbers and titles are the
 * public ones; the lists, the offices and the dates are not from any contract.
 */

/** One line per clause: number, then `runs of words | date | alternates | unread`. */
function summary(clauses: readonly ListedClause[]): string[] {
  return clauses.map(({ number, details }) => {
    const date = details.date === null ? '' : formatClauseDate(details.date);
    const alternates = details.alternates.map((each) =>
      [each.name, ...(each.date === null ? [] : [formatClauseDate(each.date)])].join(' '),
    );
    const cells = [details.words.join(' / '), date, alternates.join(', ')];
    const unread = details.unread.length === 0 ? [] : [`unread ${details.unread.join(', ')}`];
    return [number, ...cells, ...unread].join(' | ').replace(/[ |]+$/, '');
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
    ['10/1/16', 'OCT 2016'],
    ['10-1-2016', 'OCT 2016'],
    ['1-Oct-16', 'OCT 2016'],
    ['1 Oct 2016', 'OCT 2016'],
    ['(Oct\n2016)', 'OCT 2016'],
    ['2016-10-01 00:00:00', 'OCT 2016'],
  ])('reads %s', (text, expected) => {
    const found = findClauseDate(text);
    expect(found === null ? null : formatClauseDate(found.date)).toBe(expected);
  });

  it.each(['marking 2021', '13/2021', 'may apply', '41 U.S.C. 4704', 'NOV 21', '2026-O0001'])(
    'does not read a date in %s',
    (text) => {
      expect(findClauseDate(text)).toBeNull();
    },
  );
});

describe('a plain-text clause list', () => {
  it('reads number, title and date in the common layouts', () => {
    const text = [
      'SECTION I - CONTRACT CLAUSES (made-up example)',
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

  it('keeps the clause date and the alternate date apart', () => {
    const text = [
      '52.204-7 System for Award Management (OCT 2018) ALTERNATE I (NOV 2020)',
      '[X] (4) 52.203-6, Restrictions on Sales (JUN 2020), with Alternate I (NOV 2021) (41 U.S.C. 4704).',
      '52.215-2 Audit and Records (JUN 2020)',
      '         ALTERNATE II (AUG 2016)',
      '52.225-3 Buy American Act, with Alt. III',
    ].join('\n');
    expect(summary(parseClauseText(text))).toEqual([
      '52.204-7 | System for Award Management | OCT 2018 | I NOV 2020',
      '52.203-6 | Restrictions on Sales | JUN 2020 | I NOV 2021',
      '52.215-2 | Audit and Records | JUN 2020 | II AUG 2016',
      '52.225-3 | Buy American Act |  | III',
    ]);
  });

  it('keeps a wrapped title as runs, so the indexed heading can say where it ends', () => {
    const text =
      '52.204-21  BASIC SAFEGUARDING OF COVERED   NOV 2021\n' +
      '           CONTRACTOR SYSTEMS\n\n' +
      '52.204-25  Prohibition on\n           Contracting (NOV 2021)\n\nUnrelated text.';
    expect(summary(parseClauseText(text))).toEqual([
      '52.204-21 | BASIC SAFEGUARDING OF COVERED / CONTRACTOR SYSTEMS | NOV 2021',
      '52.204-25 | Prohibition on / Contracting | NOV 2021',
    ]);
  });

  it('finds every number in running text, and does not call it a list entry', () => {
    const clauses = parseClauseText(
      'See 52.222-26 and 52.222-35 for details, and FAR-52.222-36.\n(viii) 52.219-8 Utilization',
    );
    expect(clauses.map(({ number, entry, mention }) => [number, entry, mention])).toEqual([
      ['52.222-26', false, true],
      ['52.222-35', false, true],
      ['52.222-36', false, true],
      ['52.219-8', true, false],
    ]);
  });

  it('marks a deviation, and a name that disagrees with its number', () => {
    const [deviation, conflict] = parseClauseText(
      '252.204-7012 Safeguarding (DEVIATION 2099-O0001) (MAY 2024)\nFAR clause 252.204-7012',
    );
    expect(deviation?.details).toMatchObject({ words: ['Safeguarding'], deviation: true });
    expect(conflict?.conflict).toContain('FAR covers Title 48 parts 1-99');
    const [cell] = parseClauseText('| DFARS | 52.204-21 | Safeguarding |');
    expect(cell?.conflict).toContain('DFARS covers Title 48 parts 200-299');
  });
});

describe('words that belong to a number', () => {
  const T = 'Basic Safeguarding';

  it.each([
    ['on the next line', `52.204-21 ${T} (NOV 2021)\n(DEVIATION 2099-O0001)`],
    ['two lines down', `52.204-21 ${T}\n(NOV 2021)\n(DEVIATION 2099-O0001)`],
    ['past empty lines and a page number', `52.204-21 ${T} (NOV 2021)\n\n- 6 -\n\nDEVIATION`],
    ['by its number only', `52.204-21 ${T} (NOV 2021)\n2099-O0001`],
    ['in a sentence below', `52.204-21 ${T} (NOV 2021)\n\nClass deviation 2099-O0001 applies.`],
    ['on the line above', `(DEVIATION 2099-O0001)\n52.204-21 ${T} (NOV 2021)`],
    ['in a table cell', `| 52.204-21 | ${T} | NOV 2021 | DEVIATION 2099-O0001`],
    ['in a date cell', `| 52.204-21 | ${T} | NOV 2021 (DEVIATION 2099-O0001)`],
    ['in a table row below', `| 52.204-21 | ${T} | NOV 2021 |\n| | (DEVIATION)`],
    ['under a table', `| 52.204-21 | ${T} | NOV 2021 |\n\nDeviation 2099-O0001`],
    ['in its own column', `| Clause | Title | Deviation |\n| 52.204-21 | ${T} | 2099-O0001`],
    ['as a yes', `| Clause | Title | Deviation |\n| 52.204-21 | ${T} | Yes`],
  ])('finds a deviation %s', (_, text) => {
    expect(parseClauseText(text).map(({ details }) => details.deviation)).toEqual([true]);
  });

  it('does not take a clause about deviations, or an empty column, for one', () => {
    const text = `52.252-6 Authorized Deviations in Clauses (NOV 2020)\n
| Clause | Title | Deviation |\n| 52.204-21 | ${T} | N/A |`;
    expect(parseClauseText(text).map(({ details }) => details.deviation)).toEqual([false, false]);
  });

  it.each([
    ['(ii) Alternate I (MAR 2020) of 52.219-6.', '52.219-6 |  |  | I MAR 2020'],
    ['(ii) Alternate I (MAR 2020) of\n52.219-6.', '52.219-6 |  |  | I MAR 2020'],
    [
      '52.219-9 Plan, Alternate I (NOV 2016) and Alternate II (NOV 2011)',
      'I NOV 2016, II NOV 2011',
    ],
    ['52.219-9 Plan\nAlternate I (NOV 2016)\nAlternate II (NOV 2011)', 'I NOV 2016, II NOV 2011'],
    ['52.219-9 Plan with Alternates I and VII', '52.219-9 | Plan |  | I, VII'],
    ['52.219-9 Plan ALT-VII', '52.219-9 | Plan |  | VII'],
    ['52.219-9 Plan, Alternate 7', '52.219-9 | Plan |  | VII'],
    ['52.219-9 Plan with Alternate\nVII', '52.219-9 | Plan |  | VII'],
    ['| Clause | Title | Alt |\n| 52.219-9 | Plan | 7', '52.219-9 | Plan |  | VII'],
    ['| Clause | Title | Alt |\n| 52.219-9 | Plan | I, VII', '52.219-9 | Plan |  | I, VII'],
    [
      '| Clause | Title | Alternate | Alternate Date | Date |\n' +
        '| 52.219-9 | Plan | II | NOV 2016 | SEP 2023',
      '52.219-9 | Plan | SEP 2023 | II NOV 2016',
    ],
  ])('reads every alternate in %j', (text, expected) => {
    const read = summary(parseClauseText(text));
    expect(read).toHaveLength(1);
    expect(read[0]).toContain(expected);
  });

  it.each([
    [`52.204-21 ${T} (NOV 2021) (JAN 2024)`, 'unread JAN 2024'],
    [`52.204-21* ${T} (NOV 2021)`, 'unread *'],
    [`52.219-9 Plan, Alternates I and II (NOV 2016)`, 'unread Alternates I and II (NOV 2016)'],
    [`52.204-21 ${T} (NOV 2021) as revised`, `${T} / as revised`],
    [`52.204-21 ${T} (NOV 2021)\nas revised by the agency`, `${T} / as revised by the agency`],
    [`52.204-21 ${T} (NOV 2021)\n\n(a) Definitions.`, `${T} / (a) Definitions`],
    [`~~52.204-21 ${T} (NOV 2021)~~`, '(struck out)'],
    [`N/A 52.204-21 ${T} (NOV 2021)`, `N/A / ${T}`],
    [`${T} (NOV 2021), 52.204-21`, `${T} | NOV 2021`],
    [`I.1 ${T} (52.204-21) (NOV 2021)`, `52.204-21 | ${T} | NOV 2021`],
    [`52.204-21\nTitle: ${T}\nDate: NOV 2021`, `52.204-21 | ${T} | NOV 2021`],
    [`52.204-21 ${T} (NOV 2021)\nis read as follows:`, `${T} / is read as follows`],
    [`52.219-9 Plan (SEP 2023)\n  Alt II${' '.repeat(60)}NOV 2016`, 'SEP 2023 | II NOV 2016'],
    [`52.204-21\n\n${T}`, `52.204-21 | ${T}`],
    [`52.204-21 ${T} (NOV 2021)${' a'.repeat(5_000)}`, 'unread what follows the first'],
    [`52.204-21\n${'word\n'.repeat(40)}`, 'what follows these lines'],
    [`| Clause | Title | Remarks |\n| 52.204-21 | ${T} | tailored`, `${T} / tailored`],
    [`| Clause | Title | Section |\n| 52.204-21 | ${T} | I, tailored`, `${T} / I, tailored`],
  ])('leaves no word out of %j', (text, expected) => {
    expect(summary(parseClauseText(text))[0]).toContain(expected);
  });

  it('shares the words of a line out among its numbers', () => {
    expect(
      summary(parseClauseText(`52.204-21 ${T} (NOV 2021); 52.204-7 Another Title Here`)),
    ).toEqual([`52.204-21 | ${T} | NOV 2021`, '52.204-7 | Another Title Here']);
    expect(summary(parseClauseText('52.219-6 and 52.219-7 (NOV 2020)'))).toEqual([
      '52.219-6 |  | NOV 2020',
      '52.219-7 |  | NOV 2020',
    ]);
    const [first, second] = parseClauseText(`52.204-21 ${T} supersedes 52.204-7`);
    expect(first?.details.words).toEqual([`${T} supersedes`]);
    expect(second).toMatchObject({ entry: false, details: { words: [`${T} supersedes`] } });
  });
});

describe('clause numbers as files spell them', () => {
  it.each([
    ['252.204-\n7012', '252.204-7012'],
    ['252.204\n-7012', '252.204-7012'],
    ['52.\n204-21', '52.204-21'],
    ['52.204 -21', '52.204-21'],
    ['52.204- 7', '52.204-7'],
    ['52.204\u200b-21', '52.204-21'],
    ['52.204-\u00ad21', '52.204-21'],
    ['252.204\u00ad7012', '252.204-7012'],
    ['52.204\u201421', '52.204-21'],
    ['\uff15\uff12.204\uff0d21', '52.204-21'],
    ['I.2.52.204-21', '52.204-21'],
    ['1.52.204-7', '52.204-7'],
    ['FAR52.204-21', '52.204-21'],
    ['752.7001', '752.7001'],
    ['970.5232-2', '970.5232-2'],
    ['[Title](https://example.test/52.204-21)', '52.204-21'],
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
  ])('reports %s as something it could not read', (text) => {
    const found = parseClauseText(`${text} Title`);
    expect(found.map((clause) => [clause.number, clause.readable])).toEqual([[text, false]]);
  });

  it('leaves money, telephone numbers, dates and other citations alone', () => {
    const text = '4.1903 38.101 $52,204 $1,252.25 (555) 252-2047 5/2/2024 Part 52.2 38 CFR 4.130';
    expect(parseClauseText(text)).toEqual([]);
  });
});

describe('a Markdown clause list', () => {
  it('reads bullets, emphasis and links', () => {
    expect(
      summary(parseClauseText('- **52.204-25** [Prohibition](https://example.test/a) (NOV 2021)')),
    ).toEqual(['52.204-25 | Prohibition | NOV 2021']);
  });

  it('reads a table by its header, and by the look of the cells without one', () => {
    const text = [
      '| Clause | Section | Clause title | Alt | Effective',
      '| --- | --- | --- | --- | ---',
      '| 52.204-7 | Provisions list | System for Award Management | I | OCT 2018',
      '| 52.204-25 | see 52.204-24 | Prohibition | | 2021-11',
      '',
      '| Prohibition | 52.204-25 | Nov-21',
    ].join('\n');
    expect(summary(parseClauseText(text))).toEqual([
      '52.204-7 | System for Award Management | OCT 2018 | I',
      '52.204-25 | Prohibition | NOV 2021',
      '52.204-24 | see',
      '52.204-25 | Prohibition | NOV 2021',
    ]);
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
    expect(parseClauseText(text)[0]?.number).toBe('52.204-21');
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it('drops control characters, so a title cannot drive a terminal', () => {
    const [clause] = parseClauseText('52.204-21 Basic\u001b[31m Safeguarding\u0007');
    expect(clause?.details.words).toEqual(['Basic [31m Safeguarding']);
  });
});
