import { afterAll, describe, expect, it } from 'vitest';
import { parseClauseText } from '../src/core/clause-list.js';
import { checkClauses, type ClauseRow } from '../src/core/clause-report.js';
import { parseTitleXml } from '../src/core/xml.js';
import { openTempStore } from './helpers.js';

/**
 * The index holds a few shortened, made-up copies of clause sections, put
 * through the real parser so the title line looks the way the sync stores it.
 * The lists are made up.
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
  '<P>(a) As prescribed in 4.1105, insert the following provision:</P><HD1>System for Award Management (NOV 2024)</HD1><P>(a) Definitions.</P><FP>(End of provision)</FP>',
)}
${section(
  '52.225-1',
  'Buy American—Supplies.',
  '<P><I>Basic.</I> As prescribed, use the following clause:</P><HD1>BUY AMERICAN—SUPPLIES—BASIC (FEB 2024)</HD1><P>(a) Text.</P>',
)}
${section(
  '52.219-9',
  'Small Business Subcontracting Plan.',
  '<P>As prescribed, insert the following clause:</P><HD1>Small Business Subcontracting Plan (SEP 2023)</HD1><P>(a) Text.</P>',
)}
${section('52.204-5', '[Reserved]', '<P>[Reserved]</P>')}
${section(
  '52.232-20',
  'Limitation of Cost.',
  '<P>As prescribed, insert this clause:</P><P>Funds available on this order as of June 12, 2024.</P>',
)}
${section('52.252-2', 'Clauses Incorporated by Reference.', '<P>As prescribed, insert this clause.</P><P>(a) Text only (FEB 1998)</P>')}
</DIV5></DIV3></DIV1></ECFR>`;

const TITLE = 'Basic Safeguarding of Covered Contractor Information Systems';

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
  it('same_as_index: the same number, title and date', () => {
    expect(
      only('52.204-21 BASIC SAFEGUARDING OF COVERED CONTRACTOR INFORMATION SYSTEMS (NOV 2021)'),
    ).toEqual({
      line: 1,
      otherLines: [],
      clause: '52.204-21',
      status: 'same_as_index',
      listedTitle: 'BASIC SAFEGUARDING OF COVERED CONTRACTOR INFORMATION SYSTEMS',
      listedDate: 'NOV 2021',
      indexedHeading: 'Basic Safeguarding of Covered Contractor Information Systems',
      indexedDate: 'NOV 2021',
      link: 'https://www.ecfr.gov/current/title-48/section-52.204-21',
      note: null,
    });
  });

  it('says at the top what it does and does not compare', () => {
    const report = check('52.204-21');
    expect(report.notice).toBe(
      'This compares numbers, titles and dates. It does not say whether a clause applies to you, ' +
        'or whether the document changes it.',
    );
    expect(Object.keys(report)[0]).toBe('notice');
  });

  it('needs a person to look: a title that wraps is a line of its own', () => {
    const start = '52.204-21 Basic Safeguarding of Covered Contractor';
    expect(only(`${start} NOV 2021\n  Information Systems`).status).toBe('needs a person to look');
  });

  it('needs a person to look: a bare number says what was not compared', () => {
    for (const list of ['52.204-21', '(a) FAR 52.204-21;']) {
      expect(only(list)).toMatchObject({
        status: 'needs a person to look',
        listedTitle: null,
        note: 'no title was listed; no date was listed',
      });
    }
  });

  it.each([
    [TITLE, 'no date was listed'],
    ['(NOV 2021)', 'no title was listed'],
  ])('needs a person to look: %s says what was not compared', (words, note) => {
    expect(only(`52.204-21 ${words}`)).toMatchObject({
      status: 'needs a person to look',
      note: expect.stringContaining(note),
    });
  });

  it('date differs: something to check, not an error', () => {
    expect(only('52.204-7 System for Award Management (OCT 2016)')).toMatchObject({
      status: 'date differs',
      listedDate: 'OCT 2016',
      indexedDate: 'NOV 2024',
      note: 'date listed OCT 2016, indexed NOV 2024; an older date can be intentional',
    });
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
    ['52.204-5 Women-Owned Business (OCT 2014)', 'the indexed section is reserved'],
    ['52.232-20 Limitation of Cost (OCT 2010)', 'no date could be read in the indexed clause'],
    ['52.232-20 Limitation of Cost (JUN 2024)', 'no date could be read in the indexed clause'],
  ])('needs a person to look: %s', (list, note) => {
    const row = only(list);
    expect(row.status).toBe('needs a person to look');
    expect(row.note).toContain(note);
  });
});

describe('the same as the index is said only when everything was read', () => {
  const FULL = `52.204-21 ${TITLE} (NOV 2021)`;

  it.each([
    [`${FULL}\n(DEVIATION 2099-O0001)`, 'DEVIATION 2099-O0001'],
    [`52.204-21 ${TITLE}\n(NOV 2021)\n(DEVIATION 2099-O0001)`, 'DEVIATION 2099-O0001'],
    [`| 52.204-21 | ${TITLE} | NOV 2021 | DEVIATION |`, 'DEVIATION'],
    [`${FULL} (JAN 2024)`, 'JAN 2024'],
    [`${FULL} tailored`, 'tailored'],
    [`${FULL}\nas modified by the agency`, 'as modified by the agency'],
    [`${FULL}\n\n(a) Definitions.`, '(a) Definitions.'],
    [`${FULL} with Alternate`, 'with Alternate'],
    [`${FULL} ALT-VII`, 'ALT-VII'],
    ['Comply with 52.204-21 at all times.', 'Comply with 52.204-21 at all times.'],
    ['Clause 52.204-21 is deleted.', 'Clause 52.204-21 is deleted.'],
    ['52.204-21 DELETED', 'the listed title is not the indexed heading'],
    [`${FULL}\n\nThis clause is waived for this order.`, 'This clause is waived for this order.'],
    [`${FULL}\nSection H tailors paragraph (b) of this clause.`, 'Section H tailors'],
    [`| 52.204-21 | ${TITLE} | NOV 2021 |\n| Note 1 | does not apply | |`, 'does not apply'],
    [`# Tailored clauses\n${FULL}`, '# Tailored clauses'],
    [`| Clause | Title | Type |\n| 52.204-21 | ${TITLE} | Waived |`, 'Waived'],
    ['53.204-21 ${TITLE} (NOV 2021)', 'cannot be read as one'],
    ['52.204-21(b)(1)', '(b)(1)'],
    [`52.2O4-21 ${TITLE} (NOV 2021)`, 'cannot be read as one'],
    ['Wrong Title\n52.204-21 (NOV 2021)', 'Wrong Title'],
  ])('needs a person to look: %j', (list, note) => {
    const row = only(list);
    expect(row.status).toBe('needs a person to look');
    expect(row.note).toContain(note);
  });

  it.each([
    [`${TITLE} (OCT 2016), 52.204-21`, 'needs a person to look'],
    ['52.204-21\n\nTotally Different Title', 'needs a person to look'],
    [`52.204-21 ${TITLE} 10/1/2016`, 'date differs'],
    ['| 52.204-21 | 10/1/16 |', 'needs a person to look'],
    [`${TITLE}\n52.204-21 (NOV 2021)`, 'needs a person to look'],
  ])('never says the same as the index when a line is not read: %j', (list, status) => {
    expect(only(list).status).toBe(status);
  });

  it('is never said for a clause that shares its line with another', () => {
    const list = `${FULL}; 52.204-7 System for Award Management (NOV 2024)`;
    expect(check(list).counts).toMatchObject({
      same_as_index: 0,
      'needs a person to look': 2,
    });
    // Two clause numbers on one line: the reader cannot tell which words belong
    // to which, so neither of them is the same as the index.
    expect(check('52.204-21, 52.204-7').counts).toMatchObject({
      same_as_index: 0,
      'needs a person to look': 2,
    });
  });
});
