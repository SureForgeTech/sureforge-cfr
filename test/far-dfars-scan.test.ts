import { afterAll, describe, expect, it } from 'vitest';
import { extractAllCitations, verifyCitationsInStore } from '../src/core/cite-check.js';
import { main } from '../src/cli.js';
import { makeSection, openTempStore } from './helpers.js';

/** One Title 48 section, in the chapter the agency name implies. */
const agencySection = (citation: string, part: string, chapter: string) =>
  makeSection({ title: 48, chapter, part, citation, path: `/title:48/part:${part}` });

const temp = openTempStore({
  sections: [
    agencySection('52.204-21', '52', 'I'),
    agencySection('52.212-5', '52', 'I'),
    agencySection('52.219-8', '52', 'I'),
    agencySection('252.204-7012', '252', 'II'),
  ],
});

afterAll(() => temp.cleanup());

describe('the name a contractor writes, and the prose that is not one', () => {
  const namedForms = ['52.204-21', '252.204-7012'];
  it.each([
    ['FAR §§ 52.204-21', ['52.204-21']],
    ['FAR clause § 52.204-21', ['52.204-21']],
    ['DFARS 215.404-71-1', ['215.404-71-1']],
    ['FAR 52.204-21 applies to this contract.', ['52.204-21']],
    ['FAR\n52.204-21,FAR\t52.212-5,FAR\u00a052.219-8', ['52.204-21', '52.212-5', '52.219-8']],
    ['Federal Acquisition Regulation (FAR) 52.204-21 and (DFARS) 252.204-7012', namedForms],
    ['FAR clauses 52.204-21 and 52.212-5', ['52.204-21', '52.212-5']],
    ['FAR provision 52.204-7 and FAR provisions 52.212-1', ['52.204-7', '52.212-1']],
    ['FAR 15.101 requires compliance and DFARS 215.300 applies', ['15.101', '215.300']],
    ['FAR 52.204-21 (NOV 2021)\n52.212-5', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21 (NOV 2021)\n- 52.212-5\n- 15.101', ['52.204-21', '52.212-5', '15.101']],
    ['FAR 52.204-21\n4.5', ['52.204-21']],
    ['FAR 52.204-21\n192.168.1.1\n555.123.4567', ['52.204-21']],
    ['DFARS 252.204-70123', ['252.204-70123']],
    ['DFARS 252.204-7012A', ['252.204-7012a']],
    ['DFARS 252.204\u20117012', ['252.204-7012']],
    ['FAR 15.404\u20101', ['15.404-1']],
    ['FAR 15.404\u20131', ['15.404-1']],
    ['FAR 15.404\u201315.405', ['15.404']],
    ['FAR 15.404\u201316.405', ['15.404']],
    ['FAR 15.404\u201016.405', ['15.404']],
    ['FAR 15.404-15.405', ['15.404']],
    ['(as required by the FAR) 3.101 Scope', []],
    ['as required by the FAR (§ 52.204-21), 52.212-5', ['52.204-21', '52.212-5']],
    ['FAR 1.2.3', []],
    ['FAR 52.204-21.5', []],
    ['under the FAR and 4.5.', []],
    ['so far 4.5 percent', []],
    ['FAR 4.5 percent more', []],
    ['far away', []],
    ['SO FAR 4.5 percent', []],
    ['FAR 52.204-21 Basic Safeguarding applies, and 3.5-inch disks', ['52.204-21']],
    ['FAR 52.204-21 Title, 1.5-1.8 percent', ['52.204-21']],
    ['FAR 52.204-21 Title\n4.5- 52.212-5 Terms', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21 Title\n4.5 52.212-5 Terms', ['52.204-21']],
    ['FAR 52.204-21 Title\n3.5-inch 52.212-5 Terms', ['52.204-21']],
    ['FAR 52.204-21, 1.2-3.4.5', ['52.204-21']],
    ['FAR applies to this\n52.212-5', []],
    ['FAR\n1. 4.5 percent', []],
    ['FAR:\n15.101', []],
    ['FAR: 9.5-10 hours', []],
    ['comply with the FAR and perform the following tasks:\n3.2-1 Submit', []],
  ])('reads %s', (input, citations) => {
    expect(extractAllCitations(input).items.map((item) => item.citation)).toEqual(citations);
  });
});

describe('a list that a title does not end', () => {
  it.each([
    [
      'FAR\n52.204-21 Basic Safeguarding (NOV 2021)\n52.212-5 Terms (NOV 2021)\n52.219-8 Utilization',
      ['52.204-21', '52.212-5', '52.219-8'],
    ],
    [
      'FAR 52.204-21, Basic Safeguarding (NOV 2021), and 52.204-25, Prohibition (NOV 2021)',
      ['52.204-21', '52.204-25'],
    ],
    ['FAR 52.212-3 Alt I, 52.219-8', ['52.212-3', '52.219-8']],
    ['FAR 52.204-21 Terms; (a) 52.212-5', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21 Terms\n(a) 52.212-5', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21 Terms\n- 52.212-5', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21, 1.2.3, 52.219-8', ['52.204-21', '52.219-8']],
    ['FAR 52.204-21 Terms for the car\n52.212-5', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21 Title,\u00a052.212-5', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21 Title 52.212-5', ['52.204-21']],
    ['FAR 52.204-21 Title\nfar away\n52.212-5', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21 Title (FAR 12.301)\n52.212-5 Terms', ['52.204-21', '12.301', '52.212-5']],
    ['FAR 52.204-21 CAR TITLE\n52.212-5', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21 Title, 52.212-5 4.5 percent', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21 Title (FAR)\n52.212-5', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21 (a) 4) and 52.212-5', ['52.204-21']],
    ['(FAR 52.204-21 (a) 4) and 52.212-5', ['52.204-21']],
    ['(FAR 52.204-21\n4) and 52.212-5', ['52.204-21']],
    ['(FAR 52.204-21\na) and 52.212-5', ['52.204-21']],
    ['FAR\n1. 52.204-21 Title\n2. 52.212-5 Title', ['52.204-21', '52.212-5']],
    ['FAR\n1) 52.204-21 Title\n2) 52.212-5 Title', ['52.204-21', '52.212-5']],
    ['FAR provision 2.1\n5)\n3.2-1\n231.101', ['2.1', '3.2-1']],
    ['FAR 52.204-21\n5) x\n52.212-5, 552.1', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21\n|\n52.212-5, 552.1', ['52.204-21', '52.212-5']],
    ['FAR:\n52.204-21 Title', ['52.204-21']],
    ['DFARS Clauses:\n252.204-7012 Title', ['252.204-7012']],
    [
      'FAR Required Clauses:\n| 52.204-21 | Basic Safeguarding |\n| 52.212-5 | Terms |',
      ['52.204-21', '52.212-5'],
    ],
    [
      'FAR:\n| Clause | Title |\n| --- | --- |\n| 52.204-21 | Basic |\n| 52.212-5 | Terms |',
      ['52.204-21', '52.212-5'],
    ],
    [
      'FAR Clauses\n| Clause | Title |\n| --- | --- |\n| 52.204-21 | Basic |\n| 52.212-5 | Terms |',
      ['52.204-21', '52.212-5'],
    ],
    [
      'FAR\n| Clause | Title |\n| --- | --- |\n| 52.204-21 | Basic |\n| 52.212-5 | Terms |',
      ['52.204-21', '52.212-5'],
    ],
    ['FAR:\n| 1 | 52.204-21 |', ['52.204-21']],
    ['FAR:\n| [X] | 52.212-5 |', ['52.212-5']],
    ['FAR 52.204-21\n1) 52.212-5\n252.204-7012', ['52.204-21', '52.212-5']],
    [
      'DFARS 252.204-7012\n| 52.204-21 | Basic Safeguarding |\n- 200.167-1 Government Property',
      ['252.204-7012', '200.167-1'],
    ],
    [
      'DFARS 252.204-7012\n| 52.204-21 |\n- 200.167-1, 552.1',
      ['252.204-7012', '200.167-1', '552.1'],
    ],
    ['FAR:\n| 1 | 52.204-21 |\n| 2 | 52.212-5 |', ['52.204-21', '52.212-5']],
    ['FAR:\n| ' + 'a'.repeat(197) + ' ' + ', '.repeat(60) + '52.204-21 Title', []],
    ['FAR:\nDFARS:\n52.204-21', []],
  ])('reads %s', (input, citations) => {
    expect(extractAllCitations(input).items.map((item) => item.citation)).toEqual(citations);
  });
});

describe('the list that follows one name', () => {
  it.each([
    ['FAR 52.204-21, 52.212-5 and 52.219-8 AND 52.204-21', ['52.204-21', '52.212-5', '52.219-8']],
    ['FAR 52.204-21; 52.212-5 & 52.219-8', ['52.204-21', '52.212-5', '52.219-8']],
    ['FAR 52.204-21 or 52.212-5 OR 52.219-8 / 52.204-21', ['52.204-21', '52.212-5', '52.219-8']],
    ['FAR 52.204-21 (b)(1), 52.212-5', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21, (DEVIATION 2024-O0013), 52.212-5', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21 Title, 252.204-7012', ['52.204-21']],
    ['FAR 52.204-21 Title\n252.204-7012', ['52.204-21']],
    ['FAR 52.204-21 Title\nDFARS:\n52.212-5', ['52.204-21']],
    ['FAR 52.204-21 Title\n**DFARS**\n52.212-5', ['52.204-21']],
    ['FAR 52.204-21 Title\nDFARS/PGI\n52.212-5', ['52.204-21']],
    ['FAR 52.204-21 Title\n(DFARS Clauses)\n52.212-5', ['52.204-21']],
    ['FAR 52.204-21 Title\nFederal Acquisition Regulation\n52.212-5', ['52.204-21']],
    [
      'FAR 52.204-21 Title\nDefense Federal Acquisition Regulation Supplement\n252.204-7012',
      ['52.204-21'],
    ],
    ['FAR 52.204-21 Title\nAFARS\n5152.209-4000', ['52.204-21']],
    ['FAR 52.204-21 T, 52.212-5 252.204-7012', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21 Title, 252.204-7012, 52.212-5', ['52.204-21']],
    ['FAR\n1. 150.101-1', []],
    ['FAR and DFARS Clauses:\n52.204-21\n252.204-7012', ['52.204-21']],
    ['FAR Clauses:\n52.204-21\n552.212-4', ['52.204-21']],
  ])('follows the list in %s', (input, citations) => {
    const report = verifyCitationsInStore(temp.store, input);
    expect(report.citations.map((entry) => entry.citation)).toEqual(citations);
    expect(report.citations.every((entry) => entry.status === 'verified')).toBe(true);
  });
});

describe('a name that starts a new list', () => {
  const withInnerSection = 'FAR 52.204-21 (see § 52.212-5), 52.219-8';
  it.each([
    ['FAR 52.204-21, DFARS 252.204-7012', ['FAR 52.204-21', 'DFARS 252.204-7012']],
    ['FAR 52.204-21, 48 CFR 52.204-21', ['FAR 52.204-21']],
    ['FAR § 52.204-21, DFARS § 252.204-7012', ['FAR 52.204-21', 'DFARS 252.204-7012']],
    [withInnerSection, ['FAR 52.204-21', '§ 52.212-5', 'FAR 52.219-8']],
    ['FAR § 52.204-21, 52.212-5', ['FAR 52.204-21', 'FAR 52.212-5']],
    ['FAR 52.204-21 (see DFARS) and 52.212-5', ['FAR 52.204-21', 'FAR 52.212-5']],
    ['FAR 52.204-21 Title, DFARS 252.204-7012', ['FAR 52.204-21', 'DFARS 252.204-7012']],
    ['FAR 52.204-21 Title, 48 CFR 52.212-5', ['FAR 52.204-21', '48 CFR 52.212-5']],
    ['FAR 52.204-21 Title, GSAR 52.212-5', ['FAR 52.204-21']],
    ['FAR 52.204-21 Title, AFFARS 52.212-5', ['FAR 52.204-21']],
    ['FAR 52.204-21 (see 52.212-5, 52.219-8)', ['FAR 52.204-21']],
    [
      'FAR 52.204-21 (see DFARS 252.204-7012), 52.212-5',
      ['FAR 52.204-21', 'DFARS 252.204-7012', 'FAR 52.212-5'],
    ],
    ['FAR § (see § 4.130) 52.204-21', ['§ 4.130', 'FAR 52.204-21']],
    [
      'FAR\n52.204-21 Title (FAR 4.1903)\n52.212-5 Title (FAR 12.301)\n52.219-8 Title',
      ['FAR 52.204-21', 'FAR 4.1903', 'FAR 52.212-5', 'FAR 12.301', 'FAR 52.219-8'],
    ],
    ['FAR 52.204-21 Title, § 4.130, 52.212-5', ['FAR 52.204-21', '§ 4.130', '§ 52.212-5']],
    [
      'FAR\n52.204-21 Title (FAR 4.1903(a))\n52.212-5 Title (FAR 12.301(b)(4))\n52.219-8 Title',
      ['FAR 52.204-21', 'FAR 4.1903', 'FAR 52.212-5', 'FAR 12.301', 'FAR 52.219-8'],
    ],
    [
      'FAR\n52.204-21 Title (FAR 4.1903(a)(b)(c))\n52.212-5 Title',
      ['FAR 52.204-21', 'FAR 4.1903', 'FAR 52.212-5'],
    ],
    [
      'FAR\n52.204-21 Title (see DFARS 204.7304(c))\n52.212-5 Title',
      ['FAR 52.204-21', 'DFARS 204.7304', 'FAR 52.212-5'],
    ],
  ])('reads %s', (input, raws) => {
    expect(extractAllCitations(input).items.map((item) => item.raw)).toEqual(raws);
  });
});

describe('a name whose part disagrees with it', () => {
  it('reports FAR 252.204-7012 instead of reading it', () => {
    const entry = verifyCitationsInStore(temp.store, 'FAR 252.204-7012').citations[0];
    expect(entry).toMatchObject({ status: 'mismatch', title: null, heading: null });
    expect(entry?.reason).toContain('FAR covers Title 48 parts 1-99');
    expect(entry?.reason).toContain('part 252');
  });

  it('reports a listed number outside the range, and reads the other name', () => {
    const listed = verifyCitationsInStore(temp.store, 'FAR 52.204-21, 150.1 applies');
    expect(listed.citations.map((entry) => entry.status)).toEqual(['verified', 'mismatch']);
    const beside = verifyCitationsInStore(temp.store, 'FAR 252.204-7012 and DFARS 252.204-7012');
    expect(beside.citations.map((entry) => entry.status)).toEqual(['mismatch', 'verified']);
    const both = verifyCitationsInStore(temp.store, 'FAR 150.1 and DFARS 150.1').citations;
    expect(both.map((entry) => entry.status)).toEqual(['mismatch', 'mismatch']);
    expect(both[1]?.reason).toContain('DFARS covers Title 48 parts 200-299');
  });
});

describe('a text with many citations', () => {
  it('caps the mismatches, and scans 200 000 characters without a quadratic pass', () => {
    const many = Array.from({ length: 105 }, (_, index) => `FAR ${100 + index}.1`).join(', ');
    const report = verifyCitationsInStore(temp.store, many);
    expect(report.summary.truncated).toBe(true);
    expect(report.citations.map((entry) => entry.status)).toEqual(Array(100).fill('mismatch'));
    const unit = 'FAR § 52.204-21, ';
    const hostile = unit.repeat(Math.floor(200_000 / unit.length)).padEnd(200_000, ' ');
    expect(hostile).toHaveLength(200_000);
    expect(verifyCitationsInStore(temp.store, hostile).citations).toHaveLength(1);
    const repeated = '(FAR) 1.1, '.repeat(16_666).padEnd(200_000, ' ');
    expect(verifyCitationsInStore(temp.store, repeated).citations).toHaveLength(1);
    const parenUnit = '(FAR 1.1-1), 1.1-1, ';
    const hostileParen = parenUnit
      .repeat(Math.floor(200_000 / parenUnit.length))
      .padEnd(200_000, ' ');
    expect(hostileParen).toHaveLength(200_000);
    expect(verifyCitationsInStore(temp.store, hostileParen).citations).toHaveLength(1);
    const layoutUnit = '(FAR 1.1-1) 1) | FAR: ';
    const hostileLayout = layoutUnit
      .repeat(Math.floor(200_000 / layoutUnit.length))
      .padEnd(200_000, ' ');
    expect(hostileLayout).toHaveLength(200_000);
    expect(verifyCitationsInStore(temp.store, hostileLayout).citations).toHaveLength(1);
    const enclosingUnit = '(FAR 52.204-21\n4) and 52.212-5\n';
    const hostileEnclosing = enclosingUnit
      .repeat(Math.floor(200_000 / enclosingUnit.length))
      .padEnd(200_000, ' ');
    expect(hostileEnclosing).toHaveLength(200_000);
    expect(verifyCitationsInStore(temp.store, hostileEnclosing).citations).toHaveLength(1);
    const titledUnit =
      'FAR 52.204-21 Basic Safeguarding of Covered Contractor Information Systems (NOV 2021) ' +
      'prose '.repeat(25) +
      '\n(a) ';
    const titled = titledUnit.repeat(Math.floor(200_000 / titledUnit.length)).padEnd(200_000, ' ');
    expect(titled).toHaveLength(200_000);
    expect(verifyCitationsInStore(temp.store, titled).citations).toHaveLength(1);
    for (const unit of ['FAR:\n', 'FAR:\r\n', 'DFARS Clauses:\n']) {
      const repeatedName = unit.repeat(Math.floor(200_000 / unit.length)).padEnd(200_000, ' ');
      expect(repeatedName).toHaveLength(200_000);
      expect(verifyCitationsInStore(temp.store, repeatedName).citations).toHaveLength(0);
    }
  });
});

/** Run the command the way a person does, and keep what it printed. */
async function citeCheck(text: string): Promise<{ code: number; out: string }> {
  let out = '';
  const code = await main(['cite-check', '--text', text], {
    env: { CFR_INDEX_PATH: temp.indexPath, CFR_AUTO_SYNC: '0' },
    out: (chunk) => (out += chunk),
    err: () => {},
  });
  return { code, out };
}

describe('the cite-check command', () => {
  it('reads a contract clause list, and fails a disagreement', async () => {
    const ok = await citeCheck(
      'Offerors shall comply with FAR 52.204-21, 52.212-5 and 52.219-8, and with DFARS 252.204-7012 (MAY 2024).',
    );
    expect(ok.code).toBe(0);
    expect(ok.out).toContain('[OK] 48 CFR 52.204-21');
    expect(ok.out).toContain('[OK] 48 CFR 252.204-7012');
    const bad = await citeCheck('Offerors shall comply with FAR 252.204-7012.');
    expect(bad.code).toBe(1);
    expect(bad.out).toContain('[MISMATCH] FAR 252.204-7012');
    expect(bad.out).toContain('parts 1-99');
  });

  it('reads a clause list whose titles run across lines', async () => {
    const lines = [
      'Offerors shall comply with each of these clauses:',
      'FAR',
      '52.204-21 Basic Safeguarding of Covered Contractor Information Systems (NOV 2021)',
      '52.212-5 Terms for Payment (FEB 2024)',
      '52.219-8 Utilization of Small Business Concerns (OCT 2020)',
      'The FAR 52.204-21, 52.212-5 and 52.219-8 clauses apply to every subcontract.',
      'DFARS',
      '252.204-7012 Safeguarding of Covered Defense Information and Cyber Incident Reporting (MAY 2024)',
      '252.204-7012 (MAY 2024) applies to this contract.',
      'The contractor shall flow down every clause listed above.',
      'This solicitation is issued under the FAR and the DFARS.',
      'End of the clause list.',
    ];
    const ok = await citeCheck(lines.join('\n'));
    expect(ok.code).toBe(0);
    expect(ok.out).toContain('[OK] 48 CFR 52.204-21');
    expect(ok.out).toContain('[OK] 48 CFR 52.212-5');
    expect(ok.out).toContain('[OK] 48 CFR 52.219-8');
    expect(ok.out).toContain('[OK] 48 CFR 252.204-7012');
    expect(ok.out).toContain('4 verified');
  });
});
