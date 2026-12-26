import { afterAll, describe, expect, it } from 'vitest';
import type { EcfrApi } from '../src/core/ecfr.js';
import { historicalSection } from '../src/core/historical.js';
import { redlineSection } from '../src/core/redline.js';
import { CFRService } from '../src/core/service.js';
import { createTestLogger, makeSection, openTempStore } from './helpers.js';

/**
 * The small points PR #459 and PR #463 left open, each with the test that
 * fails without its fix.
 */

const AT_DATE = '2026-12-22';
const FROM_DATE = '2026-01-01';
const TO_DATE = '2026-06-01';

/** A Title 48 section whose text says "far", so a keyword search finds it. */
const farTalker = makeSection({
  title: 48,
  chapter: 'I',
  part: '52',
  citation: '52.101',
  heading: 'A clause about far places.',
});

/** One dated Title 48 document that holds the two-hyphen DFARS section. */
const TITLE_48_XML = `<ECFR><DIV1 N="48" TYPE="TITLE"><HEAD>Title 48</HEAD>
<DIV3 N="II" TYPE="CHAPTER"><HEAD>Chapter II</HEAD>
<DIV5 N="215" TYPE="PART"><HEAD>Part 215</HEAD>
<DIV8 N="215.404-71-1" TYPE="SECTION"><HEAD>&#xA7; 215.404-71-1 Basic safeguarding.</HEAD><P>Text as it stood then.</P></DIV8>
</DIV5></DIV3></DIV1></ECFR>`;

const ecfr = {
  getFullTitleXml: async () => TITLE_48_XML,
} as unknown as EcfrApi;

describe('a clause the local index does not hold', () => {
  it('says the clause was not found instead of answering with keyword noise', () => {
    const partial = openTempStore({ sections: [farTalker] });
    try {
      const result = new CFRService(partial.store, 7).search({ query: 'FAR 52.204-21' });
      // The keyword results are there — they are what the query found.
      expect(result.hits.length).toBeGreaterThan(0);
      expect(result.hits.every((hit) => hit.direct)).toBe(false);
      // And the answer says the clause itself was not found.
      expect(result.notice).toContain('does not hold 52.204-21');
      expect(result.notice).toContain('no exact clause was found');
      // The query is UNANSWERED, so every surface that reads the grounding
      // split says so too.
      expect(result.unmatchedTerms).toContain('52.204-21');
    } finally {
      partial.cleanup();
    }
  });

  it('says nothing of the sort when the index holds the clause', () => {
    const holding = openTempStore({
      sections: [farTalker, makeSection({ title: 48, part: '52', citation: '52.204-21' })],
    });
    try {
      const result = new CFRService(holding.store, 7).search({ query: 'FAR 52.204-21' });
      expect(result.hits[0]).toMatchObject({ title: 48, citation: '52.204-21', direct: true });
      expect(result.notice ?? '').not.toContain('no exact clause was found');
      expect(result.unmatchedTerms).not.toContain('52.204-21');
    } finally {
      holding.cleanup();
    }
  });
});

describe('a section number with two hyphens', () => {
  it.each(['DFARS 215.404-71-1', '48 CFR 215.404-71-1'])('reads %s at a date', async (input) => {
    const section = await historicalSection({ ecfr, logger: createTestLogger() }, AT_DATE, input);
    expect(section.citation).toBe('215.404-71-1');
    expect(section.title).toBe(48);
  });

  it.each(['DFARS 215.404-71-1', '48 CFR 215.404-71-1'])('redlines %s', async (input) => {
    const redline = await redlineSection(
      { ecfr, logger: createTestLogger() },
      FROM_DATE,
      TO_DATE,
      input,
    );
    expect(redline.citation).toBe('215.404-71-1');
  });
});

describe('a paragraph designator of more than one letter', () => {
  const temp = openTempStore({ sections: [farTalker] });
  const service = new CFRService(temp.store, 7);
  afterAll(() => temp.cleanup());

  it.each([
    ['FAR 252.204-7012(aa)', 'FAR covers Title 48 parts 1-99, but 252.204-7012 is part 252'],
    ['GSAR 552.212-4(aa)', 'GSAR is not a name this tool reads'],
  ])('explains %s like the one-letter form', (input, reason) => {
    expect(service.search({ query: input }).notice).toContain(reason);
  });

  it.each([
    ['FAR 252.204-7012(a)', 'FAR covers Title 48 parts 1-99, but 252.204-7012 is part 252'],
    ['GSAR 552.212-4(a)', 'GSAR is not a name this tool reads'],
  ])('still explains %s', (input, reason) => {
    expect(service.search({ query: input }).notice).toContain(reason);
  });
});
