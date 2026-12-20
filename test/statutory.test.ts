import { describe, expect, it } from 'vitest';
import { CFRService } from '../src/core/service.js';
import { syncIndex } from '../src/core/sync.js';
import type { EcfrApi } from '../src/core/ecfr.js';
import { parseUscCitations } from '../src/core/statutory.js';
import { uscUrlFor } from '../src/core/urls.js';
import { createTestLogger, FIXTURE_STRUCTURE, makeSection, openTempStore } from './helpers.js';

/**
 * Statutory authority (issue #399, core slice): U.S. Code citations from
 * section/part/subpart authority notes, derived at read time from the
 * section's own text plus per-title meta captured at sync. No schema
 * change: indexes synced before this feature simply have no part/subpart
 * meta and report section-scope authority only.
 */
describe('parseUscCitations', () => {
  it('expands list citations into one entry per section', () => {
    expect(parseUscCitations('(Authority: 5 U.S.C. 301, 552, 552a, 553)')).toEqual([
      { uscTitle: 5, uscSection: '301' },
      { uscTitle: 5, uscSection: '552' },
      { uscTitle: 5, uscSection: '552a' },
      { uscTitle: 5, uscSection: '553' },
    ]);
  });

  it('handles § forms, et seq., and multiple titles in one note', () => {
    expect(parseUscCitations('Authority: 38 U.S.C. § 3101 et seq.; 5 U.S.C. 552')).toEqual([
      { uscTitle: 38, uscSection: '3101' },
      { uscTitle: 5, uscSection: '552' },
    ]);
  });

  it('builds OLRC granule URLs and refuses out-of-range titles', () => {
    expect(uscUrlFor(5, '552')).toBe(
      'https://uscode.house.gov/view.xhtml?req=granuleid:USC-prelim-title5-section552&num=0&edition=prelim',
    );
    expect(uscUrlFor(99, '1')).toBeNull();
  });
});

describe('statutoryAuthority on section reads', () => {
  const temp = openTempStore({
    sections: [
      makeSection({
        citation: '4.125',
        title: 38,
        part: '4',
        subpart: 'B',
        heading: 'Diagnosis.',
        text: 'Body paragraph mentions 5 U.S.C. 9999 in passing.\n\n(Authority: 38 U.S.C. 1155; 5 U.S.C. 301, 552, 552a, 553)',
        markdown: 'Body.',
      }),
      makeSection({
        citation: '4.130',
        title: 38,
        part: '4',
        heading: 'Evaluation.',
        text: 'No authority note here.',
        markdown: 'No authority note here.',
      }),
    ],
  });
  temp.store.setMeta('title.38.part_authority.4', '(Authority: 38 U.S.C. 3101 et seq.)');
  temp.store.setMeta('title.38.subpart_authority.4.B', 'Authority: 5 U.S.C. 552');

  const service = new CFRService(temp.store, 7);

  it('derives section-scope authority from the Authority block only, deduped across scopes', () => {
    const authority = service.getSection('4.125').statutoryAuthority;
    expect(authority.map((a) => `${a.uscTitle}:${a.uscSection}:${a.scope}`)).toEqual([
      '38:1155:section',
      '5:301:section',
      '5:552:section',
      '5:552a:section',
      '5:553:section',
      '38:3101:part',
    ]);
    // The subpart note repeats 5 U.S.C. 552 — deduped to the section scope.
    // The body mention of 5 U.S.C. 9999 is not an authority citation.
    expect(authority.some((a) => a.uscSection === '9999')).toBe(false);
    expect(authority.find((a) => a.uscSection === '552')?.url).toBe(
      'https://uscode.house.gov/view.xhtml?req=granuleid:USC-prelim-title5-section552&num=0&edition=prelim',
    );
  });

  it('inherits subpart and part authority onto sections without their own note', () => {
    // 4.130 sits in subpart B (the makeSection default), so it inherits
    // the subpart note (5 U.S.C. 552) ahead of the part note.
    const authority = service.getSection('4.130').statutoryAuthority;
    expect(authority.map((a) => `${a.uscTitle}:${a.uscSection}:${a.scope}`)).toEqual([
      '5:552:subpart',
      '38:3101:part',
    ]);
  });
});

describe('sync captures part/subpart authority into per-title meta', () => {
  it('records authority texts keyed by part and part+subpart', async () => {
    const temp = openTempStore({ seed: false });
    try {
      const ecfr = {
        getTitleSchedule: async () => ({ upToDateAsOf: '2026-10-09' }),
        getStructureJson: async () => FIXTURE_STRUCTURE,
        getFullTitleXml: async () => `<?xml version="1.0" encoding="UTF-8"?>
<ECFR>
<DIV1 N="38" TYPE="TITLE"><HEAD>Title 38</HEAD>
<DIV3 N="I" TYPE="CHAPTER"><HEAD>Chapter I</HEAD>
<DIV5 N="4" TYPE="PART"><HEAD>Part 4</HEAD>
<SECAUTH TYPE="N">(Authority: 5 U.S.C. 301, 552)</SECAUTH>
<DIV6 N="B" TYPE="SUBPART"><HEAD>Subpart B</HEAD>
<SECAUTH TYPE="N">(Authority: 38 U.S.C. 1155)</SECAUTH>
<DIV8 N="4.125" TYPE="SECTION"><HEAD>§ 4.125 Diagnosis.</HEAD><P>Body text.</P></DIV8>
</DIV6>
</DIV5>
</DIV3>
</ECFR>`,
      } as unknown as EcfrApi;

      await syncIndex({ ecfr, store: temp.store, logger: createTestLogger() });
      expect(temp.store.getMeta('title.38.part_authority.4')).toContain('5 U.S.C. 301');
      expect(temp.store.getMeta('title.38.subpart_authority.4.B')).toContain('38 U.S.C. 1155');

      const service = new CFRService(temp.store, 7);
      const authority = service.getSection('4.125').statutoryAuthority;
      expect(authority.map((a) => `${a.uscTitle}:${a.uscSection}:${a.scope}`)).toEqual([
        '38:1155:subpart',
        '5:301:part',
        '5:552:part',
      ]);
    } finally {
      temp.cleanup();
    }
  });
});
