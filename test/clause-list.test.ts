import { describe, expect, it } from 'vitest';
import {
  findClauseDate,
  formatClauseDate,
  parseClauseText,
  type ListedClause,
} from '../src/core/clause-list.js';

/**
 * Every solicitation here is made up. The clause numbers and titles are the
 * public ones; the lists, the offices and the dates are not from any contract.
 */

/** One line per clause: number, then `title | date | alternate | its date` of the last reading. */
function summary(clauses: readonly ListedClause[]): string[] {
  return clauses.map(({ number, readings }) => {
    const read = readings.at(-1);
    const date = read?.date ? formatClauseDate(read.date) : '';
    const alternateDate = read?.alternateDate ? formatClauseDate(read.alternateDate) : '';
    return [number, read?.title, date, read?.alternate ?? '', alternateDate].join(' | ');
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
  ])('reads %s', (text, expected) => {
    const found = findClauseDate(text);
    expect(found === null ? null : formatClauseDate(found.date)).toBe(expected);
  });

  it.each(['marking 2021', '13/2021', 'may apply', '41 U.S.C. 4704', 'NOV 21'])(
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
      '52.204-21 | BASIC SAFEGUARDING | NOV 2021 |  | ',
      '52.204-25 | Prohibition on Contracting | NOV 2021 |  | ',
      '252.204-7012 | Safeguarding Covered Defense Information | JAN 2023 |  | ',
      '52.232-33 | Payment by Electronic Funds Transfer | JUN 2020 |  | ',
      '52.232-39 | Unenforceability of Unauthorized Obligations | JUN 2013 |  | ',
      '5352.201-9101 | Ombudsman | JUL 2023 |  | ',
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
      '52.204-7 | System for Award Management | OCT 2018 | I | NOV 2020',
      '52.203-6 | Restrictions on Sales | JUN 2020 | I | NOV 2021',
      '52.215-2 | Audit and Records | JUN 2020 | II | AUG 2016',
      '52.225-3 | Buy American Act |  | III | ',
    ]);
  });

  it('offers a wrapped title as further readings, with or without a date', () => {
    const [dated, undated] = parseClauseText(
      '52.204-21  BASIC SAFEGUARDING OF COVERED   NOV 2021\n' +
        '           CONTRACTOR SYSTEMS\n\n' +
        '52.204-25  Prohibition on\n           Contracting (NOV 2021)\n\nUnrelated text.',
    );
    expect(dated?.readings.map(({ title }) => title)).toEqual([
      'BASIC SAFEGUARDING OF COVERED',
      'BASIC SAFEGUARDING OF COVERED CONTRACTOR SYSTEMS',
    ]);
    expect(dated?.readings.every(({ date }) => date !== null)).toBe(true);
    expect(undated?.readings.map(({ title }) => title)).toEqual([
      'Prohibition on',
      'Prohibition on Contracting',
    ]);
  });

  it('finds every number in running text, and does not call it a list entry', () => {
    const clauses = parseClauseText(
      'See 52.222-26 and 52.222-35 for details, and FAR-52.222-36.\n(viii) 52.219-8 Utilization',
    );
    expect(clauses.map(({ number, entry }) => [number, entry])).toEqual([
      ['52.222-26', false],
      ['52.222-35', false],
      ['52.222-36', false],
      ['52.219-8', true],
    ]);
  });

  it('marks a deviation, and a name that disagrees with its number', () => {
    const [deviation, conflict] = parseClauseText(
      '252.204-7012 Safeguarding (DEVIATION 2099-O0001) (MAY 2024)\nFAR clause 252.204-7012',
    );
    expect(deviation?.readings[0]).toMatchObject({ title: 'Safeguarding', deviation: true });
    expect(conflict?.conflict).toContain('FAR covers Title 48 parts 1-99');
  });

  it('leaves numbers that are not solicitation clauses alone', () => {
    expect(parseClauseText('4.1903 38.101 52.204-21000 1.52.204-21 (555) 252-2047')).toEqual([]);
  });
});

describe('a Markdown clause list', () => {
  it('reads bullets, emphasis and links', () => {
    expect(
      summary(parseClauseText('- **52.204-25** [Prohibition](https://example.test/a) (NOV 2021)')),
    ).toEqual(['52.204-25 | Prohibition | NOV 2021 |  | ']);
  });

  it('reads a table by its header, and by the look of the cells without one', () => {
    const text = [
      '| Clause | Section | Clause title | Alt | Effective |',
      '| --- | --- | --- | --- | --- |',
      '| 52.204-7 | Provisions list | System for Award Management | I | OCT 2018 |',
      '| 52.204-25 | see 52.204-24 | Prohibition | | 2021-11 |',
      '',
      '| Prohibition | 52.204-25 | Nov-21 |',
    ].join('\n');
    expect(summary(parseClauseText(text))).toEqual([
      '52.204-7 | System for Award Management | OCT 2018 | I | ',
      '52.204-25 | Prohibition | NOV 2021 |  | ',
      '52.204-24 |  |  |  | ',
      '52.204-25 | Prohibition | NOV 2021 |  | ',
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
  ])('reads 200,000 characters of %j in linear time', (unit) => {
    const text = unit.repeat(Math.ceil(200_000 / unit.length)).slice(0, 200_000);
    const started = performance.now();
    parseClauseText(text);
    parseClauseText(`52.204-21 ${text}`);
    parseClauseText(`${text} 52.204-21 Title (NOV 2021)`);
    // A quadratic scan of this size takes minutes; this bound is for slow machines.
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it('drops control characters, so a title cannot drive a terminal', () => {
    const [clause] = parseClauseText('52.204-21 Basic\u001b[31m Safeguarding\u0007');
    expect(clause?.readings[0]?.title).toBe('Basic [31m Safeguarding');
  });
});
