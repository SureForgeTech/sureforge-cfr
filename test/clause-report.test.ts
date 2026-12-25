import { afterAll, describe, expect, it } from 'vitest';
import { parseClauseText } from '../src/core/clause-list.js';
import { checkClauses, type ClauseRow } from '../src/core/clause-report.js';
import { parseTitleXml } from '../src/core/xml.js';
import { openTempStore } from './helpers.js';

/**
 * The index holds a few shortened, made-up copies of clause sections, put
 * through the real parser so the title line and the alternates look the way
 * the sync stores them. The lists are made up.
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
  '<P>(a) As prescribed in 4.1105, insert the following provision:</P><HD1>System for Award Management (NOV 2024)</HD1><P>(a) Definitions.</P><P>(ii) Alternate III (MAR 2020) of 52.219-9.</P><FP>(End of provision)</FP><P><I>Alternate I</I> (OCT 2018). As prescribed in 4.1105(a)(2), substitute paragraph (b).</P>',
)}
${section(
  '52.225-1',
  'Buy American—Supplies.',
  '<P><I>Basic.</I> As prescribed, use the following clause:</P><HD1>BUY AMERICAN—SUPPLIES—BASIC (FEB 2024)</HD1><P>(a) Text.</P><P><I>Alternate I.</I> As prescribed, use the following clause:</P><HD1>BUY AMERICAN—SUPPLIES—ALTERNATE I (DEC 2022)</HD1><P>(a) Text.</P>',
)}
${section('52.204-5', '[Reserved]', '<P>[Reserved]</P>')}
${section('52.252-2', 'Clauses Incorporated by Reference.', '<P>As prescribed, insert this clause.</P><P>(a) Text only (FEB 1998)</P>')}
</DIV5></DIV3></DIV1></ECFR>`;

const temp = openTempStore({
  sections: parseTitleXml(XML).map((row) => ({ ...row, title: 48 })),
});
temp.store.setMeta('title.48.issue_date', '2026-12-01');
afterAll(() => temp.cleanup());

const check = (list: string) => checkClauses(temp.store, parseClauseText(list));
function only(list: string): ClauseRow {
  const { clauses } = check(list);
  expect(clauses).toHaveLength(1);
  return clauses[0] as ClauseRow;
}

describe('one status for each listed clause', () => {
  it('match: the same number, title and date', () => {
    expect(
      only('52.204-21 BASIC SAFEGUARDING OF COVERED CONTRACTOR INFORMATION SYSTEMS (NOV 2021)'),
    ).toEqual({
      line: 1,
      clause: '52.204-21',
      status: 'match',
      listedTitle: 'BASIC SAFEGUARDING OF COVERED CONTRACTOR INFORMATION SYSTEMS',
      listedDate: 'NOV 2021',
      indexedHeading: 'Basic Safeguarding of Covered Contractor Information Systems',
      indexedDate: 'NOV 2021',
      alternate: null,
      alternateListedDate: null,
      alternateIndexedDate: null,
      link: 'https://www.ecfr.gov/current/title-48/section-52.204-21',
      note: null,
    });
  });

  it('match: a title that wraps, with the date on either line', () => {
    const start = '52.204-21 Basic Safeguarding of Covered Contractor';
    expect(only(`${start} NOV 2021\n  Information Systems`).status).toBe('match');
    expect(only(`${start}\n  Information Systems (NOV 2021)`)).toMatchObject({
      status: 'match',
      listedDate: 'NOV 2021',
    });
  });

  it('match: a bare number, and it says that nothing else was compared', () => {
    expect(only('Comply with 52.204-21 at all times.')).toMatchObject({
      status: 'match',
      listedTitle: null,
      note: 'only the number was listed, so nothing else was compared',
    });
  });

  it('date differs: something to check, not an error', () => {
    expect(only('52.204-7 System for Award Management (OCT 2016)')).toMatchObject({
      status: 'date differs',
      listedDate: 'OCT 2016',
      indexedDate: 'NOV 2024',
      note: 'date listed OCT 2016, indexed NOV 2024; an older date can be intentional',
    });
    expect(check('52.204-21').notice).toContain('something to check, not an error');
  });

  it('title differs, and the date is still compared', () => {
    expect(only('52.204-21 Basic Safeguarding (JUN 2016)')).toMatchObject({
      status: 'title differs',
      note: 'the listed title is not the indexed heading; date listed JUN 2016, indexed NOV 2021',
    });
  });

  it('not found: a local clause has no link and is not called wrong', () => {
    const row = only('52.204-9001 Local Gate Access (JAN 2020)');
    expect(row).toMatchObject({ status: 'not found', listedDate: 'JAN 2020', link: null });
    expect(row.note).toContain('may be a local clause');
  });

  it.each([
    ['FAR 252.204-7012', 'FAR covers Title 48 parts 1-99'],
    ['52.204-21 Basic Safeguarding (DEVIATION 2099-O0001)', 'does not carry deviation text'],
    ['52.204-21 Alternate IV', 'prints no Alternate IV'],
    ['52.204-7 Alternate III', 'prints no Alternate III'],
    ['52.204-5 Women-Owned Business (OCT 2014)', 'the indexed section is reserved'],
    ['52.252-2 Clauses Incorporated by Reference (FEB 1998)', 'no date could be read'],
  ])('needs a person to look: %s', (list, note) => {
    const row = only(list);
    expect(row.status).toBe('needs a person to look');
    expect(row.note).toContain(note);
  });
});

describe('alternates', () => {
  it('compares the clause date and the alternate date each with its own', () => {
    const title = '52.204-7 System for Award Management (NOV 2024)';
    expect(only(`${title} Alternate I (OCT 2018)`)).toMatchObject({
      status: 'match',
      alternate: 'Alternate I',
      alternateIndexedDate: 'OCT 2018',
    });
    expect(only(`${title} Alternate I (JUL 2013)`)).toMatchObject({
      status: 'date differs',
      note: 'alternate date listed JUL 2013, indexed OCT 2018; an older date can be intentional',
    });
  });

  it('reads the DFARS layout, where every version has a full title', () => {
    expect(only('52.225-1 Buy American--Supplies--Basic (FEB 2024)').status).toBe('match');
    expect(only('52.225-1 Buy American--Supplies, Alternate I (DEC 2022)')).toMatchObject({
      status: 'match',
      alternateIndexedDate: 'DEC 2022',
    });
  });
});

describe('the report', () => {
  it('counts each status, carries the index date, and merges repeats', () => {
    const report = check(
      [
        '52.204-21 Basic Safeguarding of Covered Contractor Information Systems (NOV 2021)',
        '52.204-7 System for Award Management (OCT 2016)',
        '52.204-9001 Local Gate Access',
        '52.204-21 Basic Safeguarding of Covered Contractor Information Systems (NOV 2021)',
        'The clause at 52.204-7 applies. So does 52.225-1.',
      ].join('\n'),
    );
    expect(report.clauses.map((row) => [row.line, row.clause])).toEqual([
      [1, '52.204-21'],
      [2, '52.204-7'],
      [3, '52.204-9001'],
      [5, '52.225-1'],
    ]);
    expect(report).toMatchObject({ title: 48, indexDate: '2026-12-01', total: 4 });
    expect(report.counts).toEqual({
      match: 2,
      'date differs': 1,
      'title differs': 0,
      'not found': 1,
      'needs a person to look': 0,
    });
  });

  it('handles a list of thousands in full', () => {
    const list = Array.from(
      { length: 5_000 },
      (_, i) => `52.2${10 + (i % 90)}-${i + 1} Title ${i}`,
    );
    expect(check(list.join('\n')).total).toBe(5_000);
  });
});
