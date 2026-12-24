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

describe('the name a contractor writes in running text', () => {
  it.each([
    ['FAR 52.204-21', 'FAR 52.204-21', '52.204-21'],
    ['FAR clause 52.204-21', 'FAR 52.204-21', '52.204-21'],
    ['FAR § 52.204-21', 'FAR 52.204-21', '52.204-21'],
    ['FAR §§ 52.204-21', 'FAR 52.204-21', '52.204-21'],
    ['FAR clause § 52.204-21', 'FAR 52.204-21', '52.204-21'],
    ['DFARS 252.204-7012', 'DFARS 252.204-7012', '252.204-7012'],
    ['DFARS clause 252.204-7012', 'DFARS 252.204-7012', '252.204-7012'],
    ['FAR\n52.204-21', 'FAR 52.204-21', '52.204-21'],
    ['FAR\t52.204-21', 'FAR 52.204-21', '52.204-21'],
    ['FAR\u00a052.204-21', 'FAR 52.204-21', '52.204-21'],
    ['DFARS 215.404-71-1', 'DFARS 215.404-71-1', '215.404-71-1'],
    ['FAR 52.204-21 applies to this contract.', 'FAR 52.204-21', '52.204-21'],
    ['FAR 15.101.', 'FAR 15.101', '15.101'],
  ])('finds %s', (input, raw, citation) => {
    expect(extractAllCitations(input).items).toEqual([{ raw, title: 48, citation }]);
  });
});

describe('the list that follows one name', () => {
  it.each([
    ['FAR 52.204-21, 52.212-5 and 52.219-8', ['52.204-21', '52.212-5', '52.219-8']],
    ['FAR 52.204-21; 52.212-5', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21 & 52.212-5', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21 or 52.212-5', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21 OR 52.212-5', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21 AND 52.212-5', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21 (b)(1), 52.212-5', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21 (NOV 2024), 52.212-5', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21, (DEVIATION 2024-O0013), 52.212-5', ['52.204-21', '52.212-5']],
    ['FAR 52.204-21,\n52.212-5', ['52.204-21', '52.212-5']],
  ])('follows the list in %s', (input, citations) => {
    const report = verifyCitationsInStore(temp.store, input);
    expect(report.citations.map((entry) => entry.citation)).toEqual(citations);
    expect(report.citations.every((entry) => entry.status === 'verified')).toBe(true);
  });
});

describe('a name that starts a new list', () => {
  it('finds the DFARS name and the 48 CFR form beside a FAR list', () => {
    const named = extractAllCitations('FAR 52.204-21, DFARS 252.204-7012');
    expect(named.items.map((item) => item.raw)).toEqual(['FAR 52.204-21', 'DFARS 252.204-7012']);
    const titled = extractAllCitations('FAR 52.204-21, 48 CFR 52.204-21');
    expect(titled.items).toEqual([{ raw: 'FAR 52.204-21', title: 48, citation: '52.204-21' }]);
  });

  it('does not count a section sign twice', () => {
    const { items } = extractAllCitations('FAR § 52.204-21, DFARS § 252.204-7012');
    expect(items.map((item) => item.raw)).toEqual(['FAR 52.204-21', 'DFARS 252.204-7012']);
    const { items: inner } = extractAllCitations('FAR 52.204-21 (see also § 52.212-5)');
    expect(inner.map((item) => item.raw)).toEqual(['FAR 52.204-21', '§ 52.212-5']);
  });
});

describe('a name whose part disagrees with it', () => {
  it.each([
    ['FAR 252.204-7012', 'FAR covers Title 48 parts 1-99', 'part 252'],
    ['DFARS 52.204-21', 'DFARS covers Title 48 parts 200-299', 'part 52'],
    ['FAR 215.404-71-1', 'FAR covers Title 48 parts 1-99', 'part 215'],
  ])('reports %s instead of reading it', (input, range, part) => {
    const entry = verifyCitationsInStore(temp.store, input).citations[0];
    expect(entry).toMatchObject({ status: 'mismatch', title: null, heading: null });
    expect(entry?.reason).toContain(range);
    expect(entry?.reason).toContain(part);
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

describe('prose that is not a citation', () => {
  it.each(['so far 4.5 percent', 'FAR 4.5 percent more', 'far away', 'SO FAR 4.5 percent'])(
    'finds nothing in %s',
    (input) => expect(extractAllCitations(input).items).toEqual([]),
  );
});

describe('a text with many citations', () => {
  it('caps the mismatches the way it caps the found citations', () => {
    const many = Array.from({ length: 105 }, (_, index) => `FAR ${100 + index}.1`).join(', ');
    const report = verifyCitationsInStore(temp.store, many);
    expect(report.citations).toHaveLength(100);
    expect(report.summary.truncated).toBe(true);
    expect(report.citations.every((entry) => entry.status === 'mismatch')).toBe(true);
  });

  it('scans 200 000 characters without a quadratic pass', () => {
    const unit = 'FAR § 52.204-21, ';
    const hostile = unit.repeat(Math.floor(200_000 / unit.length)).padEnd(200_000, ' ');
    expect(hostile).toHaveLength(200_000);
    expect(verifyCitationsInStore(temp.store, hostile).citations).toHaveLength(1);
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
});
