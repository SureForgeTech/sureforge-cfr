import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterAll, describe, expect, it, onTestFinished } from 'vitest';
import { main } from '../src/cli.js';
import {
  formatCodifiedTextNotice,
  loadCodifiedTextNotices,
  type CodifiedTextNotice,
  type CodifiedTextRule,
} from '../src/core/codified-text.js';
import { CFRService } from '../src/core/service.js';
import { EXIT } from '../src/exit-codes.js';
import { buildMcpServer } from '../src/mcp/server.js';
import { createHttpServer } from '../src/titan/http-server.js';
import { createTestLogger, makeSection, openTempStore } from './helpers.js';

const FAR_URL = 'https://www.acquisition.gov/far-overhaul/far-part-deviation-guide';
const DFARS_URL = 'https://www.acq.osd.mil/dpap/dars/dfars_far_overhaul_class_deviations.html';

/** One provision whose words every search below finds; the path is the shape a sync stores. */
const provision = (title: number, chapter: string, part: string | null, citation: string) =>
  makeSection({
    title,
    chapter,
    part,
    subpart: null,
    citation,
    kind: part === null ? 'appendix' : 'section',
    heading: 'Safeguarding systems.',
    path: `/title:${title}/subtitle:A/chapter:${chapter}` + (part === null ? '' : `/part:${part}`),
  });

const APPENDIX = 'Appendix F to Chapter 2';
const temp = openTempStore({
  sections: [
    provision(48, '1', '52', '52.204-21'),
    provision(48, '2', '252', '252.204-7012'),
    provision(48, '2', null, APPENDIX),
    // GSAR: Title 48, but neither the FAR nor the DFARS.
    provision(48, '5', '552', '552.212-4'),
    // Chapter 1 of another title.
    provision(12, '1', '3', '3.1'),
    provision(38, 'I', '4', '4.130'),
  ],
});
afterAll(() => temp.cleanup());

const service = new CFRService(temp.store, 7);
const WITHOUT_NOTICE = ['48 CFR 552.212-4', '12 CFR 3.1', '38 CFR 4.130'];

/** The notice every hit of one search carries, by citation. */
function noticesFound(reader: CFRService): Record<string, string | undefined> {
  const { hits } = reader.search({ query: 'safeguarding' });
  return Object.fromEntries(
    hits.map((hit) => [hit.citation, hit.codifiedTextNotice?.links[0]?.url]),
  );
}

describe('the checked-in notices', () => {
  it('link official pages, carry a real date and leave the last word to the solicitation', () => {
    const notices = loadCodifiedTextNotices();
    expect(notices.map(({ title, chapter }) => [title, chapter])).toEqual([
      [48, '1'],
      [48, '2'],
    ]);
    expect(notices.map(({ links }) => links.map(({ url }) => url))).toEqual([
      [FAR_URL],
      [DFARS_URL],
    ]);
    for (const { text, checkedOn } of notices) {
      expect(new Date(`${checkedOn}T00:00:00Z`).toISOString().slice(0, 10)).toBe(checkedOn);
      expect(text).toContain('codified CFR version');
      expect(text).toContain('An agency deviation may apply');
      expect(text).toContain('the solicitation and the contracting officer control');
    }
  });
});

describe('which provisions carry the notice', () => {
  it('is on a FAR or DFARS read, a chapter-level appendix included', () => {
    const url = (citation: string): string | undefined =>
      service.getSection(citation, 48).codifiedTextNotice?.links[0]?.url;
    expect(url('52.204-21')).toBe(FAR_URL);
    expect(url('252.204-7012')).toBe(DFARS_URL);
    expect(url(APPENDIX)).toBe(DFARS_URL);
  });

  it.each(WITHOUT_NOTICE)('is absent, not null, on %s', (citation) => {
    expect(service.getSection(citation)).not.toHaveProperty('codifiedTextNotice');
  });

  it('is on each search hit it applies to and on no other', () => {
    expect(noticesFound(service)).toEqual({
      '52.204-21': FAR_URL,
      '252.204-7012': DFARS_URL,
      [APPENDIX]: DFARS_URL,
      '552.212-4': undefined,
      '3.1': undefined,
      '4.130': undefined,
    });
    const other = service.search({ query: 'safeguarding', title: 38 }).hits;
    expect(other).toHaveLength(1);
    expect(other[0]).not.toHaveProperty('codifiedTextNotice');
  });

  it('is on a hit pinned by its citation, and leaves the freshness notice alone', () => {
    const response = service.search({ query: '48 CFR 52.204-21' });
    expect(response.hits[0]?.direct).toBe(true);
    expect(response.hits[0]?.codifiedTextNotice?.links[0]?.url).toBe(FAR_URL);
    // This store records no sync time for Title 48, so its freshness notice is set.
    for (const { notice } of [response, service.getSection('48 CFR 52.204-21')]) {
      expect(notice).toContain('index is stale');
      expect(notice).not.toContain('deviation');
    }
  });
});

describe('the notice file', () => {
  /** Write a notice file and read it the way the program does. */
  function fromFile(content: unknown): readonly CodifiedTextRule[] {
    const dir = mkdtempSync(path.join(tmpdir(), 'cfr-notices-'));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'codified-text-notices.json');
    writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
    return loadCodifiedTextNotices(file);
  }
  const reader = (rules: readonly CodifiedTextRule[]): CFRService =>
    new CFRService(temp.store, 7, undefined, undefined, { codifiedTextNotices: rules });
  const updated = {
    title: 48,
    chapter: '1',
    text: 'New words.',
    checkedOn: '2027-01-02',
    links: [{ label: 'New page', url: 'https://www.acquisition.gov/new' }],
  };

  it('changes a notice, and retires the one it no longer lists, with no code edit', () => {
    const service = reader(fromFile({ notices: [updated] }));
    const { text, checkedOn, links } = updated;
    expect(service.getSection('52.204-21').codifiedTextNotice).toEqual({ text, checkedOn, links });
    expect(service.getSection('252.204-7012')).not.toHaveProperty('codifiedTextNotice');
  });

  it.each([
    [38, 'I'],
    [41, '101'],
  ])('takes a chapter the way Title %d writes it: %s', (title, chapter) => {
    const [rule] = fromFile({ notices: [{ ...updated, title, chapter }] });
    expect(rule).toMatchObject({ title, chapter });
  });

  it('retires every notice when the list is empty', () => {
    const urls = Object.values(noticesFound(reader(fromFile({ notices: [] }))));
    expect(urls).toHaveLength(6);
    expect(urls.every((url) => url === undefined)).toBe(true);
  });

  const withUrl = (url: string) => ({ notices: [{ ...updated, links: [{ label: 'x', url }] }] });
  const withChapter = (chapter: string) => ({ notices: [{ ...updated, chapter }] });
  const withDate = (checkedOn?: string) => ({ notices: [{ ...updated, checkedOn }] });
  it.each([
    ['broken JSON', '{', 'JSON'],
    ['no list', {}, 'notices: '],
    ['no date', withDate(), 'notices.0.checkedOn: '],
    ['a date that is not YYYY-MM-DD', withDate('Jan 2'), 'notices.0.checkedOn: '],
    ['a month that does not exist', withDate('2026-13-45'), 'is not a calendar date'],
    ['a day that does not exist', withDate('2027-02-29'), 'is not a calendar date'],
    ['no link', { notices: [{ ...updated, links: [] }] }, 'notices.0.links: '],
    ['a link that is not https', withUrl('javascript:1'), 'notices.0.links.0.url: '],
    ['a link with no host', withUrl('https://'), 'is not a complete https address'],
    ['a link to a bare word', withUrl('https://tbd'), 'is not a complete https address'],
    ['a link with a space', withUrl('https://www.acquisition.gov/a b'), 'complete https address'],
    ['a chapter with a leading zero', withChapter('01'), 'notices.0.chapter: is not a chapter'],
    ['a chapter in words', withChapter('one'), 'notices.0.chapter: is not a chapter'],
    ['a Roman chapter in Title 48', withChapter('I'), 'notices.0.chapter: Title 48 numbers'],
    ['a chapter listed twice', { notices: [updated, updated] }, 'notices.1: repeats Title 48'],
  ])('is refused by name, not ignored, with %s', (_what, content, fault) => {
    const read = (): unknown => fromFile(content);
    expect(read).toThrow('codified-text-notices.json: ');
    expect(read).toThrow(fault);
  });

  it('is refused by name when it is missing', () => {
    const missing = path.join(tmpdir(), 'no-such-dir', 'codified-text-notices.json');
    expect(() => loadCodifiedTextNotices(missing)).toThrow(`cannot use the notice file ${missing}`);
  });
});

describe('the notice on each surface', () => {
  const far = service.getSection('52.204-21').codifiedTextNotice as CodifiedTextNotice;

  async function cli(...argv: string[]): Promise<string> {
    let out = '';
    const code = await main(argv, {
      env: { CFR_INDEX_PATH: temp.indexPath, CFR_AUTO_SYNC: '0' },
      out: (chunk) => (out += chunk),
      err: () => {},
    });
    expect(code).toBe(EXIT.OK);
    return out;
  }

  it('is one line with the link and the date in the terminal', async () => {
    const line = formatCodifiedTextNotice(far);
    expect(line).toBe(
      `Codified text: ${far.text} FAR Part Deviation Guidance: ${FAR_URL} (checked on ${far.checkedOn})`,
    );
    expect((await cli('get', '48 CFR 52.204-21')).split('\n')).toContain(line);
    expect((await cli('search', '48 CFR 52.204-21')).split('\n')).toContain(`   ${line}`);
    for (const command of ['get', 'search']) {
      expect(await cli(command, '38 CFR 4.130')).not.toContain('Codified text:');
    }
  });

  it('is in the JSON the terminal prints', async () => {
    const section = JSON.parse(await cli('get', '48 CFR 52.204-21', '--format', 'json')) as {
      codifiedTextNotice?: unknown;
    };
    expect(section.codifiedTextNotice).toEqual(far);
  });

  it('is in the HTTP section, batch and search answers', async () => {
    const server = createHttpServer(service, createTestLogger());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
    const read = async (route: string): Promise<unknown> => (await fetch(base + route)).json();
    try {
      expect(await read('/sections/52.204-21')).toMatchObject({ codifiedTextNotice: far });
      expect(await read('/sections/4.130')).not.toHaveProperty('codifiedTextNotice');
      expect(await read('/sections/batch?citations=52.204-21')).toMatchObject({
        results: [{ section: { codifiedTextNotice: far } }],
      });
      expect(await read('/search?q=52.204-21&part=52')).toMatchObject({
        hits: [{ codifiedTextNotice: far }],
      });
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  });

  it('is in the MCP tools, in both channels', async () => {
    const server = buildMcpServer(service, createTestLogger());
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const call = async (name: string, args: Record<string, unknown>) =>
      (await client.callTool({ name, arguments: args })) as {
        structuredContent?: Record<string, unknown>;
        content: { text: string }[];
      };
    try {
      // The client validates each answer against the output schema the tool publishes.
      await client.listTools();
      const section = await call('get_section', { citation: '52.204-21' });
      expect(section.structuredContent).toMatchObject({ codifiedTextNotice: far });
      expect(section.content[0]?.text).toContain(FAR_URL);
      expect(section.content[0]?.text).toContain(`checkedOn: ${far.checkedOn}`);

      const batch = await call('get_sections', { citations: ['52.204-21'] });
      expect(batch.structuredContent).toMatchObject({
        results: [{ section: { codifiedTextNotice: far } }],
      });
      const search = await call('search_regulations', { query: '52.204-21', part: '52' });
      expect(search.structuredContent).toMatchObject({ hits: [{ codifiedTextNotice: far }] });

      const other = await call('get_section', { citation: '4.130' });
      expect(other.structuredContent).toMatchObject({ citation: '4.130' });
      expect(other.structuredContent).not.toHaveProperty('codifiedTextNotice');
    } finally {
      await client.close();
      await server.close();
    }
  });
});
