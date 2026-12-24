/**
 * The agency-supplement SCAN (issue #437): the forms in running text.
 *
 * The agency NAME is written in capitals in a document, so the scan reads
 * `FAR 52.204-21` and leaves `so far 4.5 percent` alone. A separator may be
 * any whitespace (a line break, a tab, a non-breaking space); a list runs to
 * `,`, `and` and `, and`, and an item may carry the date it was read at. A
 * part is a whole number, and a plural `Parts` carries a list.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { formatCiteCheckReport } from '../src/commands/cite-check.js';
import { extractAllCitations, verifyCitationsInStore } from '../src/core/cite-check.js';
import { ISSUE_DATE, openTitle48Store } from './far-dfars-fixture.js';

const temp = openTitle48Store();

afterAll(() => {
  temp.cleanup();
});

/** The citations a text holds, in the order the text wrote them. */
function citations(text: string): string[] {
  return extractAllCitations(text).items.map((item) => item.citation);
}

describe('the scan finds the forms in running text', () => {
  it("finds the issue's own sentence", () => {
    const { items, warnings } = extractAllCitations(
      'Offerors shall comply with FAR 52.204-21 and DFARS 252.204-7012 (MAY 2024).',
    );
    expect(warnings).toEqual([]);
    expect(items).toEqual([
      { raw: 'FAR 52.204-21', title: 48, citation: '52.204-21' },
      { raw: 'DFARS 252.204-7012', title: 48, citation: '252.204-7012' },
    ]);
  });

  it('finds every form the parser reads, alone and in a list', () => {
    expect(citations('Comply with FAR 52.204-21.')).toEqual(['52.204-21']);
    expect(citations('Comply with FAR clause 52.204-21.')).toEqual(['52.204-21']);
    expect(citations('Comply with DFARS clause 252.204-7021.')).toEqual(['252.204-7021']);
    expect(citations('Comply with FAR 52.204-21, FAR 52.212-5.')).toEqual([
      '52.204-21',
      '52.212-5',
    ]);
    // A list whose prefix is written once runs to `,`, `and` and `, and`.
    expect(citations('Comply with FAR 52.204-21, 52.212-5 and 15.101.')).toEqual([
      '52.204-21',
      '52.212-5',
      '15.101',
    ]);
    expect(citations('Comply with FAR 52.204-21, and 52.212-5.')).toEqual([
      '52.204-21',
      '52.212-5',
    ]);
    // A date parenthetical does not end the list.
    expect(
      citations('DFARS 252.204-7012 (MAY 2024), 252.204-7019 and in FAR Parts 15 and 16.'),
    ).toEqual(['252.204-7012', '252.204-7019', '15', '16']);
  });

  it('finds the forms whatever whitespace separates them', () => {
    // A line break, a tab and a non-breaking space are all separators: a
    // citation must not vanish because the document wrapped it.
    expect(citations('Comply with FAR\n52.204-21.')).toEqual(['52.204-21']);
    expect(citations('Comply with FAR\t52.204-21.')).toEqual(['52.204-21']);
    expect(citations('Comply with FAR\u00a052.204-21.')).toEqual(['52.204-21']);
    expect(citations('Comply with FAR\n§ 52.204-21.')).toEqual(['52.204-21']);
    expect(citations('Comply with DFARS\nclause 252.204-7012.')).toEqual(['252.204-7012']);
    expect(citations('Comply with FAR\nPart 15.')).toEqual(['15']);
    // The base reader's own form keeps working across a line break.
    expect(citations('See 48 CFR\n§ 4.125.')).toEqual(['4.125']);
  });

  it('counts a § after the prefix once, not twice', () => {
    // The bare `§ X.Y` scan must skip what the agency scan already took.
    expect(citations('Comply with FAR § 52.204-21.')).toEqual(['52.204-21']);
  });

  it('finds the forms mixed with the other citation shapes', () => {
    expect(citations('See 38 CFR 4.130, § 4.125 and FAR 52.204-21 in the same sentence.')).toEqual([
      '4.130',
      '4.125',
      '52.204-21',
    ]);
  });
});

describe('the scan reads the capitals a document writes', () => {
  it('says nothing about a lower-case word in front of a number', () => {
    // In running text an agency's name is written in capitals; `so far 4.5
    // percent` is prose, and a scan that reported it would put a defect in
    // every clean document.
    for (const text of [
      'so far 4.5 percent of the time.',
      'far 52.204-21 in prose',
      'Comply with gsar 52.212-5.',
    ]) {
      const report = verifyCitationsInStore(temp.store, text);
      expect(report.citations, text).toEqual([]);
      expect(report.warnings, text).toBeUndefined();
    }
    expect(citations('FAR 52.204-21 in prose')).toEqual(['52.204-21']);
  });

  it('says nothing about ordinary prose, and nothing about a sliced name', () => {
    for (const form of [
      'PART 3.2',
      'NOTE 3.2',
      'SEE 4.1',
      'SEC 2.1',
      'ITEM 1.2',
      'CLAUSE 3.2',
      'Section 4.1',
      'X-FAR 52.204-21',
      'G-DFARS 252.204-7012',
    ]) {
      const report = verifyCitationsInStore(temp.store, `Comply with ${form} of this order.`);
      expect(report.citations, form).toEqual([]);
      expect(report.warnings, form).toBeUndefined();
      expect(report.summary.total, form).toBe(0);
    }
  });
});

describe('the scan reads the part forms', () => {
  it('reads a part as a part, and a plural as the list it is', () => {
    expect(extractAllCitations('Read FAR Part 15 and DFARS Part 252.').items).toEqual([
      { raw: 'FAR Part 15', title: 48, citation: '15', kind: 'part' },
      { raw: 'DFARS Part 252', title: 48, citation: '252', kind: 'part' },
    ]);
    for (const text of ['Read FAR Parts 15, 16.', 'Read FAR Parts 15 and 16.']) {
      expect(extractAllCitations(text).items, text).toEqual([
        { raw: 'FAR Part 15', title: 48, citation: '15', kind: 'part' },
        { raw: 'FAR Part 16', title: 48, citation: '16', kind: 'part' },
      ]);
    }
  });

  it('takes one item from a singular part, whatever follows it', () => {
    // `FAR part 15, 2024 edition` names part 15 — and nothing else: the
    // edition is not a part, and reading it as one would report a mismatch
    // the document does not have.
    const report = verifyCitationsInStore(temp.store, 'Read FAR part 15, 2024 edition.');
    expect(report.warnings).toBeUndefined();
    expect(report.citations[0]).toMatchObject({ raw: 'FAR Part 15', citation: '15' });
  });

  it('skips a body that is not a part number', () => {
    // `Part 52.204-21` names a section and `Part 15.4` is not a part at
    // all: neither is a part citation.
    for (const text of ['Read FAR Part 52.204-21.', 'Read FAR Part 15.4.']) {
      const report = verifyCitationsInStore(temp.store, text);
      expect(report.citations, text).toEqual([]);
      expect(report.warnings, text).toBeUndefined();
    }
  });
});

describe('the scan refuses what it cannot resolve', () => {
  it('reports a mismatched form instead of verifying it', () => {
    // Never verified, never corrected to the DFARS form.
    for (const text of ['Comply with FAR 252.204-7012.', 'Read FAR Part 252.']) {
      const { items, warnings } = extractAllCitations(text);
      expect(items, text).toEqual([]);
      expect(warnings, text).toHaveLength(1);
      expect(warnings[0]?.kind, text).toBe('mismatch');
    }
    expect(extractAllCitations('Comply with FAR 252.204-7012.').warnings[0]?.message).toContain(
      'chapter 2',
    );
  });

  it('refuses a real acquisition regulation by name', () => {
    for (const name of ['GSAR', 'AGAR', 'AIDAR', 'NAR', 'DLAD', 'DLA', 'ADF']) {
      const report = verifyCitationsInStore(temp.store, `Comply with ${name} 52.212-5.`);
      expect(report.citations, name).toEqual([]);
      expect(report.warnings, name).toHaveLength(1);
      expect(report.warnings?.[0]?.raw, name).toBe(`${name} 52.212-5`);
      expect(report.warnings?.[0]?.message, name).toContain('not a supported agency supplement');
      expect(report.warnings?.[0]?.kind, name).toBe('unsupported');
      // A refusal is not a citation, so the summary keeps its shape.
      expect(report.summary, name).toEqual({
        total: 0,
        verified: 0,
        missing: 0,
        unindexedTitle: 0,
        ambiguous: 0,
        truncated: false,
      });
    }
  });

  it('refuses a refused form whole, § and part included', () => {
    const forms: ReadonlyArray<readonly [string, string]> = [
      ['Comply with GSAR § 52.212-5.', 'GSAR § 52.212-5'],
      ['Comply with GSAR Part 52.', 'GSAR Part 52'],
    ];
    for (const [text, raw] of forms) {
      const report = verifyCitationsInStore(temp.store, text);
      expect(report.citations, text).toEqual([]);
      expect(report.warnings, text).toHaveLength(1);
      expect(report.warnings?.[0]?.raw, text).toBe(raw);
      expect(report.warnings?.[0]?.kind, text).toBe('unsupported');
    }
  });

  it('warns once for a repeated form', () => {
    const report = verifyCitationsInStore(
      temp.store,
      'FAR 252.204-7012 and FAR 252.204-7012 and GSAR 52.212-5 and GSAR 52.212-5.',
    );
    expect(report.warnings).toHaveLength(2);
    expect(report.warnings?.map((warning) => warning.raw)).toEqual([
      'FAR 252.204-7012',
      'GSAR 52.212-5',
    ]);
    expect(report.warnings?.map((warning) => warning.kind)).toEqual(['mismatch', 'unsupported']);
  });

  it('labels the two refusals differently in the terminal report', () => {
    const unsupported = formatCiteCheckReport(
      verifyCitationsInStore(temp.store, 'Comply with GSAR 52.212-5.'),
    );
    expect(unsupported).toContain('[UNSUPPORTED] GSAR 52.212-5');
    const mismatch = formatCiteCheckReport(
      verifyCitationsInStore(temp.store, 'Comply with FAR 252.204-7012.'),
    );
    expect(mismatch).toContain('[MISMATCH] FAR 252.204-7012');
  });
});

describe('the scan verifies the forms against the index', () => {
  it('verifies a clause', () => {
    const report = verifyCitationsInStore(
      temp.store,
      'Offerors shall comply with FAR 52.204-21 and DFARS 252.204-7012 (MAY 2024).',
    );
    expect(report.summary).toEqual({
      total: 2,
      verified: 2,
      missing: 0,
      unindexedTitle: 0,
      ambiguous: 0,
      truncated: false,
    });
    expect(report.citations[0]).toMatchObject({
      raw: 'FAR 52.204-21',
      title: 48,
      citation: '52.204-21',
      status: 'verified',
      sourceUrl: 'https://www.ecfr.gov/current/title-48/section-52.204-21',
    });
    // A report with no refusal carries no `warnings` key at all.
    expect(report.warnings).toBeUndefined();
  });

  it("verifies a part against the index's parts, with a part permalink", () => {
    const report = verifyCitationsInStore(temp.store, 'Read FAR Part 15.');
    expect(report.citations[0]).toMatchObject({
      raw: 'FAR Part 15',
      title: 48,
      citation: '15',
      status: 'verified',
      sourceUrl: 'https://www.ecfr.gov/current/title-48/part-15',
    });
    // Never a section-shaped URL for a part.
    expect(report.citations[0]?.sourceUrl).not.toContain('section-');
    expect(report.citations[0]?.sourceUrlAtIndexDate).toContain(
      `/on/${ISSUE_DATE}/title-48/part-15`,
    );
  });

  it('reads a zero-padded part as the part the index holds', () => {
    const padded = verifyCitationsInStore(temp.store, 'Read FAR Part 015.');
    expect(padded.citations[0]).toMatchObject({ citation: '15', status: 'verified' });
    // The raw form still says how the text wrote it.
    expect(padded.citations[0]?.raw).toBe('FAR Part 015');
  });

  it('reports a part the index does not hold as missing', () => {
    const report = verifyCitationsInStore(temp.store, 'Read FAR Part 99.');
    expect(report.citations[0]).toMatchObject({
      raw: 'FAR Part 99',
      title: 48,
      citation: '99',
      status: 'missing',
      sourceUrl: null,
    });
  });

  it('reports a mismatch beside the citations it did check', () => {
    const report = verifyCitationsInStore(
      temp.store,
      'Comply with FAR 52.204-21 and FAR 252.204-7012.',
    );
    expect(report.summary.total).toBe(1);
    expect(report.citations[0]).toMatchObject({ raw: 'FAR 52.204-21', status: 'verified' });
    expect(report.warnings).toHaveLength(1);
    expect(report.warnings?.[0]?.raw).toBe('FAR 252.204-7012');
    expect(report.warnings?.[0]?.message).toContain('does not resolve');
  });
});
