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

describe('a clause the index holds part-scoped', () => {
  const scoped = openTempStore({
    sections: [
      farTalker,
      makeSection({ title: 38, part: '4', citation: '4.125 (part 4)' }),
      makeSection({ title: 38, part: '5', citation: '4.125 (part 5)' }),
    ],
  });
  const scopedService = new CFRService(scoped.store, 7);
  afterAll(() => scoped.cleanup());

  it('does not say the index does not hold it', () => {
    const result = scopedService.search({ query: '4.125' });
    // The results ARE the clause: the scope is what tells the two apart.
    expect(result.hits.map((hit) => hit.citation)).toContain('4.125 (part 4)');
    expect(result.notice ?? '').not.toContain('does not hold 4.125');
    expect(result.unmatchedTerms).not.toContain('4.125');
  });

  it('does not say the index does not hold it when a filter drops it', () => {
    // A held clause a filter excludes is not a miss — the filter says why
    // it is not here — and the part-scoped rows are held all the same.
    const result = scopedService.search({ query: '4.125', part: '9' });
    expect(result.hits).toHaveLength(0);
    expect(result.notice ?? '').not.toContain('does not hold 4.125');
  });
});

describe('the notice about a clause the index does not hold', () => {
  it.each([
    ['4.125', '4.125', ['4.125 (part 4)', '4.125 (part 5)']],
    ['52.204-25', '52.204-25', ['52.204-25']],
  ])('never stands above a result that IS %s', (query, cited, rows) => {
    const sections = rows.map((citation, index) =>
      makeSection({
        title: cited.startsWith('52.') ? 48 : 38,
        part: cited.startsWith('52.') ? '52' : String(index + 4),
        citation,
      }),
    );
    const temp = openTempStore({ sections: [...sections, farTalker] });
    try {
      const result = new CFRService(temp.store, 7).search({ query });
      // A result that IS the clause answers the query.
      expect(result.hits.map((hit) => hit.citation)).toEqual(expect.arrayContaining(rows));
      // So the notice must not deny that the index holds it.
      expect(result.notice ?? '').not.toContain(`does not hold ${cited}`);
      expect(result.unmatchedTerms).not.toContain(cited);
    } finally {
      temp.cleanup();
    }
  });
});

/**
 * The ordinary queries the independent review of 39b0675 named, and the
 * ones around them: a number in a query is NOT a clause, and a word that
 * trails an appendix name is not part of one.
 */
const ORDINARY_QUERIES = [
  'volume 4.5',
  'interest rate 3.14 percent',
  'cost 4.50 dollars per page',
  'rate of 2.5 percent',
  'item 12.34 in the list',
  'download 3.2 MB file',
  'section 1.1 of volume 3',
  'see Appendix A to Part 4 now',
  'notes in appendix B of the manual',
  'see the appendix to the contract',
  '$1,000 per contract',
  'Form 252',
  'Part 52',
  '10 days',
  '12 months',
  '2026-12-22',
  'the 2026 budget of 3.2 billion',
  'FAR 52.204-25 safeguarding',
  'FAR 52.204-25 safety clause',
  'clause 52.204-25 of the contract',
  'volume 4.5 and interest rate 3.14',
  'rate 2.5 percent of the 4.50 dollars',
  'page 3 of volume 12',
  'part 52 of the FAR',
  'see 52.204-25 in the contract',
  'Appendix B of the manual',
  'the appendix to part 4',
  'effective date 2026-12-22 for section 4.130',
  'a 3.2 MB download of the 10 day form',
  '38 CFR 4.125 and 4.130',
  'cost per page 4.50',
  'amendment 1.5 of the schedule',
  'budget of $1,000,000',
  'the 12 month period and 3.14 percent',
  'item 12.34 and 4.5',
  'section 1.1',
];

describe('a query that is a citation', () => {
  const missing = openTempStore({ sections: [farTalker] });
  const missingService = new CFRService(missing.store, 7);
  afterAll(() => missing.cleanup());

  it.each([
    ['FAR 52.204-25', '52.204-25'],
    ['FAR 52.204-25,', '52.204-25'],
    ['"52.204-25"', '52.204-25'],
    ["'52.204-25'", '52.204-25'],
    ['52.204-25.', '52.204-25'],
    ['52.204-25;', '52.204-25'],
    ['  52.204-25  ', '52.204-25'],
  ])('says the clause %s names was not found', (query, cited) => {
    // The wrapping around a citation says nothing about the provision, so
    // a comma, a full stop, a semicolon or a pair of quotes around the
    // whole query still names the same clause.
    const result = missingService.search({ query });
    expect(result.notice).toContain(`does not hold ${cited}`);
    expect(result.unmatchedTerms).toContain(cited);
  });

  it('says nothing of the sort when the query carries a citation among other words', () => {
    // The words around a clause do not decide what the query is about, so
    // the search answers with its words, as it always has.
    const result = missingService.search({ query: 'FAR 52.204-25 safeguarding' });
    expect(result.notice ?? '').not.toContain('no exact clause was found');
    expect(result.unmatchedTerms).not.toContain('52.204-25');
  });

  it('says nothing of the sort when the index holds the clause the query names', () => {
    const holding = openTempStore({
      sections: [farTalker, makeSection({ title: 48, part: '52', citation: '52.204-25' })],
    });
    try {
      const result = new CFRService(holding.store, 7).search({ query: 'FAR 52.204-25' });
      expect(result.hits.map((hit) => hit.citation)).toContain('52.204-25');
      expect(result.notice ?? '').not.toContain('does not hold 52.204-25');
      expect(result.unmatchedTerms).not.toContain('52.204-25');
    } finally {
      holding.cleanup();
    }
  });
});

describe('an ordinary query with a number in it', () => {
  const ordinary = openTempStore({ sections: [farTalker] });
  const ordinaryService = new CFRService(ordinary.store, 7);
  afterAll(() => ordinary.cleanup());

  it.each(ORDINARY_QUERIES)('answers %s with keyword results and no clause notice', (query) => {
    const result = ordinaryService.search({ query });
    // No clause notice, and no clause named as a term no hit answered.
    expect(result.notice ?? '').not.toContain('no exact clause was found');
    expect(result.notice ?? '').not.toContain('does not hold');
    expect(result.unmatchedTerms.join(' ')).not.toMatch(/\d+\.\d+/);
  });
});

describe('a search limited to a title or a part', () => {
  const scoped = openTempStore({
    sections: [farTalker, makeSection({ title: 38, part: '4', citation: '4.130' })],
  });
  const scopedService = new CFRService(scoped.store, 7);
  afterAll(() => scoped.cleanup());

  it('names the title it searched, never the whole index', () => {
    const result = scopedService.search({ query: '4.130', title: 48 });
    expect(result.notice).toContain('Title 48 in this index does not hold 4.130');
    expect(result.notice).not.toContain('This index does not hold');
    // And the title that DOES hold it is named.
    expect(result.notice).toContain('Title 38 in this index holds 4.130');
  });

  it('names the part it searched', () => {
    const result = scopedService.search({ query: '4.130', title: 48, part: '4' });
    expect(result.notice).toContain('Part 4 of Title 48 in this index does not hold 4.130');
    expect(result.notice).not.toContain('This index does not hold');
  });

  it('says nothing of the sort when the title it searched holds the clause', () => {
    const result = scopedService.search({ query: '4.130', title: 38 });
    expect(result.notice ?? '').not.toContain('does not hold 4.130');
    expect(result.unmatchedTerms).not.toContain('4.130');
  });

  it('never stands above a result that IS the clause', () => {
    const result = scopedService.search({ query: '4.130', title: 38 });
    expect(result.hits.map((hit) => hit.citation)).toContain('4.130');
  });
});

describe('an appendix the query names in full', () => {
  it('says the clause was not found when the index does not hold it', () => {
    const missing = openTempStore({ sections: [farTalker] });
    try {
      const result = new CFRService(missing.store, 7).search({ query: 'Appendix A to Part 4' });
      expect(result.notice).toContain('does not hold Appendix A to Part 4');
    } finally {
      missing.cleanup();
    }
  });

  it('says nothing of the sort when the index holds it', () => {
    const holding = openTempStore({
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
      const result = new CFRService(holding.store, 7).search({ query: 'Appendix A to Part 4' });
      expect(result.hits.map((hit) => hit.citation)).toContain('Appendix A to Part 4');
      expect(result.notice ?? '').not.toContain('does not hold');
    } finally {
      holding.cleanup();
    }
  });
});
