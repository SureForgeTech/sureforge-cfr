/**
 * The surfaces the FAR/DFARS forms reach (issue #437): the command line,
 * the HTTP API, the MCP tools, the web page's redline form, and the
 * point-in-time commands — against the same Title 48 fixture the parser
 * and scan suites use.
 */
import { runInNewContext } from 'node:vm';
import type { AddressInfo } from 'node:net';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import { runHistoricalCommand } from '../src/commands/historical.js';
import { runRedlineCommand } from '../src/commands/redline.js';
import type { EcfrApi } from '../src/core/ecfr.js';
import { ServiceError } from '../src/core/errors.js';
import { historicalSection } from '../src/core/historical.js';
import { redlineSection } from '../src/core/redline.js';
import { CFRService } from '../src/core/service.js';
import { buildMcpServer } from '../src/mcp/server.js';
import { createHttpServer } from '../src/titan/http-server.js';
import { UI_JS } from '../src/titan/ui.js';
import { createTestLogger } from './helpers.js';
import { openTitle48Store } from './far-dfars-fixture.js';

const temp = openTitle48Store();
const service = new CFRService(temp.store, 7);

afterAll(() => {
  temp.cleanup();
});

/** The error a call that must fail raises. */
function failure(run: () => unknown): ServiceError {
  let thrown: unknown;
  try {
    run();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(ServiceError);
  return thrown as ServiceError;
}

describe('the read path', () => {
  it('reads a FAR clause end to end', () => {
    const section = service.getSection('FAR 52.204-21');
    expect(section.title).toBe(48);
    expect(section.citation).toBe('52.204-21');
    expect(section.part).toBe('52');
    expect(section.text).toContain('FAR clause');
    expect(section.sourceUrl).toBe('https://www.ecfr.gov/current/title-48/section-52.204-21');
    expect(section.sourceUrlAtIndexDate).toContain('/on/2026-04-01/title-48/section-52.204-21');
  });

  it('reads a DFARS clause end to end', () => {
    const section = service.getSection('DFARS clause 252.204-7012');
    expect(section.title).toBe(48);
    expect(section.citation).toBe('252.204-7012');
    expect(section.part).toBe('252');
  });

  it('reports what it refuses, with the reason', () => {
    const mismatch = failure(() => service.getSection('FAR 252.204-7012'));
    expect(mismatch.code).toBe('invalid_input');
    expect(mismatch.message).toContain('chapter 2');
    expect(mismatch.message).not.toContain('unrecognized citation');

    const unsupported = failure(() => service.getSection('GSAR 52.212-5'));
    expect(unsupported.message).toContain('not a supported agency supplement');
    expect(unsupported.message).toContain('FAR');
    expect(unsupported.message).toContain('DFARS');

    const part = failure(() => service.getSection('FAR Part 15'));
    expect(part.message).toContain('Title 48 part 15');
    expect(part.message).not.toContain('unrecognized citation');

    const notANumber = failure(() => service.getSection('FAR Part 52.204-21'));
    expect(notANumber.message).toContain('is not a part number');

    const notHeld = failure(() => service.getSection('FAR Part 99'));
    expect(notHeld.message).toContain('does not hold that part');
  });

  it('keeps the title-conflict rule for a supplement citation', () => {
    expect(() => service.getSection('FAR 52.204-21', 38)).toThrow(
      /names Title 48.*asked for Title 38/,
    );
  });
});

describe('the search', () => {
  it('scopes a part query to that part of that title', () => {
    const result = service.search({ query: 'FAR Part 15' });
    expect(result.total).toBe(1);
    expect(result.hits.map((hit) => `${hit.title}:${hit.citation}`)).toEqual(['48:15.101']);
    expect(result.hits[0]?.part).toBe('15');
  });

  it("runs a part query in the part's own title even when every title was asked for", () => {
    // A part number names a part of ONE title: searching every title for
    // "part 15" would blend Title 38's part 15 with Title 48's.
    const result = service.search({ query: 'FAR Part 15', title: 'all' });
    expect(result.hits.map((hit) => `${hit.title}:${hit.citation}`)).toEqual(['48:15.101']);
  });

  it('lets an explicit scope win over the citation’s own, and says so', () => {
    const scoped = service.search({ query: 'FAR Part 15', title: 38 });
    expect(scoped.hits).toEqual([]);
    expect(scoped.notice).toContain('The citation names Title 48');
    const part = service.search({ query: 'FAR Part 15', part: '52' });
    expect(part.hits.map((hit) => hit.citation)).toEqual(['52.204-21', '52.212-5']);
    expect(part.notice).toContain('The citation names part 15');
  });

  it('honours the kind and chapter filters inside a part', () => {
    expect(service.search({ query: 'FAR Part 15', kind: 'appendix' }).hits).toEqual([]);
    expect(service.search({ query: 'FAR Part 15', chapter: 'II' }).hits).toEqual([]);
    expect(service.search({ query: 'FAR Part 15', chapter: 'I' }).hits).toHaveLength(1);
  });

  it('pins a FAR clause when the query is the citation', () => {
    const result = service.search({ query: 'FAR 52.204-21' });
    expect(result.hits[0]).toMatchObject({ citation: '52.204-21', title: 48, direct: true });
  });

  it('reports a refusal, and says nothing about a form that resolves', () => {
    const refused = service.search({ query: 'FAR 252.204-7012' });
    expect(refused.notice ?? '').toContain('does not resolve');
    expect(refused.notice ?? '').toContain('chapter 2');
    // The keyword search still runs: a search must not crash on a query that
    // carries citation text.
    expect(refused.hits.length).toBeGreaterThan(0);
    expect(refused.hits.every((hit) => hit.direct === false)).toBe(true);
    expect(service.search({ query: 'FAR 52.204-21' }).notice ?? '').not.toContain(
      'does not resolve',
    );
    expect(service.search({ query: 'Section 4.1' }).notice ?? '').not.toContain(
      'agency supplement',
    );
  });
});

describe('the point-in-time commands', () => {
  /** An eCFR stub that must never be reached: the part is refused first. */
  const unusedEcfr = {
    getFullTitleXml: async () => {
      throw new Error('the part must be refused before any fetch');
    },
  } as unknown as EcfrApi;

  it('refuses a part on the point-in-time read and on the redline', async () => {
    const deps = { ecfr: unusedEcfr, logger: createTestLogger() };
    await expect(historicalSection(deps, '2024-03-10', 'FAR Part 15')).rejects.toThrow(
      /part 15 is not a provision/,
    );
    await expect(redlineSection(deps, '2024-03-10', '2024-06-10', 'FAR Part 15')).rejects.toThrow(
      /part 15 is not a provision/,
    );
  });

  it('reports a refusal with the reason, not a request for a title', async () => {
    await expect(
      runHistoricalCommand(createTestLogger(), '2024-03-10', 'FAR 252.204-7012'),
    ).rejects.toThrow(/chapter 2/);
    await expect(
      runHistoricalCommand(createTestLogger(), '2024-03-10', 'FAR 252.204-7012'),
    ).rejects.not.toThrow(/include the title/);
    await expect(
      runRedlineCommand(createTestLogger(), '2024-03-10', '2024-06-10', 'FAR 252.204-7012'),
    ).rejects.toThrow(/chapter 2/);
    await expect(
      runHistoricalCommand(createTestLogger(), '2024-03-10', 'GSAR 52.212-5'),
    ).rejects.toThrow(/not a supported agency supplement/);
  });
});

describe('the command line', () => {
  /** Run the CLI against the fixture index and capture what it printed. */
  async function runCli(args: string[]): Promise<{ code: number; stdout: string }> {
    let stdout = '';
    const code = await main(args, {
      env: { CFR_INDEX_PATH: temp.indexPath, CFR_AUTO_SYNC: '0' },
      out: (chunk) => {
        stdout += chunk;
      },
      err: () => {},
    });
    return { code, stdout };
  }

  it('reads a FAR clause', async () => {
    const { code, stdout } = await runCli(['get', 'FAR 52.204-21']);
    expect(code).toBe(0);
    expect(stdout).toContain('52.204-21');
    expect(stdout).toContain('48 CFR § 52.204-21');
  });

  it('scopes a part query', async () => {
    const { code, stdout } = await runCli(['search', 'FAR Part 15', '--json']);
    expect(code).toBe(0);
    const payload = JSON.parse(stdout) as {
      hits: Array<{ title: number; citation: string; part: string | null }>;
    };
    expect(payload.hits.map((hit) => `${hit.title}:${hit.citation}`)).toEqual(['48:15.101']);
    expect(payload.hits[0]?.part).toBe('15');
  });

  it('scans a contractor sentence', async () => {
    const { code, stdout } = await runCli([
      'cite-check',
      '--text',
      'Offerors shall comply with FAR 52.204-21 and DFARS 252.204-7012 (MAY 2024).',
    ]);
    expect(code).toBe(0);
    expect(stdout).toContain('[OK] 48 CFR 52.204-21');
    expect(stdout).toContain('[OK] 48 CFR 252.204-7012');
  });

  it('fails the scan on a refused form', async () => {
    const { code, stdout } = await runCli([
      'cite-check',
      '--text',
      'Comply with FAR 252.204-7012.',
    ]);
    expect(code).toBe(1);
    expect(stdout).toContain('[MISMATCH] FAR 252.204-7012');
  });
});

describe('the HTTP API', () => {
  it('serves the section route the web page calls', async () => {
    const server = createHttpServer(new CFRService(temp.store, 7), createTestLogger());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${address.port}`;
    try {
      // The exact route the browser page fetches: the citation is
      // URL-encoded and nothing else.
      const section = await fetch(`${base}/api/v1/sections/${encodeURIComponent('FAR 52.204-21')}`);
      expect(section.status).toBe(200);
      const body = (await section.json()) as Record<string, unknown>;
      expect(body['title']).toBe(48);
      expect(body['citation']).toBe('52.204-21');

      const search = await fetch(`${base}/api/v1/search?q=${encodeURIComponent('FAR 52.204-21')}`);
      expect(search.status).toBe(200);
      const hits = ((await search.json()) as { hits: Array<Record<string, unknown>> }).hits;
      expect(hits[0]).toMatchObject({ citation: '52.204-21', title: 48, direct: true });

      const refused = await fetch(
        `${base}/api/v1/sections/${encodeURIComponent('FAR 252.204-7012')}`,
      );
      expect(refused.status).toBe(400);
      expect(((await refused.json()) as { message: string }).message).toContain('chapter 2');
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  });
});

describe('the MCP tools', () => {
  it('reads, scans and refuses', async () => {
    const server = buildMcpServer(new CFRService(temp.store, 7), createTestLogger());
    const client = new Client({ name: 'far-dfars-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const call = async (
      name: string,
      args: Record<string, unknown>,
    ): Promise<Record<string, unknown>> => {
      const result = (await client.callTool({ name, arguments: args })) as {
        structuredContent?: Record<string, unknown>;
        content: Array<{ text?: string }>;
      };
      return { ...result.structuredContent, text: result.content[0]?.text ?? '' };
    };
    try {
      const read = await call('get_section', { citation: 'FAR 52.204-21' });
      expect(read['title']).toBe(48);
      expect(read['citation']).toBe('52.204-21');

      const batch = await call('get_sections', {
        citations: ['FAR 52.204-21', 'DFARS clause 252.204-7012'],
      });
      const results = batch['results'] as Array<Record<string, unknown>>;
      expect(results).toHaveLength(2);
      expect((results[0]?.['section'] as Record<string, unknown>)['title']).toBe(48);
      expect((results[1]?.['section'] as Record<string, unknown>)['citation']).toBe('252.204-7012');

      const verified = await call('verify_citations', {
        text: 'Offerors shall comply with FAR 52.204-21 and DFARS 252.204-7012.',
      });
      const citations = verified['citations'] as Array<Record<string, unknown>>;
      expect(citations.map((entry) => entry['citation'])).toEqual(['52.204-21', '252.204-7012']);
      expect(verified['warnings']).toBeUndefined();

      const refused = await call('verify_citations', {
        text: 'Comply with FAR 252.204-7012 and GSAR 52.212-5.',
      });
      const warnings = refused['warnings'] as Array<Record<string, unknown>>;
      expect(warnings.map((warning) => warning['kind'])).toEqual(['mismatch', 'unsupported']);
      expect(warnings.map((warning) => warning['raw'])).toEqual([
        'FAR 252.204-7012',
        'GSAR 52.212-5',
      ]);
      // Both channels carry the same information.
      expect(refused['text']).toContain('FAR 252.204-7012');
      expect(refused['text']).toContain('warnings:');
      expect(refused['text']).toContain('unsupported');

      const search = await call('search_regulations', { query: 'FAR 52.204-21' });
      const hits = search['hits'] as Array<Record<string, unknown>>;
      expect(hits[0]).toMatchObject({ citation: '52.204-21', title: 48, direct: true });
    } finally {
      await client.close();
      await server.close();
    }
  });
});

describe('the MCP point-in-time tools', () => {
  it('report the agency refusal, not "not a citation"', async () => {
    // The refusal is the citation's own answer, and it is reported in the
    // shared core path — so the MCP tool says what the CLI says.
    const ecfr = {
      getFullTitleXml: async () => {
        throw new Error('the refusal must come before any fetch');
      },
    } as unknown as EcfrApi;
    const server = buildMcpServer(new CFRService(temp.store, 7), createTestLogger(), { ecfr });
    const client = new Client({ name: 'far-dfars-point-in-time', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const cases: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
      ['get_section_at', { at_date: '2024-03-10', citation: 'FAR 252.204-7012' }],
      ['redline', { from_date: '2024-03-10', to_date: '2024-06-10', citation: 'FAR 252.204-7012' }],
    ];
    try {
      for (const [name, args] of cases) {
        const result = (await client.callTool({ name, arguments: args })) as {
          isError?: boolean;
          content: Array<{ text?: string }>;
        };
        expect(result.isError, name).toBe(true);
        expect(result.content[0]?.text ?? '', name).toContain('chapter 2 (DFARS)');
        expect(result.content[0]?.text ?? '', name).not.toContain('not a citation');
      }
    } finally {
      await client.close();
      await server.close();
    }
  });
});

describe('the web redline form', () => {
  /** The DOM the served script needs: an element per id, and the calls it made. */
  interface StubElement {
    id: string;
    value: string;
    textContent: string;
    hidden: boolean;
    className: string;
    firstChild: StubElement | null;
    dispatch(type: string, event?: unknown): void;
  }

  function makeHarness(): {
    readonly element: (id: string) => StubElement;
    readonly calls: string[];
    navigate(hash: string): Promise<void>;
  } {
    const elements = new Map<string, StubElement>();
    const calls: string[] = [];
    const hashListeners: Array<() => void> = [];
    const element = (id: string): StubElement => {
      const found = elements.get(id);
      if (found !== undefined) return found;
      const handlers = new Map<string, Array<(event: unknown) => void>>();
      const node = {
        id,
        value: '',
        textContent: '',
        hidden: false,
        className: '',
        firstChild: null as StubElement | null,
        dispatch(type: string, event: unknown = { preventDefault: () => undefined }): void {
          for (const handler of handlers.get(type) ?? []) handler(event);
        },
        addEventListener(type: string, handler: (event: unknown) => void): void {
          handlers.set(type, [...(handlers.get(type) ?? []), handler]);
        },
        appendChild(): StubElement {
          return node;
        },
        removeChild(): StubElement {
          return node;
        },
        setAttribute(): void {
          // The served script only sets the class it owns.
        },
        removeAttribute(): void {
          // The served script only removes the class it owns.
        },
        getAttribute(): string | null {
          return null;
        },
        focus(): void {
          // The browser moves the focus; the harness only needs it not to throw.
        },
      };
      elements.set(id, node);
      return node;
    };
    const location = {
      current: '',
      origin: 'https://cfr.example',
      pathname: '/',
      get hash(): string {
        return this.current;
      },
      set hash(value: string) {
        this.current = value;
        queueMicrotask(() => {
          for (const listener of hashListeners) listener();
        });
      },
    };
    const bodyFor = (url: string): unknown =>
      url.startsWith('/ui-titles.json')
        ? { titles: [{ title: 38 }, { title: 48 }] }
        : {
            title: 48,
            citation: '52.204-21',
            status: 'unchanged',
            hunks: [],
            fromIssueDate: '2026-01-01',
            toIssueDate: '2026-06-01',
            total: 0,
            page: 1,
            matchMode: 'or',
            matchedTerms: [],
            unmatchedTerms: [],
            hits: [],
          };
    runInNewContext(UI_JS, {
      window: {
        location,
        addEventListener(type: string, handler: () => void): void {
          if (type === 'hashchange') hashListeners.push(handler);
        },
      },
      document: {
        addEventListener(): void {
          // The keyboard shortcuts are not what this suite exercises.
        },
        getElementById: element,
        createElement(): StubElement {
          return element(`created-${elements.size}`);
        },
        createTextNode(text: string): StubElement {
          const node = element(`text-${elements.size}`);
          node.textContent = text;
          return node;
        },
      },
      fetch: (url: string) => {
        calls.push(url);
        return Promise.resolve({ ok: true, json: async () => bodyFor(url) });
      },
      URLSearchParams,
      navigator: { clipboard: { writeText: async () => undefined } },
      localStorage: { getItem: () => null, setItem: () => undefined },
      console,
    });
    return {
      element,
      calls,
      navigate: async (hash: string): Promise<void> => {
        location.hash = hash;
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
    };
  }

  it('does not attach the route title to a citation that names its own authority', async () => {
    const harness = makeHarness();
    // The route carries a title (the reader came from a Title 48 view).
    await harness.navigate('#/redline?from=2026-01-01&to=2026-06-01&citation=4.130&title=48');
    const before = harness.calls.filter((url) => url.includes('/api/v1/redline')).length;

    // The reader edits the citation into the agency form.
    harness.element('redline-from').value = '2026-01-01';
    harness.element('redline-to').value = '2026-06-01';
    harness.element('redline-citation').value = 'FAR 52.204-21';
    harness.element('redline-form').dispatch('submit', { preventDefault: () => undefined });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const calls = harness.calls.filter((url) => url.includes('/api/v1/redline'));
    expect(calls.length).toBeGreaterThan(before);
    const last = calls[calls.length - 1] ?? '';
    expect(last).toContain('citation=FAR+52.204-21');
    // The citation names Title 48 itself: a preserved title must not ride
    // along and contradict it.
    expect(last).not.toContain('title=');
  });

  it('still lets the route title ride along with a bare citation', async () => {
    const harness = makeHarness();
    await harness.navigate('#/redline?from=2026-01-01&to=2026-06-01&citation=4.130&title=48');
    const before = harness.calls.filter((url) => url.includes('/api/v1/redline')).length;

    harness.element('redline-from').value = '2026-01-01';
    harness.element('redline-to').value = '2026-06-01';
    harness.element('redline-citation').value = '52.219-9';
    harness.element('redline-form').dispatch('submit', { preventDefault: () => undefined });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const calls = harness.calls.filter((url) => url.includes('/api/v1/redline'));
    expect(calls.length).toBeGreaterThan(before);
    expect(calls[calls.length - 1] ?? '').toContain('title=48');
  });
});
