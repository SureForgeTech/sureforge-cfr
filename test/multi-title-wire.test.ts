import type { AddressInfo } from 'node:net';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { describe, expect, it, vi } from 'vitest';
import { main } from '../src/cli.js';
import { normalizeCitation, normalizeTitledCitation } from '../src/core/citations.js';
import { CFRService } from '../src/core/service.js';
import { Store } from '../src/core/store.js';
import type { RawSection } from '../src/core/xml.js';
import { buildMcpServer } from '../src/mcp/server.js';
import { createHttpServer } from '../src/titan/http-server.js';
import {
  createTestLogger,
  FIXTURE_SECTIONS,
  makeSection,
  openTempStore,
  type TempStore,
} from './helpers.js';

/**
 * The title-scoped wire surfaces.
 *
 * A multi-title index holds every enabled title's rows, so every read has
 * to say WHICH authority it answers with: a search defaults to all stored
 * titles (each hit labeled), `title=32` runs in Title 32, and `title=all`
 * states the all-titles scope explicitly (the multi-title design,
 * 2026-11-13).
 *
 * The fixtures below are SYNTHETIC and local: a temp SQLite store, two
 * titles' rows, no network. Titles 32 and 38 both hold § 70.1, with
 * distinct text and inbound citation counts.
 */

const ISSUE_DATE = '2026-10-09';
const TITLE_32_ISSUE_DATE = '2026-10-08';

/** Title 38's rows: the shared fixture set plus a provision Title 32 also has. */
const TITLE_38_SECTIONS: RawSection[] = [
  ...FIXTURE_SECTIONS,
  makeSection({
    citation: '70.1',
    part: '70',
    subpart: null,
    heading: 'Veteran discharge procedures.',
    path: '/title:38/chapter:I/part:70',
    text: 'Procedures for reviewing the discharge of a veteran under this part.',
    markdown: '## Veteran discharge procedures.',
  }),
];

/** Title 32's rows include a shared citation and provisions unique to Title 32. */
const TITLE_32_SECTIONS: RawSection[] = [
  makeSection({
    citation: '70.1',
    part: '70',
    subpart: null,
    subjectGroup: 'review',
    heading: 'Discharge review board procedures.',
    path: '/title:32/chapter:I/part:70',
    text: 'Procedures for reviewing the discharge of a member under the uniform code.',
    markdown: '## Discharge review board procedures.',
  }),
  makeSection({
    citation: '70.2',
    part: '70',
    subpart: null,
    subjectGroup: 'review',
    path: '/title:32/chapter:I/part:70',
    text: 'See § 70.1 for the discharge review procedures.',
  }),
  makeSection({
    citation: '3.12',
    part: '3',
    subpart: null,
    heading: 'Character of discharge.',
    path: '/title:32/chapter:I/part:3',
    text: 'The character of a member discharge depends on the conduct of the member.',
    markdown: '## Character of discharge.',
  }),
];

/** Title 32's own structure tree: its part 70 is not Title 38's part 70. */
const TITLE_32_STRUCTURE = {
  type: 'title',
  identifier: '32',
  label: 'Title 32—National Defense',
  children: [
    {
      type: 'chapter',
      identifier: 'I',
      label: 'Chapter I—Department of the Army',
      children: [
        {
          type: 'part',
          identifier: '70',
          label: 'Part 70—Discharge Review Board Procedures',
          children: [],
        },
      ],
    },
  ],
};

/** A store holding Title 38's rows and a Title 32 slice. */
function openMultiTitleStore(): TempStore {
  const temp = openTempStore({ sections: TITLE_38_SECTIONS });
  temp.store.replaceTitleWithBaseline(
    32,
    TITLE_32_SECTIONS,
    TITLE_32_ISSUE_DATE,
    {
      'title.32.structure_json': JSON.stringify(TITLE_32_STRUCTURE),
      'title.32.synced_at': new Date().toISOString(),
    },
    () => undefined,
  );
  return temp;
}

/** The service over a two-title store. */
function serviceOver(temp: TempStore): CFRService {
  return new CFRService(temp.store, 7);
}

describe('the title-scoped search', () => {
  it('searches both titles when no title is named', () => {
    const temp = openMultiTitleStore();
    try {
      const result = serviceOver(temp).search({ query: 'discharge procedures' });
      expect(result.hits.length).toBeGreaterThan(0);
      expect(new Set(result.hits.map((hit) => hit.title))).toEqual(new Set([32, 38]));
    } finally {
      temp.cleanup();
    }
  });

  it('answers in the named title', () => {
    const temp = openMultiTitleStore();
    try {
      const result = serviceOver(temp).search({ query: 'discharge procedures', title: 32 });
      expect(result.hits.length).toBeGreaterThan(0);
      expect(result.hits.every((hit) => hit.title === 32)).toBe(true);
    } finally {
      temp.cleanup();
    }
  });

  it.each([32, 38])(
    'reports freshness from each indexed title when Title %i is stale',
    (staleTitle) => {
      const temp = openMultiTitleStore();
      try {
        const service = serviceOver(temp);
        const title38Date = temp.store.getMeta('issue_date');
        expect(title38Date).not.toBe(TITLE_32_ISSUE_DATE);
        temp.store.setMeta(
          staleTitle === 32 ? 'title.32.synced_at' : 'synced_at',
          '2020-01-01T00:00:00Z',
        );
        const search = service.search({ query: '70.1', title: 32 });
        expect(search).toMatchObject({
          indexIssueDate: TITLE_32_ISSUE_DATE,
          indexStale: staleTitle === 32,
        });
        const section = service.getSection('32 CFR 70.1');
        expect(section.indexStale).toBe(staleTitle === 32);
        expect(section.notice === null).toBe(staleTitle !== 32);
        const mixed = service.search({ query: '70.1', title: 'all' });
        expect(mixed.indexIssueDate).toBeNull();
        expect(mixed.indexStale).toBe(true);
        expect(mixed.notice).toContain('CFR title(s): ' + staleTitle);
        expect(mixed.hits).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              title: 32,
              issueDate: TITLE_32_ISSUE_DATE,
              indexStale: staleTitle === 32,
            }),
            expect.objectContaining({
              title: 38,
              issueDate: title38Date,
              indexStale: staleTitle === 38,
            }),
          ]),
        );
      } finally {
        temp.cleanup();
      }
    },
  );

  it('reports a stale title as stale when the query matches nothing', () => {
    // The all-titles scope answers about the INDEX, so a stale title is
    // stale whether the query returned rows from it or not.
    const temp = openMultiTitleStore();
    try {
      temp.store.setMeta('title.32.synced_at', '2020-01-01T00:00:00Z');
      const search = serviceOver(temp).search({ query: 'zzqqxxunmatchableterm' });
      expect(search.hits).toHaveLength(0);
      expect(search.indexStale).toBe(true);
      expect(search.notice).toContain('CFR title(s): 32');
    } finally {
      temp.cleanup();
    }
  });

  it('evaluates a search at one instant across the freshness cutoff', () => {
    const temp = openMultiTitleStore();
    const syncedAt = '2026-10-08T00:00:00Z';
    const cutoff = Date.parse('2026-10-15T00:00:00Z');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(cutoff);
    const readMeta = temp.store.getMeta.bind(temp.store);
    const meta = vi.spyOn(temp.store, 'getMeta').mockImplementation((key) => {
      const value = readMeta(key);
      if (key === 'title.32.synced_at') clock.mockReturnValue(cutoff + 1);
      return value;
    });
    try {
      temp.store.setMeta('title.32.synced_at', syncedAt);
      const result = serviceOver(temp).search({ query: '32 CFR 70.1', title: 32 });
      expect(result.indexStale).toBe(false);
      expect(result.hits[0]?.indexStale).toBe(false);
      expect(serviceOver(temp).search({ query: '32 CFR 70.1', title: 32 }).indexStale).toBe(true);
    } finally {
      meta.mockRestore();
      clock.mockRestore();
      temp.cleanup();
    }
  });

  it.each(['search', 'section'] as const)(
    'pairs %s text with the same sync revision',
    (operation) => {
      const temp = openMultiTitleStore();
      const writer = Store.open(temp.indexPath);
      const freshDate = '2026-10-10';
      const readMeta = temp.store.getMeta.bind(temp.store);
      const meta = vi.spyOn(temp.store, 'getMeta');
      try {
        temp.store.setMeta('title.32.synced_at', '2020-01-01T00:00:00Z');
        meta.mockImplementation((key) => {
          if (key === 'title.32.issue_date') {
            meta.mockRestore();
            writer.replaceTitleWithBaseline(
              32,
              [makeSection({ citation: '70.1', part: '70', heading: 'Updated heading.' })],
              freshDate,
              { 'title.32.synced_at': new Date().toISOString() },
              () => undefined,
            );
          }
          return readMeta(key);
        });

        const service = serviceOver(temp);
        if (operation === 'search') {
          const result = service.search({ query: '32 CFR 70.1', title: 32 });
          expect(result).toMatchObject({ indexIssueDate: TITLE_32_ISSUE_DATE, indexStale: true });
          expect(result.hits[0]).toMatchObject({
            issueDate: TITLE_32_ISSUE_DATE,
            indexStale: true,
          });
        } else {
          expect(service.getSection('32 CFR 70.1')).toMatchObject({
            issueDate: TITLE_32_ISSUE_DATE,
            heading: 'Discharge review board procedures.',
            indexStale: true,
          });
        }
        expect(service.getSection('32 CFR 70.1')).toMatchObject({
          issueDate: freshDate,
          heading: 'Updated heading.',
          indexStale: false,
        });
      } finally {
        meta.mockRestore();
        writer.close();
        temp.cleanup();
      }
    },
  );

  it('labels every hit of an all-titles search', () => {
    const temp = openMultiTitleStore();
    try {
      const result = serviceOver(temp).search({ query: 'discharge procedures', title: 'all' });
      // The same citation exists in both titles: each copy is its own hit,
      // labeled with the authority it belongs to.
      const shared = result.hits.filter((hit) => hit.citation === '70.1');
      expect(shared.map((hit) => hit.title).sort()).toEqual([32, 38]);
      expect(result.hits.every((hit) => hit.title === 32 || hit.title === 38)).toBe(true);
    } finally {
      temp.cleanup();
    }
  });

  it('pins every title’s copy of an untitled citation under `all`', () => {
    const temp = openMultiTitleStore();
    try {
      const { hits } = serviceOver(temp).search({ query: '70.1', title: 'all' });
      // The citation names no title, so EVERY title that holds it is pinned,
      // each labeled with its own authority. The ambiguity rule belongs to
      // the READ (which answers with one provision), not to a cross-title
      // search (which answers with a list).
      const pinned = hits.filter((hit) => hit.direct);
      expect(pinned.map((hit) => `${hit.title}:${hit.citation}`).sort()).toEqual([
        '32:70.1',
        '38:70.1',
      ]);
    } finally {
      temp.cleanup();
    }
  });

  it.each([
    { query: '32 CFR 70.1', title: 38, citedTitle: 32 },
    { query: '38 CFR 70.1', title: 32, citedTitle: 38 },
  ])(
    'suggests the cited title without pinning $query in scope $title',
    ({ citedTitle, ...input }) => {
      const temp = openMultiTitleStore();
      try {
        const { hits, notice } = serviceOver(temp).search(input);
        expect(hits.filter((hit) => hit.direct)).toEqual([]);
        expect(notice).toContain(`Pass title=${citedTitle}`);
      } finally {
        temp.cleanup();
      }
    },
  );

  it('preserves the stale-index warning alongside the title guidance', () => {
    const temp = openMultiTitleStore();
    try {
      temp.store.setMeta('synced_at', '2020-01-01T00:00:00.000Z');
      const { notice } = serviceOver(temp).search({ query: '32 CFR 70.1', title: 38 });
      expect(notice).toContain('local index is stale');
      expect(notice).toContain('Pass title=32');
    } finally {
      temp.cleanup();
    }
  });

  it.each([32, 'all', undefined] as const)('pins only the cited title in scope %s', (title) => {
    const temp = openMultiTitleStore();
    try {
      const { hits, notice } = serviceOver(temp).search({ query: '32 CFR 70.1', title });
      expect(hits[0]).toMatchObject({ title: 32, citation: '70.1', direct: true });
      expect(hits.filter((hit) => hit.direct)).toHaveLength(1);
      expect(notice).toBeNull();
    } finally {
      temp.cleanup();
    }
  });

  it('keeps the per-title filters working inside the selected title', () => {
    const temp = openMultiTitleStore();
    try {
      const service = serviceOver(temp);
      const inTitle = service.search({ query: 'discharge procedures', title: 32, part: '70' });
      expect(inTitle.hits.length).toBeGreaterThan(0);
      expect(inTitle.hits.every((hit) => hit.part === '70')).toBe(true);
      // Part 4 belongs to Title 38: inside Title 32 it matches nothing.
      const otherPart = service.search({ query: 'discharge procedures', title: 32, part: '4' });
      expect(otherPart.hits).toEqual([]);
      expect(otherPart.total).toBe(0);
    } finally {
      temp.cleanup();
    }
  });

  it('refuses a title that is not a CFR title', () => {
    const temp = openMultiTitleStore();
    try {
      const service = serviceOver(temp);
      expect(() => service.search({ query: 'discharge procedures', title: 99 })).toThrow(
        /the title number may be at most 50/,
      );
      expect(() => service.search({ query: 'discharge procedures', title: 'title' })).toThrow(
        /the title must be a CFR title number/,
      );
    } finally {
      temp.cleanup();
    }
  });

  it('accepts only canonical title scopes in strings', () => {
    const temp = openMultiTitleStore();
    try {
      const service = serviceOver(temp);
      const query = 'discharge procedures';
      for (const title of ['1', '9', '10', '32', '49', '50', 'all']) {
        expect(() => service.search({ query, title })).not.toThrow();
      }
      for (const title of ['0', '01', '032', ' 32', '32 ', '32\n', '51', 'ALL']) {
        expect(() => service.search({ query, title })).toThrow(
          expect.objectContaining({ code: 'invalid_input' }),
        );
      }
    } finally {
      temp.cleanup();
    }
  });

  it('uses the search scope or provision title in stale notices', () => {
    const temp = openMultiTitleStore();
    try {
      temp.store.setMeta('title.32.synced_at', '2020-01-01T00:00:00Z');
      const service = serviceOver(temp);
      const query = 'discharge procedures';
      expect(service.search({ query, title: 32 }).notice).toContain(
        '/on/<YYYY-MM-DD>/title-32/section-<citation>',
      );
      expect(service.search({ query, title: 'all' }).notice).toContain(
        '/on/<YYYY-MM-DD>/title-<title>/section-<citation>',
      );
      expect(service.getSection('32 CFR 70.1').notice).toContain(
        '/on/<YYYY-MM-DD>/title-32/section-<citation>',
      );
    } finally {
      temp.cleanup();
    }
  });
});

describe('the title-scoped section read', () => {
  it('does not choose between titles for an ambiguous citation', () => {
    const temp = openMultiTitleStore();
    try {
      expect(() => serviceOver(temp).getSection('70.1')).toThrow(/ambiguous citation.*32.*38/);
    } finally {
      temp.cleanup();
    }
  });

  it('lists the choices when several non-38 titles hold an untitled citation', () => {
    const temp = openMultiTitleStore();
    try {
      temp.store.replaceTitleWithBaseline(
        33,
        [makeSection({ citation: '3.12', part: '3' })],
        ISSUE_DATE,
        {},
        () => undefined,
      );
      expect(() => serviceOver(temp).getSection('3.12')).toThrow(
        expect.objectContaining({
          code: 'invalid_input',
          message: expect.stringMatching(/32 CFR.*3\.12.*33 CFR.*3\.12/),
        }),
      );
    } finally {
      temp.cleanup();
    }
  });

  it("serves the named title's provision", () => {
    const temp = openMultiTitleStore();
    try {
      const section = serviceOver(temp).getSection('70.1', 32);
      expect(section.title).toBe(32);
      expect(section.heading).toBe('Discharge review board procedures.');
    } finally {
      temp.cleanup();
    }
  });

  it('reports citation support from the provision’s own title', () => {
    const temp = openMultiTitleStore();
    try {
      const service = serviceOver(temp);
      expect(service.getSection('70.1', 32).citationSupport).toEqual({
        subjectGroup: 1,
        part: 1,
        total: 1,
      });
      expect(service.getSection('70.1', 38).citationSupport).toEqual({
        subjectGroup: 0,
        part: 0,
        total: 0,
      });
    } finally {
      temp.cleanup();
    }
  });

  it('reads a unique bare citation held only in Title 32', () => {
    const temp = openMultiTitleStore();
    try {
      expect(serviceOver(temp).getSection('70.2')).toMatchObject({ title: 32, citation: '70.2' });
    } finally {
      temp.cleanup();
    }
  });

  it('refuses `all` on a read — it is a search-only scope', () => {
    const temp = openMultiTitleStore();
    try {
      expect(() => serviceOver(temp).getSection('70.1', 'all')).toThrow(/search-only scope/);
    } finally {
      temp.cleanup();
    }
  });

  it('resolves a citation that names its own title', () => {
    const temp = openMultiTitleStore();
    try {
      // The display form this product prints for another title must read
      // back to the provision it was copied from.
      const section = serviceOver(temp).getSection('32 CFR § 70.1');
      expect(section.title).toBe(32);
      expect(section.heading).toBe('Discharge review board procedures.');
    } finally {
      temp.cleanup();
    }
  });

  it('resolves a four-digit-part citation against its own title', () => {
    const temp = openTempStore({
      sections: [
        makeSection({ title: 12, citation: '1026.1', part: '1026', text: 'Title 12 body.' }),
      ],
    });
    try {
      const section = serviceOver(temp).getSection('12 CFR 1026.1');
      expect(section.title).toBe(12);
      expect(section.citation).toBe('1026.1');
    } finally {
      temp.cleanup();
    }
  });

  it('refuses a citation that names a different title than the read asked for', () => {
    const temp = openMultiTitleStore();
    try {
      expect(() => serviceOver(temp).getSection('32 CFR § 70.1', 38)).toThrow(
        /names Title 32 but the read asked for Title 38/,
      );
    } finally {
      temp.cleanup();
    }
  });

  it('carries the title it belongs to', () => {
    const temp = openMultiTitleStore();
    try {
      expect(serviceOver(temp).getSection('4.125').title).toBe(38);
      expect(serviceOver(temp).getSection('4.125', 38).title).toBe(38);
    } finally {
      temp.cleanup();
    }
  });
});

describe('the display form and the source URLs', () => {
  it('names the title the hit belongs to', () => {
    const temp = openMultiTitleStore();
    try {
      const hit = serviceOver(temp).search({ query: '70.1', title: 32 }).hits[0];
      expect(hit?.citation).toBe('70.1');
      expect(hit?.citationDisplay).toBe('32 CFR § 70.1');
      expect(hit?.sourceUrl).toBe('https://www.ecfr.gov/current/title-32/section-70.1');
      expect(hit?.sourceUrlAtIndexDate).toBe(
        `https://www.ecfr.gov/on/${TITLE_32_ISSUE_DATE}/title-32/section-70.1`,
      );
      // The part title comes from the hit's OWN title's structure tree.
      expect(hit?.partTitle).toBe('Discharge Review Board Procedures');
    } finally {
      temp.cleanup();
    }
  });

  it('uses the new part title on a search after the index is replaced', () => {
    const temp = openMultiTitleStore();
    const writer = Store.open(temp.indexPath);
    try {
      const service = serviceOver(temp);
      const input = { query: '32 CFR 70.1', title: 32 };
      expect(service.search(input).hits[0]?.partTitle).toBe('Discharge Review Board Procedures');
      const structure = JSON.stringify(TITLE_32_STRUCTURE).replace(
        'Part 70—Discharge Review Board Procedures',
        'Part 70—Revised Procedures',
      );
      writer.replaceTitleWithBaseline(
        32,
        TITLE_32_SECTIONS,
        '2026-10-10',
        { 'title.32.structure_json': structure },
        () => undefined,
      );
      expect(service.search(input).hits[0]).toMatchObject({
        issueDate: '2026-10-10',
        partTitle: 'Revised Procedures',
      });
    } finally {
      writer.close();
      temp.cleanup();
    }
  });

  it('names the title in a non-38 appendix display citation and reads it back', () => {
    const temp = openMultiTitleStore();
    try {
      const citation = 'Appendix A to Part 70';
      temp.store.replaceTitleWithBaseline(
        32,
        [...TITLE_32_SECTIONS, makeSection({ citation, kind: 'appendix', part: '70' })],
        ISSUE_DATE,
        {},
        () => undefined,
      );
      const service = serviceOver(temp);
      const hit = service.search({ query: citation, title: 32 }).hits[0];
      expect(hit?.citationDisplay).toBe('32 CFR Appendix A to Part 70');
      expect(service.getSection(hit?.citationDisplay ?? '')).toMatchObject({
        citation,
        kind: 'appendix',
        title: 32,
      });
    } finally {
      temp.cleanup();
    }
  });

  it("keeps Title 38's published display form and URLs", () => {
    const temp = openMultiTitleStore();
    try {
      const hit = serviceOver(temp).search({ query: '38 CFR 4.130' }).hits[0];
      expect(hit?.citationDisplay).toBe('38 C.F.R. § 4.130');
      expect(hit?.sourceUrl).toBe('https://www.ecfr.gov/current/title-38/section-4.130');
      expect(hit?.sourceUrlAtIndexDate).toBe(
        `https://www.ecfr.gov/on/${ISSUE_DATE}/title-38/section-4.130`,
      );
    } finally {
      temp.cleanup();
    }
  });

  it('gives a section read the URLs of its own title', () => {
    const temp = openMultiTitleStore();
    try {
      const section = serviceOver(temp).getSection('70.1', 32);
      expect(section.sourceUrl).toBe('https://www.ecfr.gov/current/title-32/section-70.1');
      expect(section.sourceUrlAtIndexDate).toBe(
        `https://www.ecfr.gov/on/${TITLE_32_ISSUE_DATE}/title-32/section-70.1`,
      );
    } finally {
      temp.cleanup();
    }
  });
});

describe('the MCP surface', () => {
  it('searches a named title and labels every hit', async () => {
    const temp = openMultiTitleStore();
    const server = buildMcpServer(serviceOver(temp), createTestLogger());
    const client = new Client({ name: 'multi-title-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const result = (await client.callTool({
        name: 'search_regulations',
        arguments: { query: 'discharge procedures', title: 32 },
      })) as { isError?: boolean; structuredContent?: Record<string, unknown> };
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        indexIssueDate: TITLE_32_ISSUE_DATE,
        indexStale: false,
      });
      const hits = result.structuredContent?.['hits'] as unknown[];
      expect(hits.length).toBeGreaterThan(0);
      for (const hit of hits) {
        expect(hit).toMatchObject({ title: 32, issueDate: TITLE_32_ISSUE_DATE, indexStale: false });
      }
    } finally {
      await client.close();
      await server.close();
      temp.cleanup();
    }
  });

  it('reads a section in a named title', async () => {
    const temp = openMultiTitleStore();
    const server = buildMcpServer(serviceOver(temp), createTestLogger());
    const client = new Client({ name: 'multi-title-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const result = (await client.callTool({
        name: 'get_section',
        arguments: { citation: '70.1', title: 32 },
      })) as { isError?: boolean; structuredContent?: Record<string, unknown> };
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent?.['title']).toBe(32);
      expect(result.structuredContent?.['heading']).toBe('Discharge review board procedures.');
    } finally {
      await client.close();
      await server.close();
      temp.cleanup();
    }
  });

  it('reports ambiguity for an untitled read', async () => {
    const temp = openMultiTitleStore();
    const server = buildMcpServer(serviceOver(temp), createTestLogger());
    const client = new Client({ name: 'multi-title-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const result = (await client.callTool({
        name: 'get_section',
        arguments: { citation: '70.1' },
      })) as { isError?: boolean; structuredContent?: Record<string, unknown> };
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toContain('ambiguous citation');
    } finally {
      await client.close();
      await server.close();
      temp.cleanup();
    }
  });
});

describe('the HTTP surface', () => {
  /** The server over a two-title store, plus its base URL. */
  async function serve(temp: TempStore): Promise<{ url: string; close: () => Promise<void> }> {
    const server = createHttpServer(serviceOver(temp), createTestLogger());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    return {
      url: `http://127.0.0.1:${address.port}`,
      close: async () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    };
  }

  it('searches a named title and labels every hit', async () => {
    const temp = openMultiTitleStore();
    const server = await serve(temp);
    try {
      const response = await fetch(`${server.url}/api/v1/search?q=discharge+procedures&title=32`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { hits: Array<{ title: number }> };
      expect(body.hits.length).toBeGreaterThan(0);
      expect(body.hits.every((hit) => hit.title === 32)).toBe(true);
    } finally {
      await server.close();
      temp.cleanup();
    }
  });

  it('reads a section in a named title', async () => {
    const temp = openMultiTitleStore();
    const server = await serve(temp);
    try {
      const response = await fetch(`${server.url}/api/v1/sections/70.1?title=32`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { title: number; heading: string };
      expect(body.title).toBe(32);
      expect(body.heading).toBe('Discharge review board procedures.');
    } finally {
      await server.close();
      temp.cleanup();
    }
  });

  it('reports ambiguity for an untitled read', async () => {
    const temp = openMultiTitleStore();
    const server = await serve(temp);
    try {
      const response = await fetch(`${server.url}/api/v1/sections/70.1`);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: 'invalid_input',
        message: expect.stringContaining('ambiguous citation'),
      });
    } finally {
      await server.close();
      temp.cleanup();
    }
  });

  it('reads a unique bare citation over HTTP', async () => {
    const temp = openMultiTitleStore();
    const server = await serve(temp);
    try {
      const response = await fetch(`${server.url}/api/v1/sections/70.2`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ title: 32, citation: '70.2' });
    } finally {
      await server.close();
      temp.cleanup();
    }
  });

  it('browses an explicitly selected title and resolves its search hit', async () => {
    const temp = openMultiTitleStore();
    const server = await serve(temp);
    try {
      const browse = await fetch(`${server.url}/api/v1/browse?title=32`);
      expect(browse.status).toBe(200);
      expect(await browse.json()).toMatchObject({ node: { identifier: '32' } });
      const search = await fetch(`${server.url}/api/v1/search?q=70.1`);
      const { hits } = (await search.json()) as {
        hits: { title: number; citationDisplay: string; direct: boolean }[];
      };
      const exact = hits.filter(({ direct }) => direct);
      expect(exact.map(({ title }) => title).sort()).toEqual([32, 38]);
      for (const hit of exact) {
        const read = await fetch(
          `${server.url}/api/v1/sections/${encodeURIComponent(hit.citationDisplay)}`,
        );
        expect(read.status).toBe(200);
        expect(await read.json()).toMatchObject({ title: hit.title, citation: '70.1' });
      }
    } finally {
      await server.close();
      temp.cleanup();
    }
  });

  it('refuses `all` on a section read', async () => {
    const temp = openMultiTitleStore();
    const server = await serve(temp);
    try {
      const response = await fetch(`${server.url}/api/v1/sections/70.1?title=all`);
      expect(response.status).toBe(400);
      const body = (await response.json()) as { message: string };
      expect(body.message).toContain('search-only scope');
    } finally {
      await server.close();
      temp.cleanup();
    }
  });
});

describe('reads by stored citation shapes', () => {
  it('serves part-scoped and free-form citations the strict grammar rejects', () => {
    const temp = openTempStore({
      sections: [
        makeSection({
          title: 14,
          kind: 'appendix',
          citation: 'SFAR No. 97 (part 91)',
          part: '91',
          text: 'The SFAR text.',
        }),
        makeSection({
          title: 12,
          citation: 'Supplement I to Part 226',
          text: 'Official interpretations.',
        }),
      ],
    });
    try {
      const service = serviceOver(temp);
      // Part-scoped disambiguation key, via the product's own titled form.
      expect(service.getSection('14 CFR SFAR No. 97 (part 91)').text).toContain('The SFAR text.');
      // Same key via the title argument.
      expect(service.getSection('SFAR No. 97 (part 91)', 14).text).toContain('The SFAR text.');
      // Free-form appendix name (never parseable by the strict grammar).
      expect(service.getSection('12 CFR Supplement I to Part 226').text).toContain(
        'Official interpretations.',
      );
      expect(service.getSection('Supplement I to Part 226').title).toBe(12);
      // A name no title holds: the strict contract's invalid_input, same as
      // any other unrecognized citation.
      expect(() => service.getSection('No Such Provision', 14)).toThrow(/unrecognized citation/);
      // The search surface labels the hit with the row's own kind (F2).
      const hit = service.search({ query: 'SFAR text', title: 14 }).hits[0];
      expect(hit?.citationDisplay).toBe('14 CFR SFAR No. 97 (part 91)');
    } finally {
      temp.cleanup();
    }
  });
});

describe('the title-named citation parser', () => {
  it('reads the title a citation names', () => {
    expect(normalizeTitledCitation('32 CFR § 70.1')).toEqual({
      kind: 'section',
      citation: '70.1',
      title: 32,
    });
    expect(normalizeTitledCitation('38 C.F.R. § 4.130')).toEqual({
      kind: 'section',
      citation: '4.130',
      title: 38,
    });
    expect(normalizeTitledCitation('32 CFR Appendix A to Part 70')).toEqual({
      kind: 'appendix',
      citation: 'Appendix A to Part 70',
      title: 32,
    });
  });

  it('reads a four-digit part — the first second title', () => {
    // Title 38's parts stop at three digits; Title 12's do not (Regulation
    // Z is part 1026). The body parser capped the part at three digits, so
    // `12 CFR 1026.1` did not parse — the follow-up recorded in #262's body.
    expect(normalizeTitledCitation('12 CFR 1026.1')).toEqual({
      kind: 'section',
      citation: '1026.1',
      title: 12,
    });
    expect(normalizeTitledCitation('12 CFR § 1026.1')).toEqual({
      kind: 'section',
      citation: '1026.1',
      title: 12,
    });
  });

  it('refuses a citation that names no title, or one that is not a CFR title', () => {
    expect(normalizeTitledCitation('4.125')).toBeNull();
    expect(normalizeTitledCitation('§ 4.125')).toBeNull();
    expect(normalizeTitledCitation('99 CFR 4.125')).toBeNull();
    expect(normalizeTitledCitation('32 CFR')).toBeNull();
    expect(normalizeTitledCitation('')).toBeNull();
  });

  it("leaves the Title-38 parser's own contract alone", () => {
    // `normalizeCitation` is the Title-38 reader's parser: it accepts the
    // dotted legal form for Title 38 and refuses another title's.
    expect(normalizeCitation('38 C.F.R. § 4.130')).toEqual({
      kind: 'section',
      citation: '4.130',
    });
    expect(normalizeCitation('42 C.F.R. § 4.125')).toBeNull();
  });
});

describe("the CLI's title flag", () => {
  it('searches the named title and carries the title in its JSON output', async () => {
    const temp = openMultiTitleStore();
    const out: string[] = [];
    const err: string[] = [];
    try {
      const code = await main(['search', '--title', '32', '--json', 'discharge procedures'], {
        out: (chunk) => out.push(chunk),
        err: (chunk) => err.push(chunk),
        env: {
          CFR_INDEX_PATH: temp.indexPath,
          CFR_AUTO_SYNC: '0',
          CFR_MAX_AGE_DAYS: '365',
          CFR_LOG_LEVEL: 'error',
        },
      });
      expect(code).toBe(0);
      expect(err.join('')).toBe('');
      const payload = JSON.parse(out.join('')) as {
        hits: Array<{ title: number; citation: string }>;
      };
      expect(payload.hits.length).toBeGreaterThan(0);
      expect(payload.hits.every((hit) => hit.title === 32)).toBe(true);
    } finally {
      temp.cleanup();
    }
  });

  it('refuses a title that is not a CFR title, as a usage error', async () => {
    const temp = openMultiTitleStore();
    const err: string[] = [];
    try {
      const code = await main(['search', '--title', '99', 'discharge procedures'], {
        out: () => undefined,
        err: (chunk) => err.push(chunk),
        env: {
          CFR_INDEX_PATH: temp.indexPath,
          CFR_AUTO_SYNC: '0',
          CFR_MAX_AGE_DAYS: '365',
          CFR_LOG_LEVEL: 'error',
        },
      });
      expect(code).toBe(2);
      expect(err.join('')).toContain('the title number may be at most 50');
    } finally {
      temp.cleanup();
    }
  });
});

/**
 * Part-scoped records (issue #316).
 *
 * When ONE citation names DIFFERENT texts in different parts of a title,
 * sync keys them `4.125 (part 4)` — an index artifact, never an upstream
 * name. Three things must hold for such a record:
 *
 *  - the citation the product PRINTS reads back, so a reader who copies a
 *    hit's citation into a read gets that record (the round trip);
 *  - a read of the BARE upstream name names the candidates instead of
 *    silently returning one of them;
 *  - the response carries an explicit verification gap instead of a URL
 *    built from the synthetic label, which would resolve to nothing — or,
 *    worse, to a different provision than the text being quoted.
 *
 * Fixtures are synthetic and local: no network, no eCFR.
 */
describe('part-scoped records (round trip, candidates, verification gap)', () => {
  /**
   * Two records under ONE upstream citation in Title 38, an ordinary row,
   * a Title 47 part-qualified appendix, and Title 14's measured SFAR shape:
   * the full record in part 91 and a differently located editorial stub in
   * part 92 (the two texts `resolveCitationGroup` must keep apart).
   */
  function partScopedStore(): TempStore {
    return openTempStore({
      sections: [
        makeSection({ citation: '4.125 (part 4)', part: '4', text: 'Part four text.' }),
        makeSection({ citation: '4.125 (part 5)', part: '5', text: 'Part five text.' }),
        makeSection({ citation: '4.130', text: 'Ordinary provision text.' }),
        makeSection({
          title: 47,
          kind: 'appendix',
          citation: 'Alphabetical Index (part 73)',
          part: '73',
          path: '/title:47/chapter:I/part:73',
          text: 'The index text.',
        }),
        makeSection({
          title: 14,
          kind: 'appendix',
          citation: 'SFAR No. 97 (part 91)',
          part: '91',
          path: '/title:14/chapter:I/part:91',
          text: 'The full text of SFAR No. 97.',
        }),
        makeSection({
          title: 14,
          kind: 'appendix',
          citation: 'SFAR No. 97 (part 92)',
          part: '92',
          path: '/title:14/chapter:I/part:92',
          text: 'For the text of SFAR No. 97, see part 91 of this chapter.',
        }),
      ],
    });
  }

  it('follows part-scoped browse identifiers to the index records they select', async () => {
    const temp = partScopedStore();
    temp.store.setMeta(
      'title.14.structure_json',
      JSON.stringify({
        type: 'title',
        identifier: '14',
        label: 'Title 14',
        children: [
          {
            type: 'chapter',
            identifier: 'I',
            label: 'Chapter I',
            children: [
              {
                type: 'subchapter',
                identifier: 'F',
                label: 'Subchapter F',
                children: ['91', '92'].map((identifier) => ({
                  type: 'part',
                  identifier,
                  label: `Part ${identifier}`,
                  children: [
                    {
                      type: 'appendix',
                      identifier: 'SFAR No. 97',
                      label: 'SFAR No. 97',
                      children: [],
                    },
                  ],
                })),
              },
            ],
          },
        ],
      }),
    );
    const server = await serve(temp);
    try {
      for (const part of ['91', '92']) {
        const response = await fetch(
          `${server.url}/api/v1/browse?title=14&chapter=I&subchapter=F&part=${part}`,
        );
        expect(response.status).toBe(200);
        const browse = (await response.json()) as { children: Array<{ identifier: string }> };
        const identifier = browse.children[0]?.identifier;
        expect(identifier).toBe(`SFAR No. 97 (part ${part})`);
        const section = await fetch(
          `${server.url}/api/v1/sections/${encodeURIComponent(`14 CFR ${identifier}`)}`,
        );
        expect(section.status).toBe(200);
        expect(await section.json()).toMatchObject({ title: 14, part, citation: identifier });
      }
    } finally {
      await server.close();
      temp.cleanup();
    }
  });

  /** The code and message a read threw, so a test can assert both. */
  function readError(run: () => unknown): { code: string; message: string } {
    try {
      run();
    } catch (error) {
      const failure = error as { code?: string; message?: string };
      return { code: String(failure.code), message: String(failure.message) };
    }
    throw new Error('expected the read to throw, but it returned a provision');
  }

  async function serve(temp: TempStore): Promise<{ url: string; close: () => Promise<void> }> {
    const server = createHttpServer(serviceOver(temp), createTestLogger());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    return {
      url: `http://127.0.0.1:${address.port}`,
      close: async () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    };
  }

  it('reads back the exact citation a search hit displays', () => {
    const temp = partScopedStore();
    try {
      const service = serviceOver(temp);
      const hit = service
        .search({ query: 'Part four', title: 38 })
        .hits.find((row) => row.citation === '4.125 (part 4)');
      expect(hit?.citationDisplay).toBe('38 C.F.R. § 4.125 (part 4)');

      // The round trip: paste the displayed citation straight back in.
      const section = service.getSection(String(hit?.citationDisplay));
      expect(section.citation).toBe('4.125 (part 4)');
      expect(section.title).toBe(38);
      expect(section.part).toBe('4');
      expect(section.text).toContain('Part four text.');

      // The other title's part-scoped appendix round-trips too, in the
      // display form that title uses (no §, its own title prefix).
      const appendixHit = service
        .search({ query: 'index text', title: 47 })
        .hits.find((row) => row.citation === 'Alphabetical Index (part 73)');
      expect(appendixHit?.citationDisplay).toBe('47 CFR Alphabetical Index (part 73)');
      const appendix = service.getSection(String(appendixHit?.citationDisplay));
      expect(appendix.citation).toBe('Alphabetical Index (part 73)');
      expect(appendix.title).toBe(47);
      expect(appendix.part).toBe('73');
    } finally {
      temp.cleanup();
    }
  });

  it('keeps a full record and its differently located editorial stub apart', () => {
    const temp = partScopedStore();
    try {
      const service = serviceOver(temp);
      // Title 14's SFAR 97, the shape sync documents: the full text lives in
      // part 91 and another part carries an editorial stub pointing at it.
      const full = service.getSection('14 CFR SFAR No. 97 (part 91)');
      expect(full.text).toContain('The full text of SFAR No. 97');
      expect(full.part).toBe('91');

      const stub = service.getSection('14 CFR SFAR No. 97 (part 92)');
      expect(stub.text).toContain('see part 91');
      expect(stub.part).toBe('92');

      // Neither text may win the other's key, and both report the gap.
      expect(full.citation).not.toBe(stub.citation);
      expect(full.sourceUrlGap).toContain('no exact official link');
      expect(stub.sourceUrl).toBeNull();
      expect(stub.sourceUrlAtIndexDate).toBeNull();

      // The bare upstream name names BOTH records instead of picking one.
      const bare = readError(() => service.getSection('SFAR No. 97'));
      expect(bare.code).toBe('not_found');
      expect(bare.message).toContain('SFAR No. 97 (part 91)');
      expect(bare.message).toContain('SFAR No. 97 (part 92)');
    } finally {
      temp.cleanup();
    }
  });

  it('round-trips the displayed citation over HTTP, with the gap on the wire', async () => {
    const temp = partScopedStore();
    const server = await serve(temp);
    try {
      const search = (await (
        await fetch(`${server.url}/api/v1/search?q=Part+four&title=38`)
      ).json()) as {
        hits: Array<{
          citation: string;
          citationDisplay: string;
          sourceUrl: string | null;
          sourceUrlGap: string | null;
        }>;
      };
      const hit = search.hits.find((row) => row.citation === '4.125 (part 4)');
      expect(hit?.citationDisplay).toBe('38 C.F.R. § 4.125 (part 4)');
      expect(hit?.sourceUrl).toBeNull();
      expect(hit?.sourceUrlGap).toContain('no exact official link');

      const response = await fetch(
        `${server.url}/api/v1/sections/${encodeURIComponent(String(hit?.citationDisplay))}?title=38`,
      );
      expect(response.status).toBe(200);
      const section = (await response.json()) as {
        citation: string;
        title: number;
        part: string | null;
        sourceUrl: string | null;
        sourceUrlAtIndexDate: string | null;
        sourceUrlGap: string | null;
      };
      expect(section.citation).toBe('4.125 (part 4)');
      expect(section.title).toBe(38);
      expect(section.part).toBe('4');
      expect(section.sourceUrl).toBeNull();
      expect(section.sourceUrlAtIndexDate).toBeNull();
      expect(section.sourceUrlGap).toContain('no exact official link');
      expect(section.sourceUrlGap).toContain('4.125');
    } finally {
      await server.close();
      temp.cleanup();
    }
  });

  it('round-trips the displayed citation over MCP, with the gap on the wire', async () => {
    const temp = partScopedStore();
    const server = buildMcpServer(serviceOver(temp), createTestLogger());
    const client = new Client({ name: 'part-scoped-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const search = (await client.callTool({
        name: 'search_regulations',
        arguments: { query: 'Part four', title: 38 },
      })) as { isError?: boolean; structuredContent?: Record<string, unknown> };
      expect(search.isError).toBeFalsy();
      const hits = search.structuredContent?.['hits'] as Array<Record<string, unknown>>;
      const hit = hits.find((row) => row['citation'] === '4.125 (part 4)');
      expect(String(hit?.['citationDisplay'])).toBe('38 C.F.R. § 4.125 (part 4)');
      expect(hit?.['sourceUrl']).toBeNull();
      expect(String(hit?.['sourceUrlGap'])).toContain('no exact official link');

      const read = (await client.callTool({
        name: 'get_section',
        arguments: { citation: String(hit?.['citationDisplay']), title: 38 },
      })) as { isError?: boolean; structuredContent?: Record<string, unknown> };
      expect(read.isError).toBeFalsy();
      expect(read.structuredContent?.['citation']).toBe('4.125 (part 4)');
      expect(read.structuredContent?.['sourceUrl']).toBeNull();
      expect(String(read.structuredContent?.['sourceUrlGap'])).toContain('no exact official link');
    } finally {
      await client.close();
      await server.close();
      temp.cleanup();
    }
  });

  it('names the part-scoped candidates instead of silently selecting one', () => {
    const temp = partScopedStore();
    try {
      const service = serviceOver(temp);
      // The bare upstream name is NOT a stored key: two records carry it,
      // and only the caller can choose between them.
      const bare = readError(() => service.getSection('4.125'));
      expect(bare.code).toBe('not_found');
      expect(bare.message).toContain('4.125 (part 4)');
      expect(bare.message).toContain('4.125 (part 5)');

      // A name no title holds at all keeps the strict contract's
      // invalid_input, so garbage stays distinguishable from a scoped miss.
      const garbage = readError(() => service.getSection('No Such Provision'));
      expect(garbage.code).toBe('invalid_input');
      expect(garbage.message).toContain('unrecognized citation');
    } finally {
      temp.cleanup();
    }
  });

  it('returns an explicit verification gap instead of a link it cannot stand behind', () => {
    const temp = partScopedStore();
    try {
      const service = serviceOver(temp);
      const scoped = service.getSection('4.125 (part 4)');
      expect(scoped.sourceUrl).toBeNull();
      expect(scoped.sourceUrlAtIndexDate).toBeNull();
      expect(scoped.sourceUrlGap).toContain('no exact official link');
      expect(scoped.sourceUrlGap).toContain('4.125');

      // An ordinary record keeps its exact links, and says nothing about a gap.
      const plain = service.getSection('4.130');
      expect(plain.sourceUrl).toBe('https://www.ecfr.gov/current/title-38/section-4.130');
      expect(plain.sourceUrlAtIndexDate).toBe(
        'https://www.ecfr.gov/on/2026-10-09/title-38/section-4.130',
      );
      expect(plain.sourceUrlGap).toBeNull();
    } finally {
      temp.cleanup();
    }
  });

  it("builds a miss's verify link from the upstream citation, never the storage label", () => {
    const temp = partScopedStore();
    try {
      const service = serviceOver(temp);
      const failure = readError(() => service.getSection('Appendix Z to Part 9 (part 9)', 38));
      expect(failure.code).toBe('not_found');
      // The link names the upstream appendix, not the synthetic scope.
      expect(failure.message).toContain('searchTerm=Appendix%20Z%20to%20Part%209');
      expect(failure.message).not.toContain('(part%209');
    } finally {
      temp.cleanup();
    }
  });
});
