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
${section(
  '52.219-9',
  'Small Business Subcontracting Plan.',
  '<P>As prescribed, insert the following clause:</P><HD1>Small Business Subcontracting Plan (SEP 2023)</HD1><P>(a) Text.</P><P><I>Alternate I</I> (NOV 2016). As prescribed, substitute.</P><P><I>Alternate II</I> (NOV 2016). As prescribed, substitute.</P><P><I>Alternate VII.</I> As prescribed, substitute.</P>',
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
  it('match: the same number, title and date', () => {
    expect(
      only('52.204-21 BASIC SAFEGUARDING OF COVERED CONTRACTOR INFORMATION SYSTEMS (NOV 2021)'),
    ).toEqual({
      line: 1,
      otherLines: [],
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
    for (const list of ['52.204-21', '(a) FAR 52.204-21;']) {
      expect(only(list)).toMatchObject({
        status: 'match',
        listedTitle: null,
        note: 'only the number was listed, so nothing else was compared',
      });
    }
  });

  it.each([
    [TITLE, 'no date was listed'],
    ['(NOV 2021)', 'no title was listed'],
    [`${TITLE} (NOV 2021) (41 U.S.C. 4704)`, 'the statute named beside it was not compared'],
  ])('match: %s says what was not compared', (words, note) => {
    expect(only(`52.204-21 ${words}`)).toMatchObject({ status: 'match', note });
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
    ['52.232-20 Limitation of Cost (OCT 2010)', 'no date could be read in the indexed clause'],
    ['52.232-20 Limitation of Cost (JUN 2024)', 'no date could be read in the indexed clause'],
  ])('needs a person to look: %s', (list, note) => {
    const row = only(list);
    expect(row.status).toBe('needs a person to look');
    expect(row.note).toContain(note);
  });
});

describe('match is said only when every word was read', () => {
  const FULL = `52.204-21 ${TITLE} (NOV 2021)`;

  it.each([
    [`${FULL}\n(DEVIATION 2099-O0001)`, 'listed as a deviation'],
    [`52.204-21 ${TITLE}\n(NOV 2021)\n(DEVIATION 2099-O0001)`, 'listed as a deviation'],
    [`| 52.204-21 | ${TITLE} | NOV 2021 | DEVIATION |`, 'listed as a deviation'],
    [`${FULL} (JAN 2024)`, 'words not read: "JAN 2024"'],
    [`${FULL} tailored`, 'words not read: "tailored"'],
    [`${FULL}\nas modified by the agency`, 'words not read: "as modified by the agency"'],
    [`${FULL}\n\n(a) Definitions.`, 'words not read: "(a) Definitions"'],
    [`${FULL} with Alternate`, 'words not read: "with Alternate"'],
    [`${FULL} ALT-VII`, 'prints no Alternate VII'],
    ['Comply with 52.204-21 at all times.', 'words not read: "Comply with", "at all times"'],
    ['Clause 52.204-21 is deleted.', 'words not read: "is deleted"'],
    ['52.204-21 DELETED', 'words not read: "DELETED"'],
    [`${FULL}\n\nThis clause is waived for this order.`, 'waived for this order"'],
    [`${FULL}\nSection H tailors paragraph (b) of this clause.`, 'Section H tailors'],
    [`| 52.204-21 | ${TITLE} | NOV 2021 |\n| Note 1 | does not apply | |`, 'does not apply'],
    [`# Tailored clauses\n${FULL}`, 'words not read: "# Tailored clauses"'],
    [`| Clause | Title | Type |\n| 52.204-21 | ${TITLE} | Waived |`, 'words not read: "Waived"'],
    [`| Clause | Title | Alternate |\n| 52.204-21 | ${TITLE} | ✓ |`, 'Alternate ✓'],
    [`| Clause | Title | Deviation |\n| 52.204-21 | ${TITLE} | ✓ |`, 'listed as a deviation'],
    [`53.204-21 ${TITLE} (NOV 2021)`, 'cannot be read as one'],
    ['52.204-21(b)(1)', 'words not read: "(b)(1)"'],
    [`52.2O4-21 ${TITLE} (NOV 2021)`, 'cannot be read as one'],
    ['Wrong Title\n52.204-21 (NOV 2021)', 'words not read: "Wrong Title"'],
  ])('needs a person to look: %j', (list, note) => {
    const row = only(list);
    expect(row.status).toBe('needs a person to look');
    expect(row.note).toContain(note);
  });

  it.each([
    [`${TITLE} (OCT 2016), 52.204-21`, 'date differs'],
    ['52.204-21\n\nTotally Different Title', 'title differs'],
    ['52.219-9 Alternate II (NOV 2016) Totally Different Title (SEP 1999)', 'title differs'],
    [`52.204-21 ${TITLE} 10/1/2016`, 'date differs'],
    ['| 52.204-21 | 10/1/16 |', 'needs a person to look'],
    [`${TITLE}\n52.204-21 (NOV 2021)`, 'needs a person to look'],
  ])('compares the words wherever they stand: %j', (list, status) => {
    expect(only(list).status).toBe(status);
  });

  it('is never said for a clause that shares its line with another', () => {
    const list = `${FULL}; 52.204-7 System for Award Management (NOV 2024)`;
    expect(check(list).counts).toMatchObject({ match: 0, 'needs a person to look': 2 });
    // Two clause numbers on one line: the reader cannot tell which words belong
    // to which, so neither of them is a match.
    expect(check('52.204-21, 52.204-7').counts).toMatchObject({
      match: 0,
      'needs a person to look': 2,
    });
  });

  it('says so when a mark stands before the number, and does not call it a match', () => {
    expect(only(`[ ] ${FULL}`)).toMatchObject({
      status: 'needs a person to look',
      note: 'what the mark "[ ]" before it means was not read',
    });
  });

  it('is never said for a list with a word put into it that changes a clause', () => {
    const title = 'System for Award Management';
    const layouts = [
      `${FULL}\n(4) 52.204-7, ${title} (NOV 2024), with Alternate I (OCT 2018) (41 U.S.C. 4704).`,
      `52.204-21\n${TITLE}\nNOV 2021\n52.204-7\n${title}\nNOV 2024`,
      `${TITLE}, 52.204-21 (NOV 2021)\n${title}, 52.204-7 (NOV 2024)`,
      `| 52.204-21 | ${TITLE} | NOV 2021 |\n| 52.204-7 | ${title} | NOV 2024 |`,
    ];
    const words = ['(DEVIATION 2099-O0001)', 'Alternate IV', '(JAN 1999)', 'tailored', 'Rev. 2'];
    for (const layout of layouts) {
      // A line that carries two clause numbers is left to a person; the other
      // layouts are matched until a word is put into them.
      expect(check(layout).counts.match).toBe(layout.includes('\n') ? 2 : 0);
      for (const word of words) {
        for (let at = 1; at <= layout.length; at += 1) {
          if (!/[\s,;|]/.test(layout.charAt(at)) && at !== layout.length) continue;
          const changed = `${layout.slice(0, at)} ${word} ${layout.slice(at)}`;
          const { counts, total } = check(changed);
          expect({ changed, unflagged: counts.match === total }).toEqual({
            changed,
            unflagged: false,
          });
        }
      }
    }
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
      note: 'Alternate I date listed JUL 2013, indexed OCT 2018; an older date can be intentional',
    });
  });

  it('compares every alternate that is named', () => {
    const title = '52.219-9 Small Business Subcontracting Plan (SEP 2023)';
    for (const words of ['Alternate I (NOV 2016) and Alternate II (NOV 2011)']) {
      expect(only(`${title} ${words}`)).toMatchObject({
        status: 'date differs',
        alternate: 'Alternate I, Alternate II',
        alternateListedDate: 'NOV 2016, NOV 2011',
        alternateIndexedDate: 'NOV 2016, NOV 2016',
        note: 'Alternate II date listed NOV 2011, indexed NOV 2016; an older date can be intentional',
      });
    }
    expect(only(`${title} with Alternate I and Alternate VII`)).toMatchObject({
      status: 'match',
      alternateIndexedDate: 'NOV 2016, -',
      note: 'no date was listed for Alternate I; no date was listed for Alternate VII',
    });
    expect(only(`${title} Alternate VII (NOV 2016)`).note).toContain('no date could be read');
  });

  it('gives an alternate listed by itself its own row', () => {
    const { clauses } = check(
      '(8) 52.219-9, Small Business Subcontracting Plan (SEP 2023) (15 U.S.C. 637(d)(4)).\n' +
        '(ii) Alternate I (JAN 2011) of 52.219-9.',
    );
    expect(clauses.map((row) => [row.line, row.alternate, row.status])).toEqual([
      [1, null, 'match'],
      [2, 'Alternate I', 'date differs'],
    ]);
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
        '52.204-7',
        '52.225-1 applies.',
      ].join('\n'),
    );
    expect(report.clauses.map((row) => [row.line, row.clause, row.otherLines])).toEqual([
      [1, '52.204-21', [4]],
      [2, '52.204-7', [5]],
      [3, '52.204-9001', []],
      [6, '52.225-1', []],
    ]);
    expect(report).toMatchObject({ title: 48, indexDate: '2026-12-01', total: 4 });
    expect(report.counts).toEqual({
      match: 1,
      'date differs': 1,
      'title differs': 0,
      'not found': 1,
      'needs a person to look': 1,
    });
  });

  it('keeps a bare number that disagrees with its name, though the clause is listed in full', () => {
    const { clauses } = check(`52.204-21 ${TITLE} (NOV 2021)\nDFARS 52.204-21`);
    expect(clauses.map((row) => row.status)).toEqual(['match', 'needs a person to look']);
  });

  it('leaves no line that names a clause out of the report', () => {
    const { clauses } = check(
      `52.204-21 ${TITLE} (NOV 2021)\n52.204-21\nas in 52.204-21\nWrong Title, 52.204-21\n52.204-21`,
    );
    expect(clauses.flatMap((row) => [row.line, ...row.otherLines]).sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it('lists the lines that go with no clause, and counts those it does not show', () => {
    const { linesNotRead, notice } = check(`Offer due Friday.\n\n52.204-21\n(End of clause)`);
    expect(linesNotRead).toEqual({ total: 1, lines: [{ line: 1, text: 'Offer due Friday.' }] });
    expect(notice).toContain('does not weigh the lines that were not read');
    const long = check(`${`${'word '.repeat(100)}\n`.repeat(300)}\n52.204-21`).linesNotRead;
    expect([long.total, long.lines.length, long.lines[0]?.text.length]).toEqual([300, 100, 201]);
  });

  it('handles a list of thousands in full', () => {
    const list = Array.from(
      { length: 5_000 },
      (_, i) => `52.2${10 + (i % 90)}-${i + 1} Title ${i}`,
    );
    expect(check(list.join('\n')).total).toBe(5_000);
  });
});
