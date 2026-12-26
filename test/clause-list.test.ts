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
/** Everything a clause was listed with that is no date, alternate or title by itself. */
const quoted = ({ details }: ListedClause): string =>
  [...details.words, ...details.unread].join(' / ');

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
      '52.204-25  Prohibition on\n           Contracting (NOV 2021)\n\n';
    expect(summary(parseClauseText(text))).toEqual([
      '52.204-21 | BASIC SAFEGUARDING OF COVERED / CONTRACTOR SYSTEMS | NOV 2021',
      '52.204-25 | Prohibition on / Contracting | NOV 2021',
    ]);
  });

  it('finds every number in running text, and keeps the words around it', () => {
    const clauses = parseClauseText('Comply with 52.222-26 always.\n(viii) 52.219-8 Utilization');
    expect(clauses.map((each) => [each.number, each.entry, quoted(each)])).toEqual([
      ['52.222-26', false, 'Comply with / always'],
      ['52.219-8', true, 'Utilization'],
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
    ['in a table cell', `| 52.204-21 | ${T} | NOV 2021 | DEVIATION 2099-O0001`],
    ['in a date cell', `| 52.204-21 | ${T} | NOV 2021 (DEVIATION 2099-O0001)`],
    ['in a table row below', `| 52.204-21 | ${T} | NOV 2021 |\n| | (DEVIATION)`],
    ['under a table', `| 52.204-21 | ${T} | NOV 2021 |\n\nDeviation 2099-O0001`],
    ['in its own column', `| Clause | Title | Deviation |\n| 52.204-21 | ${T} | 2099-O0001`],
    ['as a yes', `| Clause | Title | Deviation |\n| 52.204-21 | ${T} | Yes`],
    ['as a check mark', `| Clause | Title | Deviation |\n| 52.204-21 | ${T} | ✓`],
    ['as a checked box', `| Clause | Title | Deviation |\n| 52.204-21 | ${T} | ☒`],
    ['as a letter', `| Clause | Title | Deviation |\n| 52.204-21 | ${T} | N`],
  ])('finds a deviation %s', (_, text) => {
    expect(parseClauseText(text).map(({ details }) => details.deviation)).toEqual([true]);
  });

  it('does not take a clause about deviations, or an empty column, for one', () => {
    const [clause] = parseClauseText('52.252-6 Authorized Deviations in Clauses (NOV 2020)');
    expect(clause?.details.deviation).toBe(false);
    for (const cell of ['', '-', '--', '—', 'N/A', 'no', 'None', '☐', '[ ]']) {
      const [row] = parseClauseText(
        `| Clause | Title | Deviation | Alternate |\n| 52.204-21 | ${T} | ${cell} | ${cell} |`,
      );
      expect(row?.details).toMatchObject({ words: [T], deviation: false, unread: [] });
    }
  });

  it.each([
    ['(ii) Alternate I (MAR 2020) of 52.219-6.', '52.219-6 |  |  | I MAR 2020'],
    [
      '52.219-9 Plan, Alternate I (NOV 2016) and Alternate II (NOV 2011)',
      'I NOV 2016, II NOV 2011',
    ],
    ['52.219-9 Plan\nAlternate I (NOV 2016)\nAlternate II (NOV 2011)', 'I NOV 2016, II NOV 2011'],
    ['52.219-9 Plan with Alternates I and VII', '52.219-9 | Plan / and VII |  | I'],
    ['52.219-9 Plan ALT-VII', '52.219-9 | Plan |  | VII'],
    ['52.219-9 Plan, Alternate 7', '52.219-9 | Plan, Alternate 7'],
    [
      '| Clause | Title | Alt |\n| 52.219-9 | Plan | ✓',
      '52.219-9 | Plan / Alternate ✓ |  |  | unread ✓',
    ],
    ['52.219-9 Plan with Alternate\nVII', '52.219-9 | Plan |  | VII'],
    ['| Clause | Title | Alt |\n| 52.219-9 | Plan | I, VII', '52.219-9 | Plan / VII |  | I'],
    [
      '| Clause | Title | Alternate | Alternate Date | Date |\n' +
        '| 52.219-9 | Plan | II | NOV 2016 | SEP 2023',
      '52.219-9 | Plan | SEP 2023 | II NOV 2016',
    ],
    [
      '| Clause | Title | Alternate | Alternate Date |\n| 52.219-9 | Plan | | NOV 2016',
      '52.219-9 | Plan |  |  | unread alternate dated NOV 2016',
    ],
    [
      '| Clause | Title | Alternate | Alternate Date | Date |\n' +
        '| 52.219-9 | Plan | | SEP 2023 | SEP 2023',
      '52.219-9 | Plan | SEP 2023 |  | unread alternate dated SEP 2023',
    ],
  ])('reads an alternate, or leaves its words, in %j', (text, expected) => {
    const read = summary(parseClauseText(text));
    expect(read).toHaveLength(1);
    expect(read[0]).toContain(expected);
  });

  it.each([
    [`52.204-21 ${T} (NOV 2021) (JAN 2024)`, 'unread JAN 2024'],
    [`52.204-21* ${T} (NOV 2021)`, 'unread *'],
    [`52.204-21 ${T} (NOV 2021) as revised`, `${T} / as revised`],
    [`52.204-21 ${T} (NOV 2021)\nas revised by the agency`, `${T} / as revised by the agency`],
    [`52.204-21 ${T} (NOV 2021)\n\n(a) Definitions.`, `${T} / (a) Definitions`],
    [`~~52.204-21 ${T} (NOV 2021)~~`, 'struck out'],
    [`N/A 52.204-21 ${T} (NOV 2021)`, `N/A / ${T}`],
    [`${T} (NOV 2021), 52.204-21`, `${T} | NOV 2021`],
    [`I.1 ${T} (52.204-21) (NOV 2021)`, `52.204-21 | ${T} | NOV 2021`],
    [`52.204-21 ${T} (NOV 2021)\nis read as follows:`, `${T} / is read as follows`],
    [`52.219-9 Plan (SEP 2023)\n  Alt II${' '.repeat(60)}NOV 2016`, 'SEP 2023 | II NOV 2016'],
    [`52.204-21\n\n${T}`, `52.204-21 | ${T}`],
    [`52.204-21 ${T} (NOV 2021)${' a'.repeat(5_000)}`, 'unread what follows the first'],
    [`| Clause | Title | Remarks |\n| 52.204-21 | ${T} | tailored`, `${T} / tailored`],
    [`| Clause | Title | Section |\n| 52.204-21 | ${T} | I, tailored`, `${T} / I, tailored`],
  ])('leaves no word out of %j', (text, expected) => {
    expect(summary(parseClauseText(text))[0]).toContain(expected);
  });

  it.each([
    ['right under it', `52.204-21 ${T} (NOV 2021)\nWaived`, 'Waived'],
    ['after an empty line', `52.204-21 ${T}\n\nThis clause is waived.`, 'This clause is waived'],
    ['after its date', `52.204-21\n\n${T}\n\nNOV 2021\n\nWaived`, 'Waived'],
    [
      'that opens with a section',
      `52.204-21 ${T}\nSection H tailors this.`,
      'Section H tailors this',
    ],
    ['in a table row', `| 52.204-21 | ${T} | NOV 2021 |\n| Note 1 | waived | |`, 'Note 1 / waived'],
    ['in an empty-looking row', `| 52.204-21 | ${T} | NOV 2021 |\n| | N/A | |`, 'N/A'],
    ['under a heading', `TAILORED CLAUSES\n\n52.204-21 ${T}`, 'TAILORED CLAUSES'],
    ['right above it', `see note\n52.204-21 ${T} (NOV 2021)`, 'see note'],
    ['in a statute bracket', `52.204-21 ${T} (41 U.S.C. 4704†)`, '(41 U.S.C. 4704†'],
    ['under an introduction', `These are waived:\n52.204-21 ${T}`, 'These are waived:'],
    [
      'above a bare number',
      '(ii) Alternate I (MAR 2020) of\n52.219-6.',
      '(ii) Alternate I (MAR 2020) of',
    ],
  ])('keeps a note %s with the clause', (_, text, note) => {
    expect(parseClauseText(text).map(quoted).join()).toContain(note);
  });

  it('keeps a heading over every clause under it, until another heading', () => {
    const text = `## Deviations\n52.204-7 A\n\n52.204-8 B\n\nSECTION J - ATTACHMENTS\n52.204-9 C`;
    expect(parseClauseText(text).map(({ details }) => details.unread)).toEqual([
      ['## Deviations'],
      ['## Deviations'],
      [],
    ]);
  });

  it('gives no words to any of several numbers on a line, and quotes the line', () => {
    const line = `52.204-21 ${T} (NOV 2021); 52.204-7 Another`;
    for (const { details } of parseClauseText(line)) {
      expect(details).toMatchObject({ words: [], date: null, unread: [line] });
    }
    const list = parseClauseText('52.204-21, 52.204-7 and FAR 52.219-6');
    expect(list.map(({ number, details }) => [number, details.unread])).toEqual([
      ['52.204-21', []],
      ['52.204-7', []],
      ['52.219-6', []],
    ]);
  });

  it.each([
    ['[X] 52.204-21', '[X]'],
    ['[ ] (4) 52.204-21', '[ ]'],
    ['☐ 52.204-21', '☐'],
    ['N 52.204-21', 'N'],
    ['___ (ii) 52.204-21', '___'],
    ['\uf0fe 52.204-21', '\ufffd'],
    ['(4) FAR Clause No. 52.204-21', null],
    ['• I.1 52.204-21', null],
  ])('notes the mark in %j', (text, mark) => {
    expect(parseClauseText(`${text} ${T}`)).toMatchObject([
      { mark, entry: true, details: { words: [T] } },
    ]);
  });

  it.each([
    ['Type', 'Waived'],
    ['Section', 'I (waived)'],
    ['Item', 'A Wrong Title'],
    ['Full Text', '(a) Rewritten.'],
    ['Page', '✗'],
  ])('leaves a cell under %s out only when it holds what such a column holds', (name, cell) => {
    const read = (value: string) =>
      parseClauseText(`| Clause | Title | ${name} |\n| 52.204-21 | ${T} | ${value} |`).map(quoted);
    expect(read('1')).toEqual([T]);
    expect(read(cell)[0]).not.toBe(T);
  });
});

describe('the place of every line', () => {
  it('reports what belongs to no clause, with its line', () => {
    const text = `Offer due Friday.\n\nPage 1 of 9\n\n52.204-21 A\n\nFirst.\n\nSecond.\nThird.`;
    expect(notRead(text)).toEqual(['1 Offer due Friday.', '9 Second.', '10 Third.']);
    expect(notRead('| Clause | Title | Applies |\n| 52.204-21 | A | |')).toEqual([
      '1 Clause | Title | Applies',
    ]);
    expect(notRead('Number   Title   Date\n52.204-21   A   NOV 2021')).toEqual([]);
    expect(notRead('https://example.test\nW52P1J-21-R-18')).toHaveLength(2);
  });

  it('is with a clause, a neutral shape, or in the report, for any mix of lines', () => {
    // `@` becomes a word that is found nowhere else.
    const shapes =
      '- 6 -|7|Page 52|Page 52 of 97|FAR PART 52|---|(End of clause)|SECTION I - CONTRACT CLAUSES|# FAR Clauses|The following clauses are incorporated by reference:'.split(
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
      const kept = list.clauses.map(quoted).join('\n');
      const lost = [...text.matchAll(/zq\d+z/g)].filter(
        ([word]) => !kept.includes(word) && !report.some((line) => line.includes(word)),
      );
      // Every line above that is no neutral shape has the word or a number in it.
      const neutral = report.filter((line) => !line.includes('zq'));
      const blamed = /page|part|section i|far cl|end of|following|---|type/i.exec(kept);
      expect({ text, lost, neutral, blamed }).toEqual({
        text,
        lost: [],
        neutral: [],
        blamed: null,
      });
    }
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

  it('reads a table by its header, and by the look of the cells without one', () => {
    const text = [
      '| Clause | Section | Clause title | Alt | Effective',
      '| --- | --- | --- | --- | ---',
      '| 52.204-7 | I.2 | System for Award Management | I | OCT 2018',
      '| 52.204-25 | see 52.204-24 | Prohibition | | 2021-11',
      '',
      '| Prohibition | 52.204-25 | Nov-21',
    ].join('\n');
    expect(summary(parseClauseText(text))).toEqual([
      '52.204-7 | System for Award Management | OCT 2018 | I',
      '52.204-25 |  |  |  | unread 52.204-25 | see 52.204-24 | Prohibition | 2021-11',
      '52.204-24 |  |  |  | unread 52.204-25 | see 52.204-24 | Prohibition | 2021-11',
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
    expect(parseClauseText(text)[0]?.number).toBe('52.204-21');
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it('drops control characters, so a title cannot drive a terminal', () => {
    const [clause] = parseClauseText('52.204-21 Basic\u001b[31m Safeguarding\u0007');
    expect(clause?.details.words).toEqual(['Basic [31m Safeguarding']);
  });
});
