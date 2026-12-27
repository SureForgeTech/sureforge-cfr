import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { runHistoricalCommand } from '../src/commands/historical.js';
import { runRedlineCommand } from '../src/commands/redline.js';
import { EcfrApi } from '../src/core/ecfr.js';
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

/** The notice the search gives when the index holds no such clause. */
const MISSING = (number: string) =>
  `This index does not hold ${number}, so no exact clause was found`;

describe('a FAR or DFARS clause the index does not hold', () => {
  const missing = openTempStore({ sections: [farTalker] });
  const missingService = new CFRService(missing.store, 7);
  afterAll(() => missing.cleanup());

  it.each([
    ['FAR 52.204-21', '52.204-21'],
    ['DFARS 252.204-7012', '252.204-7012'],
    ['FAR clause 52.204-21', '52.204-21'],
    ['far 52.204-21', '52.204-21'],
    ['FAR 52.204-21(a)', '52.204-21'],
    ['FAR 52.204-21(aa)', '52.204-21'],
    ['FAR 52.204-21(1)', '52.204-21'],
    ['FAR 52.204-21(b)(1)', '52.204-21'],
    ['DFARS 252.204-7012(b)(2)(ii)', '252.204-7012'],
    ['FAR 52.204-21,', '52.204-21'],
    ['FAR 52.204-21.', '52.204-21'],
  ])('says the clause %s names was not found', (query, cited) => {
    const result = missingService.search({ query });
    expect(result.notice).toContain(MISSING(cited));
    // The notice says it: the citation is NOT named as a term no hit
    // answered, because a result may well quote the clause.
    expect(result.unmatchedTerms).not.toContain(cited);
  });

  it('answers with the keyword results it found', () => {
    // The keyword results are there — they are what the query found.
    const result = missingService.search({ query: 'FAR 52.204-21' });
    expect(result.hits.length).toBeGreaterThan(0);
    expect(result.hits.every((hit) => hit.direct)).toBe(false);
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

  it('says nothing of the sort when another title holds the clause', () => {
    // The hold check is about the INDEX, not about the scope a search ran
    // in: a clause another title holds is held.
    const elsewhere = openTempStore({
      sections: [farTalker, makeSection({ title: 32, part: '170', citation: '52.204-21' })],
    });
    try {
      const result = new CFRService(elsewhere.store, 7).search({ query: 'FAR 52.204-21' });
      expect(result.notice ?? '').not.toContain('no exact clause was found');
    } finally {
      elsewhere.cleanup();
    }
  });

  it('says nothing of the sort when the index holds the clause in another letter case', () => {
    const cased = openTempStore({
      sections: [farTalker, makeSection({ title: 48, part: '52', citation: '52.204-21A' })],
    });
    try {
      const result = new CFRService(cased.store, 7).search({ query: 'FAR 52.204-21a' });
      expect(result.notice ?? '').not.toContain('no exact clause was found');
    } finally {
      cased.cleanup();
    }
  });

  it('says nothing of the sort when the index holds the clause part-scoped', () => {
    const scoped = openTempStore({
      sections: [
        farTalker,
        makeSection({ title: 48, part: '52', citation: '52.204-21 (part 52)' }),
      ],
    });
    try {
      const result = new CFRService(scoped.store, 7).search({ query: 'FAR 52.204-21' });
      expect(result.notice ?? '').not.toContain('no exact clause was found');
    } finally {
      scoped.cleanup();
    }
  });

  it('says nothing of the sort when a filter drops the clause', () => {
    // A filter says why a clause is not here. The index holds it all the
    // same, so the index does not lack it.
    const holding = openTempStore({
      sections: [farTalker, makeSection({ title: 48, part: '52', citation: '52.204-21' })],
    });
    try {
      const result = new CFRService(holding.store, 7).search({ query: 'FAR 52.204-21', part: '9' });
      expect(result.notice ?? '').not.toContain('no exact clause was found');
    } finally {
      holding.cleanup();
    }
  });
});

describe('a query that names no FAR or DFARS clause', () => {
  const missing = openTempStore({ sections: [farTalker] });
  const missingService = new CFRService(missing.store, 7);
  afterAll(() => missing.cleanup());

  it.each([
    // A bare number names no clause.
    '52.204-21',
    '252.204-7012',
    // A `48 CFR …` form names no clause.
    '48 CFR 52.204-21',
    '38 CFR 4.130',
    // An appendix name names no clause.
    'Appendix A to Part 4',
    'see Appendix A to Part 4 now',
    // Another agency's name names no clause.
    'GSAR 552.212-4',
    'NFS 1234.567',
    // Words around a name name no clause.
    'FAR 52.204-21 safeguarding',
    'see FAR 52.204-21 in the contract',
    // A word in parentheses is prose, not a paragraph.
    'FAR 52.204-21 (note)',
    'FAR 52.204-21 (is)',
    // An ordinary query with a number in it names no clause.
    'volume 4.5',
    'interest rate 3.14 percent',
    'cost 4.50 dollars per page',
    'item 12.34 in the list',
    'download 3.2 MB file',
    'section 1.1 of volume 3',
    '2026-12-22',
    '$1,000 per contract',
    'Form 252',
    'Part 52',
    '10 days',
    '12 months',
  ])('answers %s as it always has, with no clause notice', (query) => {
    const result = missingService.search({ query });
    expect(result.notice ?? '').not.toContain('no exact clause was found');
    expect(result.notice ?? '').not.toContain('does not hold');
    expect(result.unmatchedTerms.join(' ')).not.toMatch(/\d+\.\d+/);
  });

  it('never names a clause as a term no hit answered', () => {
    // The notice is the whole answer. The grounding split describes the
    // RESULTS, and a result may well quote the clause.
    const quoting = openTempStore({
      sections: [
        makeSection({
          title: 48,
          part: '52',
          citation: '52.101',
          text: 'A clause about far places that quotes FAR 52.204-21 verbatim.',
        }),
      ],
    });
    try {
      const result = new CFRService(quoting.store, 7).search({ query: 'FAR 52.204-21' });
      expect(result.notice).toContain(MISSING('52.204-21'));
      expect(result.unmatchedTerms).not.toContain('52.204-21');
    } finally {
      quoting.cleanup();
    }
  });
});

describe('an appendix name the index holds', () => {
  // The appendix names are the index's own, and the search pins them as
  // exact rows, the way it did on main: the notice is about a FAR or
  // DFARS clause, and an appendix is not one.
  it.each([
    ['Appendix A to Part 4', '4'],
    ['Appendix A to Subpart A of Part 18', '18'],
    ['Appendix A to Part 105-64', '105-64'],
    ['Appendix 1 to Subpart A of Part 435', '435'],
    ['Appendix A to 29 CFR Part 10', '10'],
    ['Appendix A 1 to Part 281', '281'],
  ])('pins %s', (citation, part) => {
    const temp = openTempStore({
      sections: [farTalker, makeSection({ title: 38, part, citation, kind: 'appendix' })],
    });
    try {
      const result = new CFRService(temp.store, 7).search({ query: citation });
      expect(result.hits[0]).toMatchObject({ title: 38, citation, direct: true });
      expect(result.notice ?? '').not.toContain('no exact clause was found');
      expect(result.unmatchedTerms).not.toContain(citation);
    } finally {
      temp.cleanup();
    }
  });

  it('pins an appendix name written in another case', () => {
    const temp = openTempStore({
      sections: [
        farTalker,
        makeSection({
          title: 38,
          part: '4',
          citation: 'Appendix A to Part 4',
          kind: 'appendix',
        }),
      ],
    });
    try {
      const result = new CFRService(temp.store, 7).search({ query: 'appendix a to part 4' });
      expect(result.hits[0]).toMatchObject({ citation: 'Appendix A to Part 4', direct: true });
      expect(result.notice ?? '').not.toContain('no exact clause was found');
    } finally {
      temp.cleanup();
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

  // The title is settled by the service, before the core reads anything: from the
  // citation, whatever the index holds.
  describe.each([
    ['several titles', [38, 48]],
    ['one other title', [38]],
    ['Title 48 alone', [48]],
  ])('through the service, with %s in the index', (_name, titles) => {
    const held = openTempStore({
      sections: titles.map((title) => makeSection({ title, citation: '4.125' })),
    });
    const service = new CFRService(held.store, 7, ecfr, createTestLogger());
    afterAll(() => held.cleanup());

    it.each(['DFARS 215.404-71-1', '48 CFR 215.404-71-1', 'DFARS 215.404-71-1(aa)'])(
      'reads and redlines %s without a title',
      async (input) => {
        const section = await service.getSectionAt(AT_DATE, input);
        expect(section).toMatchObject({ title: 48, citation: '215.404-71-1' });
        const redline = await service.redlineBetween(FROM_DATE, TO_DATE, input);
        expect(redline).toMatchObject({ title: 48, citation: '215.404-71-1' });
        expect(redline.notice).not.toContain('names no title');
      },
    );
  });

  describe('through the commands', () => {
    afterEach(() => vi.restoreAllMocks());

    it.each(['DFARS 215.404-71-1', '48 CFR 215.404-71-1', 'DFARS 215.404-71-1(aa)'])(
      'reads and redlines %s without --title',
      async (input) => {
        const fetched = vi
          .spyOn(EcfrApi.prototype, 'getFullTitleXml')
          .mockResolvedValue(TITLE_48_XML);
        const logger = createTestLogger();
        const section = await runHistoricalCommand(logger, AT_DATE, input);
        expect(section).toMatchObject({ title: 48, citation: '215.404-71-1' });
        const redline = await runRedlineCommand(logger, FROM_DATE, TO_DATE, input);
        expect(redline).toMatchObject({ title: 48, citation: '215.404-71-1' });
        expect(fetched).toHaveBeenCalled();
      },
    );
  });

  it('is not a citation a search reads', () => {
    // The search keeps the strict grammar: a citation it reads is a
    // citation it pins, and a wider grammar there changes what a search
    // returns. The dated reads are the ones that need eCFR's own Title 48
    // numbering.
    const store = openTempStore({
      sections: [makeSection({ title: 48, part: '215', citation: '215.404-71-1' })],
    });
    try {
      const result = new CFRService(store.store, 7).search({ query: '215.404-71-1' });
      expect(result.hits.every((hit) => hit.direct)).toBe(false);
      expect(result.notice ?? '').not.toContain('no exact clause was found');
    } finally {
      store.cleanup();
    }
  });
});
