import { afterAll, describe, expect, it } from 'vitest';
import { agencyProblem, exactPublishedCitation } from '../src/core/citations.js';
import { historicalSection } from '../src/core/historical.js';
import { redlineSection } from '../src/core/redline.js';
import { parseSectionRenderer } from '../src/core/renderer.js';
import { CFRService } from '../src/core/service.js';
import { HttpError } from '../src/core/http-client.js';
import type { EcfrApi } from '../src/core/ecfr.js';
import { createTestLogger, makeSection, openTempStore } from './helpers.js';

/**
 * A provision whose OWN identifier ends in a parenthesis.
 *
 * Title 48 § 312.202(d) is published under exactly that identifier: eCFR's
 * Part 312 at issue date 2026-12-28 holds `<DIV8 N="312.202(d)">` and no
 * plain § 312.202 beside it (the whole title holds exactly one identifier
 * with a parenthesis). A reader that takes the parenthesis off as a
 * paragraph designator therefore never reaches the provision it was asked
 * for — it reads a different provision, or none.
 */
const PUBLISHED_HEADING = 'Market research and description of agency need.';

const PUBLISHED_TEXT =
  'Whenever a requiring activity specifies electronic and information technology ' +
  '(EIT) supplies and services subject to Section 508 of the Rehabilitation Act ' +
  'of 1973, as amended, the requiring activity shall acquire commercially ' +
  'available supplies and services to the maximum extent possible while ' +
  'ensuring Section 508 compliance. See part 339.';

const published = makeSection({
  title: 48,
  chapter: '3',
  part: '312',
  subpart: '312.2',
  citation: '312.202(d)',
  path: '/title:48/chapter:3/part:312/subpart:312.2',
  heading: PUBLISHED_HEADING,
  text: PUBLISHED_TEXT,
});

/** The same part, published as a plain section with paragraphs of its own. */
const plain = makeSection({
  title: 48,
  chapter: '3',
  part: '312',
  subpart: '312.2',
  citation: '312.202',
  path: '/title:48/chapter:3/part:312/subpart:312.2',
  heading: 'Market research and description of agency need.',
});

const publishedOnly = openTempStore({ sections: [published] });
const both = openTempStore({ sections: [published, plain] });
const plainOnly = openTempStore({ sections: [plain] });

const publishedService = new CFRService(publishedOnly.store, 7);
const bothService = new CFRService(both.store, 7);
const plainService = new CFRService(plainOnly.store, 7);

afterAll(() => {
  publishedOnly.cleanup();
  both.cleanup();
  plainOnly.cleanup();
});

describe('a provision the CFR publishes under a parenthesis', () => {
  it('names the published identifier before the body under it', () => {
    expect(exactPublishedCitation('48 CFR 312.202(d)')).toBe('312.202(d)');
    expect(exactPublishedCitation('312.202(d)')).toBe('312.202(d)');
    expect(exactPublishedCitation('48 CFR 312.202 (d)')).toBe('312.202(d)');
  });

  it('names no published identifier for a word, a date or a chain', () => {
    // A word and a date are never part of an identifier, and a chain of
    // designators names a paragraph, not a provision.
    expect(exactPublishedCitation('48 CFR 312.202 (note)')).toBeNull();
    expect(exactPublishedCitation('48 CFR 312.202 (NOV 2024)')).toBeNull();
    expect(exactPublishedCitation('48 CFR 52.204-21(b)(1)')).toBeNull();
  });
});

describe('the section read', () => {
  it('reads the identifier the CFR publishes', () => {
    const section = publishedService.getSection('48 CFR 312.202(d)');
    expect(section.citation).toBe('312.202(d)');
    expect(section.title).toBe(48);
    expect(section.heading).toBe(PUBLISHED_HEADING);
  });

  it('reads the untitled form too', () => {
    const section = publishedService.getSection('312.202(d)');
    expect(section.citation).toBe('312.202(d)');
    expect(section.title).toBe(48);
  });

  it('reads the exact one when the index holds both', () => {
    const section = bothService.getSection('48 CFR 312.202(d)');
    expect(section.citation).toBe('312.202(d)');
    expect(section.heading).toBe(PUBLISHED_HEADING);
  });

  it('still reads the body under the parenthesis when only that is held', () => {
    // The designator names the paragraph it points at when the index holds
    // no provision under the published identifier.
    const section = plainService.getSection('48 CFR 312.202(d)');
    expect(section.citation).toBe('312.202');
  });
});

describe('the search', () => {
  it('pins the identifier the CFR publishes', () => {
    const result = publishedService.search({ query: '48 CFR 312.202(d)' });
    expect(result.hits[0]).toMatchObject({ title: 48, citation: '312.202(d)', direct: true });
  });

  it('pins the exact one when the index holds both', () => {
    const result = bothService.search({ query: '48 CFR 312.202(d)' });
    expect(result.hits[0]).toMatchObject({ title: 48, citation: '312.202(d)', direct: true });
  });
});

describe('the renderer fallback', () => {
  it('stores the section under the identifier the CFR publishes', () => {
    const metadata = JSON.stringify({
      citation: '48 CFR 312.202(d)',
      path: '/title-48/chapter-3/part-312/subpart-312.2/section-312.202(d)',
    });
    const html =
      `<div class="section"><h4 data-hierarchy-metadata='${metadata}'>` +
      `§ 312.202(d) ${PUBLISHED_HEADING}</h4><div class="content">` +
      `<p>${PUBLISHED_TEXT}</p></div></div>`;
    const section = parseSectionRenderer(html, '312.202(d)', 48);
    expect(section.citation).toBe('312.202(d)');
    expect(section.heading).toBe(PUBLISHED_HEADING);
  });
});

const AT_DATE = '2026-12-28';
const EARLIER_DATE = '2026-01-01';

/** Title 48 as eCFR serves it: the published identifier, in its own DIV8. */
function title48Xml(body: string): string {
  return (
    `<ECFR><DIV1 N="48" TYPE="TITLE"><HEAD>Title 48</HEAD>` +
    `<DIV3 N="3" TYPE="CHAPTER"><HEAD>Chapter 3</HEAD>` +
    `<DIV5 N="312" TYPE="PART"><HEAD>Part 312</HEAD>` +
    `<DIV6 N="312.2" TYPE="SUBPART"><HEAD>Subpart 312.2</HEAD>` +
    `<DIV8 N="312.202(d)" TYPE="SECTION">` +
    `<HEAD>312.202(d) ${PUBLISHED_HEADING}</HEAD><P>${body}</P></DIV8>` +
    `</DIV6></DIV5></DIV3></DIV1></ECFR>`
  );
}

/** Offline eCFR stub: serves the document for one date, 404s for anything else. */
function stubEcfr(xmlByDate: Readonly<Record<string, string>>): EcfrApi {
  return {
    getFullTitleXml: async (issueDate: string) => {
      const xml = xmlByDate[issueDate];
      if (xml === undefined) {
        throw new HttpError(`HTTP 404 for ${issueDate}`, issueDate, 404);
      }
      return xml;
    },
  } as unknown as EcfrApi;
}

describe('the dated reads', () => {
  it('reads the provision the CFR published at that date', async () => {
    const deps = {
      ecfr: stubEcfr({ [AT_DATE]: title48Xml(PUBLISHED_TEXT) }),
      logger: createTestLogger(),
    };
    const section = await historicalSection(deps, AT_DATE, '48 CFR 312.202(d)');
    expect(section.citation).toBe('312.202(d)');
    expect(section.title).toBe(48);
    expect(section.text).toContain('Section 508');
  });

  it('redlines the provision the CFR published at those dates', async () => {
    const deps = {
      ecfr: stubEcfr({
        [EARLIER_DATE]: title48Xml('The text as it stood then.'),
        [AT_DATE]: title48Xml(PUBLISHED_TEXT),
      }),
      logger: createTestLogger(),
    };
    const report = await redlineSection(deps, EARLIER_DATE, AT_DATE, '48 CFR 312.202(d)');
    expect(report.citation).toBe('312.202(d)');
    expect(report.status).toBe('changed');
  });
});

describe('a part whose name and part disagree', () => {
  it('reports the disagreement with a paragraph designator too', () => {
    // The designator is part of the text, so the part it carries is read
    // the same way: `DFARS Part 15(a)` names part 15, and DFARS covers
    // parts 200-299.
    expect(agencyProblem('DFARS Part 15(a)')).toBe(agencyProblem('DFARS Part 15'));
    expect(agencyProblem('DFARS Part 15(a)')).toContain('the prefix and the part disagree');
  });
});
