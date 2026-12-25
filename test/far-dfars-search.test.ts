import { afterAll, describe, expect, it } from 'vitest';
import { agencyProblem, normalizeTitledCitation } from '../src/core/citations.js';
import type { EcfrApi } from '../src/core/ecfr.js';
import { historicalSection } from '../src/core/historical.js';
import { redlineSection } from '../src/core/redline.js';
import { CFRService } from '../src/core/service.js';
import { runHistoricalCommand } from '../src/commands/historical.js';
import { runRedlineCommand } from '../src/commands/redline.js';
import { createTestLogger, makeSection, openTempStore } from './helpers.js';

const title48 = (citation: string, part: string, chapter = 'I') =>
  makeSection({
    title: 48,
    chapter,
    part,
    subpart: null,
    citation,
    path: `/title:48/chapter:${chapter}/part:${part}`,
  });

const temp = openTempStore({
  sections: [
    // The order the CFR prints them, which a sort by citation text would break.
    title48('15.000', '15'),
    title48('15.2', '15'),
    title48('15.10', '15'),
    title48('52.204-21', '52'),
    makeSection({ title: 14, citation: '91.113', part: '91', heading: 'Part 91 right-of-way.' }),
    title48('252.204-7012', '252', 'II'),
    title48('552.212-4', '552', 'V'),
    makeSection({ title: 38, citation: '15.2', part: '15' }),
  ],
});
const service = new CFRService(temp.store, 7);
afterAll(() => temp.cleanup());

const citations = (input: Parameters<CFRService['search']>[0]): string[] =>
  service.search(input).hits.map((hit) => `${hit.title}:${hit.citation}`);

describe('searching for a clause by the name contractors write', () => {
  it.each([
    ['FAR 52.204-21', '52.204-21'],
    ['far clause 52.204-21(b)(1)', '52.204-21'],
    ['FAR 52.204-21(aa)', '52.204-21'],
    ['DFARS 252.204-7012 (MAY 2024)', '252.204-7012'],
  ])('puts the provision %s names first', (query, citation) => {
    const result = service.search({ query });
    expect(result.hits[0]).toMatchObject({ title: 48, citation, direct: true });
    expect(result.unmatchedTerms).not.toContain('far');
    expect(result.unmatchedTerms).not.toContain('dfars');
  });

  it('says when the search scope leaves Title 48 out', () => {
    const result = service.search({ query: 'FAR 52.204-21', title: 38 });
    expect(result.hits.some((hit) => hit.direct)).toBe(false);
    expect(result.notice).toContain('names Title 48');
  });
});

describe('searching for a whole part', () => {
  it('lists that part of Title 48 in document order', () => {
    const result = service.search({ query: 'FAR Part 15' });
    expect(result.hits.map((hit) => hit.citation)).toEqual(['15.000', '15.2', '15.10']);
    expect(result.hits.every((hit) => hit.title === 48 && hit.score === 0)).toBe(true);
    expect(result.total).toBe(3);
    expect(result.unmatchedTerms).toEqual([]);
    expect(citations({ query: 'dfars  part 0252.' })).toEqual(['48:252.204-7012']);
  });

  it('pages through the part, keeping the total', () => {
    const page = service.search({ query: 'FAR Part 15', perPage: 2, page: 2 });
    expect(page.hits.map((hit) => hit.citation)).toEqual(['15.10']);
    expect(page.total).toBe(3);
  });

  it('lets a filter the caller set win', () => {
    expect(citations({ query: 'FAR Part 15', part: '15', kind: 'section' })).toHaveLength(3);
    expect(citations({ query: 'FAR Part 15', kind: 'appendix' })).toEqual([]);
    expect(service.search({ query: 'FAR Part 15', chapter: 'II' }).notice).toContain('to list');
    expect(citations({ query: 'FAR Part 15', part: '52' })).not.toContain('48:15.2');
    const elsewhere = service.search({ query: 'FAR Part 15', title: 38 });
    expect(elsewhere.notice).toContain('names Title 48');
    expect(elsewhere.notice).not.toContain('to list');
    expect(elsewhere.hits.every((hit) => hit.title === 38)).toBe(true);
  });

  it('searches as before for a part Title 48 does not have, and says so', () => {
    const result = service.search({ query: 'FAR Part 91' });
    expect(result.hits[0]).toMatchObject({ title: 14, citation: '91.113' });
    expect(result.notice).toContain('Title 48 part 91 has nothing to list');
  });

  it('says when the index does not hold Title 48', () => {
    const narrow = openTempStore();
    try {
      const result = new CFRService(narrow.store, 7).search({ query: 'FAR Part 15' });
      expect(result.notice).toContain('CFR Title 48 is not in this index');
    } finally {
      narrow.cleanup();
    }
  });

  it('tells a section read to search instead', () => {
    expect(() => service.getSection('FAR Part 15')).toThrow(/whole part.*search for it/);
  });
});

describe('a name that cannot be followed', () => {
  const cases: [string, string][] = [
    ['FAR 252.204-7012', 'FAR covers Title 48 parts 1-99, but 252.204-7012 is part 252'],
    ['FAR 252.204-7012.', 'the prefix and the part disagree'],
    ['FAR Part 215', 'FAR covers Title 48 parts 1-99, but the citation names part 215'],
    ['DFARS Part 15', 'DFARS covers Title 48 parts 200-299'],
    ['GSAR 552.212-4', 'use the Title 48 number instead: 48 CFR 552.212-4'],
    ['vaar clause § 852.219-73 (JAN 2023)', 'VAAR is not a name this tool reads'],
    ['HHSAR Part 352', 'instead: Title 48 part 352'],
  ];

  it.each(cases)('explains %s in a search and refuses it in a read', (input, reason) => {
    expect(service.search({ query: input }).notice).toContain(reason);
    expect(() => service.getSection(input)).toThrow(reason);
    expect(service.search({ query: input }).hits.some((hit) => hit.direct)).toBe(false);
  });

  it.each([
    ...['FAR 52.204-21', 'FAR Part 15', 'far away', 'far 150 ft. visibility', 'far 100.5 miles'],
    // A number that is not the supplement's own is another title's, or prose.
    ...['agar 184.1115', 'car 571.208', 'car part 121', 'tar 100.5', 'GSAR 252.204-7012', '4.130'],
    ...['dear 950.00 dollars owed', 'car part 1310000', 'GSAR Part 552.212-4'],
  ])('has nothing to say about %s', (input) => {
    expect(agencyProblem(input)).toBeUndefined();
  });
});

describe('dated reads', () => {
  const logger = createTestLogger();
  const ecfr = {
    getFullTitleXml: () => Promise.reject(new Error('no document may be fetched')),
  } as unknown as EcfrApi;

  it('takes the title from the name', () => {
    expect(normalizeTitledCitation('DFARS clause 252.204-7012')).toEqual({
      kind: 'section',
      citation: '252.204-7012',
      title: 48,
    });
    expect(service.singleIndexedTitle(undefined, 'FAR 52.204-21')).toBe(48);
  });

  it('gives the reason before anything is fetched', async () => {
    const wrong = 'FAR 252.204-7012';
    const reason = /prefix and the part disagree/;
    const [from, to] = ['2024-03-10', '2025-03-10'];
    for (const read of [
      () => historicalSection({ ecfr, logger }, from, wrong, 48),
      () => redlineSection({ ecfr, logger }, from, to, wrong, 48),
      () => runHistoricalCommand(logger, from, wrong),
      () => runRedlineCommand(logger, from, to, wrong),
    ]) {
      await expect(read()).rejects.toThrow(reason);
    }
    expect(() => service.singleIndexedTitle(undefined, wrong)).toThrow(reason);
  });
});
