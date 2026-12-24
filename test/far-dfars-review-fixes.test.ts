/**
 * The review fixes for issue #437 (round 3).
 *
 * The independent review of the FAR/DFARS reader found one P1 and six P2
 * findings. This suite pins the fixes for the ones that changed behaviour:
 *
 *  - the SEARCH now reports a refusal (`FAR 252.204-7012`) instead of
 *    answering with keyword noise and a staleness notice only;
 *  - a zero-padded PART (`FAR Part 015`) names the same part as `FAR Part
 *    15` everywhere — the parse, the search scope, the citation check and
 *    the part read;
 *  - the SCAN refuses a supplement it does not support (`GSAR 52.212-5`) by
 *    name, the way the read path does, instead of dropping it silently;
 *  - the point-in-time commands report the REFUSAL, not a request for a
 *    title the citation already names;
 *  - a verified PART reads as a part (`48 CFR part 15`), not as a section;
 *  - the web redline form does not attach a route title to a citation that
 *    carries its own authority (`FAR 52.204-21`).
 *
 * Every fixture is made up: no real clause text, no real company.
 */
import { runInNewContext } from 'node:vm';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import { formatCiteCheckReport } from '../src/commands/cite-check.js';
import { runHistoricalCommand } from '../src/commands/historical.js';
import { runRedlineCommand } from '../src/commands/redline.js';
import {
  agencyRefusal,
  normalizeTitledCitation,
  parseAgencyCitation,
} from '../src/core/citations.js';
import { verifyCitationsInStore } from '../src/core/cite-check.js';
import { CFRService } from '../src/core/service.js';
import { buildMcpServer } from '../src/mcp/server.js';
import { UI_JS } from '../src/titan/ui.js';
import { createTestLogger, makeSection, openTempStore } from './helpers.js';

/**
 * The Title 48 slice the suite reads: one FAR clause, one DFARS clause and
 * a part-15 provision.
 */
const temp = openTempStore({
  issueDate: '2026-04-01',
  sections: [
    makeSection({
      title: 48,
      citation: '52.204-21',
      chapter: 'I',
      part: '52',
      subpart: null,
      path: '/title:48/chapter:I/part:52',
      heading: 'Basic safeguarding of covered contract information and cyber incident reporting.',
      text: 'A contractor shall provide the information the FAR clause names.',
    }),
    makeSection({
      title: 48,
      citation: '252.204-7012',
      chapter: 'II',
      part: '252',
      subpart: null,
      path: '/title:48/chapter:II/part:252',
      heading: 'Safeguarding covered defense information and cyber incident reporting.',
      text: 'A DFARS clause about covered defense information.',
    }),
    makeSection({
      title: 48,
      citation: '15.101',
      chapter: 'I',
      part: '15',
      subpart: null,
      path: '/title:48/chapter:I/part:15',
      heading: 'Solicitation, award and execution.',
      text: 'A provision of FAR part 15 about solicitation and award.',
    }),
  ],
});

const service = new CFRService(temp.store, 7);

afterAll(() => {
  temp.cleanup();
});

describe('the search reports a refusal (P1-1)', () => {
  it('says why the query does not resolve, beside the staleness notice', () => {
    const result = service.search({ query: 'FAR 252.204-7012' });
    // The refusal is the parser's own message, in the same channel as every
    // other thing the reader must know.
    expect(result.notice ?? '').toContain('does not resolve');
    expect(result.notice ?? '').toContain('chapter 2');
    // The keyword search still runs: a search must not crash on a query that
    // carries citation text, and the reader still gets the hits.
    expect(result.hits.length).toBeGreaterThan(0);
    expect(result.hits.every((hit) => hit.direct === false)).toBe(true);
  });

  it('says nothing about a form that resolves', () => {
    const result = service.search({ query: 'FAR 52.204-21' });
    expect(result.notice ?? '').not.toContain('does not resolve');
    expect(result.hits[0]).toMatchObject({ citation: '52.204-21', title: 48, direct: true });
  });

  it('says nothing about a query with trailing words after the citation shape', () => {
    // The query is not an exact citation shape, so it stays what it always
    // was: a keyword query, with no refusal to report.
    const result = service.search({ query: 'FAR 252.204-7012 procurement procedures' });
    expect(result.notice ?? '').not.toContain('does not resolve');
    expect(result.hits.length).toBeGreaterThan(0);
    expect(result.hits.every((hit) => hit.direct === false)).toBe(true);
  });

  it('reports the refusal from the command line too', async () => {
    let stdout = '';
    const code = await main(['search', 'FAR 252.204-7012'], {
      env: { CFR_INDEX_PATH: temp.indexPath, CFR_AUTO_SYNC: '0' },
      out: (chunk) => {
        stdout += chunk;
      },
      err: () => {},
    });
    expect(code).toBe(0);
    expect(stdout).toContain('does not resolve');
    expect(stdout).toContain('chapter 2');
  });
});

describe('a zero-padded part names the same part (P2-1)', () => {
  it('parses `FAR Part 015` exactly like `FAR Part 15`', () => {
    expect(normalizeTitledCitation('FAR Part 015')).toEqual(normalizeTitledCitation('FAR Part 15'));
    expect(normalizeTitledCitation('FAR Part 015')).toEqual({
      kind: 'part',
      citation: '15',
      title: 48,
    });
  });

  it('scopes the search to that part, exactly like the unpadded form', () => {
    const padded = service.search({ query: 'FAR Part 015' });
    const plain = service.search({ query: 'FAR Part 15' });
    expect(padded.hits.map((hit) => `${hit.title}:${hit.citation}`)).toEqual(
      plain.hits.map((hit) => `${hit.title}:${hit.citation}`),
    );
    expect(padded.hits.map((hit) => `${hit.title}:${hit.citation}`)).toEqual(['48:15.101']);
  });

  it('verifies it against the index, exactly like the unpadded form', () => {
    const padded = verifyCitationsInStore(temp.store, 'Read FAR Part 015.');
    const plain = verifyCitationsInStore(temp.store, 'Read FAR Part 15.');
    expect(padded.citations[0]?.status).toBe('verified');
    expect(padded.citations[0]?.citation).toBe('15');
    expect(padded.citations[0]?.sourceUrl).toBe(plain.citations[0]?.sourceUrl);
    // The raw form still says how the text wrote it.
    expect(padded.citations[0]?.raw).toBe('FAR Part 015');
  });

  it('reads the part, not a section', () => {
    const agency = parseAgencyCitation('FAR Part 015');
    expect(agency?.ok).toBe(true);
    // The union is discriminated on `ok`: narrow before reading the fields.
    if (agency === null || !agency.ok) throw new Error('expected a resolved agency citation');
    expect(agency.kind).toBe('part');
    expect(agency.citation).toBe('15');
  });
});

describe('the scan refuses a supplement it does not support (P2-3)', () => {
  it('reports the refusal, and never a citation for it', () => {
    const report = verifyCitationsInStore(temp.store, 'Comply with GSAR 52.212-5.');
    expect(report.citations).toEqual([]);
    expect(report.warnings).toHaveLength(1);
    expect(report.warnings?.[0]?.raw).toBe('GSAR 52.212-5');
    expect(report.warnings?.[0]?.message).toContain('not a supported agency supplement');
    expect(report.warnings?.[0]?.message).toContain('FAR');
    expect(report.warnings?.[0]?.message).toContain('DFARS');
    // The summary keeps its shape: a refusal is not a citation.
    expect(report.summary).toEqual({
      total: 0,
      verified: 0,
      missing: 0,
      unindexedTitle: 0,
      ambiguous: 0,
      truncated: false,
    });
  });

  it('reports the refusal of a part form too', () => {
    const report = verifyCitationsInStore(temp.store, 'Comply with GSAR Part 52.');
    expect(report.citations).toEqual([]);
    expect(report.warnings).toHaveLength(1);
    expect(report.warnings?.[0]?.raw).toBe('GSAR Part 52');
    expect(report.warnings?.[0]?.message).toContain('not a supported agency supplement');
  });

  it('fails the command line scan on it, the way it fails on a mismatch', async () => {
    let stdout = '';
    const code = await main(['cite-check', '--text', 'Comply with GSAR 52.212-5.'], {
      env: { CFR_INDEX_PATH: temp.indexPath, CFR_AUTO_SYNC: '0' },
      out: (chunk) => {
        stdout += chunk;
      },
      err: () => {},
    });
    expect(code).toBe(1);
    expect(stdout).toContain('GSAR 52.212-5');
    expect(stdout).toContain('not a supported agency supplement');
  });

  it('leaves the citation shapes it does support alone', () => {
    const report = verifyCitationsInStore(
      temp.store,
      'Offerors shall comply with FAR 52.204-21 and see 38 CFR 4.130.',
    );
    expect(report.warnings).toBeUndefined();
    expect(report.summary.total).toBe(2);
  });

  it('does not mistake prose for a supplement name', () => {
    // An ordinary word in front of a number is prose, not a supplement, and
    // a scan that reported it would make every contract fail its own scan.
    const report = verifyCitationsInStore(temp.store, 'Note 3.2 shall apply to this order.');
    expect(report.warnings).toBeUndefined();
  });

  it('carries the refusal in both MCP channels', async () => {
    const server = buildMcpServer(new CFRService(temp.store, 7), createTestLogger());
    const client = new Client({ name: 'far-dfars-review-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const refused = (await client.callTool({
        name: 'verify_citations',
        arguments: { text: 'Comply with GSAR 52.212-5.' },
      })) as { structuredContent?: Record<string, unknown>; content: Array<{ text?: string }> };
      const warnings = refused.structuredContent?.['warnings'] as Array<Record<string, unknown>>;
      expect(warnings).toHaveLength(1);
      expect(warnings[0]?.['raw']).toBe('GSAR 52.212-5');
      // Both channels carry the same information.
      expect(refused.content[0]?.text).toContain('GSAR 52.212-5');
      expect(refused.content[0]?.text).toContain('warnings:');
    } finally {
      await client.close();
      await server.close();
    }
  });
});

describe('the point-in-time commands report the refusal (P2-4)', () => {
  it('refuses a mismatched prefix with the reason, not a request for a title', async () => {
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
      runRedlineCommand(createTestLogger(), '2024-03-10', '2024-06-10', 'FAR 252.204-7012'),
    ).rejects.not.toThrow(/include the title/);
  });

  it('refuses a supplement it does not support, by name', async () => {
    await expect(
      runHistoricalCommand(createTestLogger(), '2024-03-10', 'GSAR 52.212-5'),
    ).rejects.toThrow(/not a supported agency supplement/);
    await expect(
      runRedlineCommand(createTestLogger(), '2024-03-10', '2024-06-10', 'GSAR 52.212-5'),
    ).rejects.toThrow(/not a supported agency supplement/);
  });

  it('leaves a form that resolves to the title it names', () => {
    // The refusal branch does not fire for a correct form: the citation
    // still settles its own title.
    expect(agencyRefusal('FAR 52.204-21')).toBeNull();
    expect(normalizeTitledCitation('FAR 52.204-21')?.title).toBe(48);
  });
});

describe('a verified part reads as a part (P2-5)', () => {
  it('prints the part as a part', () => {
    const report = verifyCitationsInStore(temp.store, 'Read FAR Part 15.');
    const formatted = formatCiteCheckReport(report);
    expect(formatted).toContain('[OK] 48 CFR part 15');
    expect(formatted).not.toContain('[OK] 48 CFR 15');
  });

  it('leaves a verified section exactly as it was', () => {
    const report = verifyCitationsInStore(temp.store, 'Comply with FAR 52.204-21.');
    const formatted = formatCiteCheckReport(report);
    expect(formatted).toContain('[OK] 48 CFR 52.204-21');
  });
});

describe('the web redline form (P2-6)', () => {
  /** A minimal DOM node: the surface the served script actually uses. */
  class StubNode {
    nodeType = 1;
    tagName: string;
    id = '';
    className = '';
    hidden = false;
    value = '';
    type = '';
    href = '';
    textContent = '';
    childNodes: StubNode[] = [];
    private handlers = new Map<string, Array<(event: unknown) => void>>();

    constructor(tagName: string) {
      this.tagName = tagName.toUpperCase();
    }

    get options(): StubNode[] {
      return this.childNodes;
    }

    get firstChild(): StubNode | null {
      return this.childNodes[0] ?? null;
    }

    appendChild(node: StubNode): StubNode {
      this.childNodes.push(node);
      return node;
    }

    removeChild(node: StubNode): StubNode {
      this.childNodes = this.childNodes.filter((child) => child !== node);
      return node;
    }

    addEventListener(type: string, handler: (event: unknown) => void): void {
      const list = this.handlers.get(type) ?? [];
      list.push(handler);
      this.handlers.set(type, list);
    }

    /** Fire a listener the way a user gesture would. */
    dispatch(type: string, event: unknown = { preventDefault: () => undefined }): void {
      for (const handler of this.handlers.get(type) ?? []) handler(event);
    }

    setAttribute(name: string, value: string): void {
      if (name === 'href') this.href = value;
      else if (name === 'class') this.className = value;
      else (this as unknown as Record<string, string>)[name] = value;
    }

    removeAttribute(name: string): void {
      delete (this as unknown as Record<string, string>)[name];
    }

    getAttribute(name: string): string | null {
      return (this as unknown as Record<string, string | undefined>)[name] ?? null;
    }

    focus(): void {
      // The browser moves the focus; the harness only needs it not to throw.
    }
  }

  interface UiHarness {
    readonly element: (id: string) => StubNode;
    /** Every URL the script fetched, in order. */
    readonly calls: string[];
    navigate(hash: string): Promise<void>;
  }

  /**
   * Run the SERVED script against a minimal DOM, the way test/ui.test.ts
   * does: the file under test is the string the server sends, and the
   * behaviour it pins is what the browser would do.
   */
  function makeHarness(): UiHarness {
    const elements = new Map<string, StubNode>();
    const calls: string[] = [];
    const hashListeners: Array<() => void> = [];

    const element = (id: string): StubNode => {
      const found = elements.get(id);
      if (found !== undefined) return found;
      const node = new StubNode('div');
      node.id = id;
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

    const bodyFor = (url: string): unknown => {
      if (url.startsWith('/ui-titles.json')) return { titles: [{ title: 38 }, { title: 48 }] };
      if (url.startsWith('/api/v1/redline')) {
        return {
          title: 48,
          citation: '52.204-21',
          status: 'unchanged',
          hunks: [],
          fromIssueDate: '2026-01-01',
          toIssueDate: '2026-06-01',
        };
      }
      return {
        total: 0,
        page: 1,
        matchMode: 'or',
        matchedTerms: [],
        unmatchedTerms: [],
        hits: [],
      };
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
        createElement(tag: string): StubNode {
          return new StubNode(tag);
        },
        createTextNode(text: string): StubNode {
          const node = new StubNode('#text');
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
