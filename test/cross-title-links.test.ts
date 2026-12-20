import { afterAll, describe, expect, it } from 'vitest';
import { CFRService } from '../src/core/service.js';
import { extractCrossTitleReferences, extractReferences } from '../src/core/references.js';
import { makeSection, openTempStore } from './helpers.js';

/**
 * Offline fixture pin for the cross-title citation link design (issue #359).
 * See docs/research/cross-title-citation-links-2026-12-17.md.
 *
 * No network, no model calls. Every row is dated with FIXTURE_ISSUE_DATE so
 * local-index dated URLs (versus historical selector semantics, documented
 * in the design doc) are checked explicitly.
 */
const FIXTURE_ISSUE_DATE = '2026-01-01';

const temp = openTempStore({
  issueDate: FIXTURE_ISSUE_DATE,
  sections: [
    makeSection({
      title: 12,
      part: '1026',
      citation: '1026.17',
      path: '/title:12/chapter:I/part:1026',
      heading: 'Boundary requirements.',
      text: 'For subcontracting see 48 CFR 52.219-9, and see 5 CFR 2635.101 (unindexed title), plus 48 CFR 2635.101 (missing in indexed Title 48), and 48 CFR 4.1 (part-scoped). Also see § 52.219-9.',
    }),
    // Same citation number exists locally in Title 12 (citing title) AND in Title 48.
    makeSection({
      title: 12,
      part: '1026',
      citation: '52.219-9',
      path: '/title:12/chapter:I/part:1026',
      heading: 'Local counterpart in Title 12.',
      text: 'This Title 12 counterpart holds the same section number as a FAR provision.',
    }),
    makeSection({
      title: 48,
      part: '52',
      citation: '52.219-9',
      path: '/title:48/chapter:I/part:52',
      heading: 'Small business subcontracting program.',
      text: 'The actual FAR provision in Title 48.',
    }),
    // Part-disambiguated keys minted by resolveDuplicateCitations (sync.ts).
    makeSection({
      title: 48,
      part: '4',
      citation: '4.1 (part 4)',
      path: '/title:48/chapter:I/part:4',
      heading: 'Part 4 version.',
      text: 'Duplicate 4.1 text in part four.',
    }),
    makeSection({
      title: 48,
      part: '5',
      citation: '4.1 (part 5)',
      path: '/title:48/chapter:I/part:5',
      heading: 'Part 5 version.',
      text: 'Duplicate 4.1 text in part five.',
    }),
    // Cross-title duplicate citation for untitled-read ambiguity.
    makeSection({
      title: 12,
      part: '1',
      citation: '1.1',
      path: '/title:12/chapter:I/part:1',
      heading: 'Title 12 duplicate.',
      text: 'Authority in Title 12.',
    }),
    makeSection({
      title: 38,
      part: '1',
      citation: '1.1',
      path: '/title:38/chapter:I/part:1',
      heading: 'Title 38 duplicate.',
      text: 'Authority in Title 38.',
    }),
  ],
});

const service = new CFRService(temp.store, 7);

afterAll(() => {
  temp.cleanup();
});

describe('cross-title citation links (issue #359 design fixture)', () => {
  it('keeps extractReferences scoped to the citing title today', () => {
    const row = temp.store.getSection('1026.17', 'section', 12);
    expect(row).not.toBeNull();
    // Bare § 52.219-9 stays local; explicit 48 CFR 52.219-9 and 5 CFR 2635.101 are foreign.
    expect(extractReferences(row?.text ?? '', 12)).toEqual(['52.219-9']);
  });

  it('resolves an explicit cross-title target through public getSection with its own title and dated URL', () => {
    const citing = service.getSection('1026.17', 12);
    expect(citing.title).toBe(12);
    expect(citing.sourceUrlAtIndexDate).toContain(`/on/${FIXTURE_ISSUE_DATE}/title-12/`);

    const target = service.getSection('48 CFR 52.219-9');
    expect(target.title).toBe(48);
    expect(target.citation).toBe('52.219-9');
    expect(target.heading).toBe('Small business subcontracting program.');
    expect(target.sourceUrlAtIndexDate).toBe(
      `https://www.ecfr.gov/on/${FIXTURE_ISSUE_DATE}/title-48/section-52.219-9`,
    );
  });

  it('keeps bare § references title-local in references and citedBy', () => {
    const citing = service.getSection('1026.17', 12);
    expect(citing.references).toContainEqual({ citation: '52.219-9', available: true });
    expect(service.getSection('52.219-9', 12).citedBy).toEqual(['1026.17']);
    expect(service.getSection('52.219-9', 48).citedBy).toEqual([]);
  });

  it('never falls back to the citing title for an explicit foreign title', () => {
    // Title 12 has a 52.219-9 row, but Title 5 does not exist in the index at all.
    expect(() => service.getSection('5 CFR 52.219-9')).toThrow(/Title 5/);
    expect(() => service.getSection('52.219-9', 5)).toThrow(/Title 5/);
    // Missing section in an indexed title (Title 48 has no 2635.101).
    expect(() => service.getSection('48 CFR 2635.101')).toThrow(/Title 48/);
    // The same number inside Title 12 stays a Title 12 read only when asked as Title 12.
    const local = service.getSection('12 CFR 52.219-9');
    expect(local.title).toBe(12);
    expect(local.heading).toBe('Local counterpart in Title 12.');
  });

  it('distinguishes part-disambiguated targets from absent citations', () => {
    // Exact-key hasSection misses part-disambiguated rows; partScopedSiblings finds them.
    expect(temp.store.hasSection('4.1', 48)).toBe(false);
    expect(
      temp.store
        .partScopedSiblings('4.1')
        .filter((row) => row.title === 48)
        .map((row) => row.citation),
    ).toEqual(['4.1 (part 4)', '4.1 (part 5)']);
    expect(() => service.getSection('48 CFR 4.1')).toThrow(
      /stored part-scoped as 4\.1 \(part 4\), 4\.1 \(part 5\)/,
    );
    expect(service.getSection('48 CFR 4.1 (part 4)').heading).toBe('Part 4 version.');
  });

  it('refuses an untitled citation held in multiple titles and names the title choices', () => {
    expect(() => service.getSection('1.1')).toThrow(
      /ambiguous citation 1\.1.*12 CFR.*38 C\.F\.R\./,
    );
    expect(service.getSection('1.1', 38).heading).toBe('Title 38 duplicate.');
  });

  it('keeps cross-title edges out of same-title citedBy and citationSupport', () => {
    const far = service.getSection('52.219-9', 48);
    expect(far.references).toEqual([]);
    expect(far.citedBy).toEqual([]);
    expect(far.citationSupport).toEqual({ total: 0, part: 0, subjectGroup: 0 });
  });

  it('extracts and resolves crossReferences with available, missing, and part-scoped states', () => {
    const citing = service.getSection('1026.17', 12);
    expect(extractCrossTitleReferences(citing.text, 12)).toEqual([
      { title: 5, citation: '2635.101' },
      { title: 48, citation: '2635.101' },
      { title: 48, citation: '4.1' },
      { title: 48, citation: '52.219-9' },
    ]);
    expect(citing.crossReferences).toEqual([
      {
        title: 5,
        citation: '2635.101',
        available: false,
        ecfrUrl: 'https://www.ecfr.gov/current/title-5/section-2635.101',
      },
      {
        title: 48,
        citation: '2635.101',
        available: false,
        ecfrUrl: 'https://www.ecfr.gov/current/title-48/section-2635.101',
      },
      {
        title: 48,
        citation: '4.1',
        available: false,
        candidates: ['4.1 (part 4)', '4.1 (part 5)'],
        ecfrUrl: 'https://www.ecfr.gov/current/title-48/section-4.1',
      },
      {
        title: 48,
        citation: '52.219-9',
        available: true,
        ecfrUrl: 'https://www.ecfr.gov/current/title-48/section-52.219-9',
      },
    ]);
  });

  it('ignores out-of-range title numbers and same-title citations in extractCrossTitleReferences', () => {
    expect(
      extractCrossTitleReferences('See 0 CFR 1.1, 51 CFR 2.2, 38 CFR 3.303, and 28 CFR 16.3.', 38),
    ).toEqual([{ title: 28, citation: '16.3' }]);
  });
});
