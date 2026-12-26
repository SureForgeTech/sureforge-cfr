import { InMemoryTransport } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { failureMessage } from '../src/cli.js';
import { diffIssues } from '../src/core/diff.js';
import { EcfrApi } from '../src/core/ecfr.js';
import { historicalSection } from '../src/core/historical.js';
import { HttpClient, HttpError, noAnswerMessage, type FetchLike } from '../src/core/http-client.js';
import { redlineSection } from '../src/core/redline.js';
import { CFRService } from '../src/core/service.js';
import { buildMcpServer } from '../src/mcp/server.js';
import { createHttpServer } from '../src/titan/http-server.js';
import { createTestLogger, openTempStore } from './helpers.js';

/**
 * What a reader is told, and how soon, when eCFR gives no answer.
 *
 * The network is a stub and the clock is stubbed with it, so a "ten-second"
 * connect failure costs the suite nothing and the waits can be asserted.
 */

const FROM = '2026-01-01';
const TO = '2026-06-01';
const FULL_PATH = `/api/versioner/v1/full/${FROM}/title-38.xml`;
const RENDERER_PATH = `/api/renderer/v1/content/enhanced/${FROM}/title-38`;

/** What the section renderer sends for 38 CFR 4.125. */
const RENDERED =
  `<div class="section"><h4 data-hierarchy-metadata='{"citation":"38 CFR 4.125",` +
  `"path":"title:38/chapter:I/part:4/section:4.125"}'>§ 4.125 Heading.</h4>` +
  '<p>Rendered text.</p></div>';

let clockMs = 0;

beforeEach(() => {
  clockMs = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => clockMs);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Fails like a socket that cannot connect, after `ms` on the stubbed clock. */
function refusedAfter(ms: number, calls: string[] = []): FetchLike {
  return async (input) => {
    calls.push(new URL(String(input)).pathname);
    clockMs += ms;
    throw new TypeError('fetch failed');
  };
}

/** An answer that starts, sends something, and then fails. */
function brokenBody(cause: unknown): ReadableStream {
  let sent = false;
  return new ReadableStream({
    pull(controller) {
      if (sent) controller.error(cause);
      else controller.enqueue(new TextEncoder().encode('<ECFR>'));
      sent = true;
    },
  });
}

/** The real client and its default retry policy; only fetch and sleep are stubs. */
function clientFor(fetchFn: FetchLike): HttpClient {
  return new HttpClient({
    fetchFn,
    sleep: async (ms) => {
      clockMs += ms;
    },
  });
}

function depsFor(fetchFn: FetchLike) {
  return { ecfr: new EcfrApi(clientFor(fetchFn)), logger: createTestLogger() };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected the promise to reject');
    },
    (error: unknown) => error,
  );
}

describe('the wait for an eCFR that does not answer', () => {
  it('ends after one slow failure for both dates of a comparison', async () => {
    const calls: string[] = [];
    const error = await rejection(diffIssues(depsFor(refusedAfter(10_000, calls)), FROM, TO, 38));
    expect(error).toMatchObject({ kind: 'transport' });
    expect(calls).toHaveLength(2);
  });

  it('is at most 23 seconds for a section: 15 for the document, 8 for the renderer', async () => {
    const calls: string[] = [];
    let limitMs = 0;
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      limitMs = ms;
      return new AbortController().signal;
    });
    const started = clockMs;
    const error = await rejection(
      historicalSection(
        depsFor(async (input) => {
          calls.push(new URL(String(input)).pathname);
          clockMs += limitMs;
          throw new DOMException('timed out', 'TimeoutError');
        }),
        FROM,
        '38 CFR 4.125',
      ),
    );
    expect(error).toMatchObject({ name: 'HttpError', kind: 'timeout' });
    expect(calls).toEqual([FULL_PATH, RENDERER_PATH]);
    expect(clockMs - started).toBe(23_000);
  });

  it('is one attempt at each address when the connection fails slowly', async () => {
    const calls: string[] = [];
    const error = await rejection(
      historicalSection(depsFor(refusedAfter(10_000, calls)), FROM, '38 CFR 4.125'),
    );
    expect(error).toMatchObject({ name: 'HttpError', kind: 'transport' });
    expect(calls).toEqual([FULL_PATH, RENDERER_PATH]);
  });

  it('still retries a quick failure, so a blip does not fail the read', async () => {
    const calls: string[] = [];
    const error = await rejection(
      redlineSection(depsFor(refusedAfter(5, calls)), FROM, TO, '38 CFR 4.125'),
    );
    expect(error).toMatchObject({ kind: 'transport' });
    // Two dates: three attempts at each document, then one renderer request.
    expect(calls.filter((path) => path.includes('/full/'))).toHaveLength(6);
    expect(calls).toHaveLength(8);
  });

  it('gives a retry only what is left of the budget', async () => {
    const limits: number[] = [];
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      limits.push(ms);
      return new AbortController().signal;
    });
    await rejection(
      clientFor(refusedAfter(3_000)).getText(new URL('https://example.test/x'), {
        noAnswerBudgetMs: 15_000,
      }),
    );
    expect(limits).toEqual([15_000, 11_750]);
  });

  it('keeps every retry and the full timeout for an answered 503', async () => {
    let calls = 0;
    const client = clientFor(async () => {
      calls += 1;
      clockMs += 9_000;
      return new Response('down', { status: 503 });
    });
    const error = await rejection(
      client.getText(new URL('https://example.test/x'), { noAnswerBudgetMs: 15_000 }),
    );
    expect(error).toMatchObject({ status: 503, kind: 'status' });
    expect(calls).toBe(3);
  });

  it('keeps every retry for the index sync, which nobody waits on', async () => {
    const calls: string[] = [];
    await rejection(depsFor(refusedAfter(10_000, calls)).ecfr.getFullTitleXml(FROM, 38));
    expect(calls).toHaveLength(3);
  });

  it('falls back to the section renderer when the large document only timed out', async () => {
    const calls: string[] = [];
    const error = await rejection(
      historicalSection(
        depsFor(async (input) => {
          const { pathname } = new URL(String(input));
          calls.push(pathname);
          if (!pathname.includes('/full/')) return new Response('missing', { status: 404 });
          clockMs += 15_000;
          throw new DOMException('timed out', 'TimeoutError');
        }),
        FROM,
        '38 CFR 4.125',
      ),
    );
    expect(calls).toHaveLength(2);
    expect(error).toMatchObject({ code: 'not_found' });
  });

  it.each([
    ['before it answers', () => Promise.reject(new TypeError('fetch failed'))],
    ['part way through', async () => new Response(brokenBody(new TypeError('terminated')))],
  ])('still reads a section when the large document is reset %s', async (_when, reset) => {
    const calls: string[] = [];
    const section = await historicalSection(
      depsFor(async (input) => {
        const { pathname } = new URL(String(input));
        calls.push(pathname);
        return pathname === FULL_PATH ? reset() : new Response(RENDERED);
      }),
      FROM,
      '38 CFR 4.125',
    );
    expect(section).toMatchObject({ citation: '4.125', text: 'Rendered text.' });
    expect(calls).toEqual([FULL_PATH, FULL_PATH, FULL_PATH, RENDERER_PATH]);
  });

  it.each([
    [new DOMException('timed out', 'TimeoutError'), 'timeout'],
    [new TypeError('terminated'), 'interrupted'],
  ])('names a body that stopped part way: %s', async (cause, kind) => {
    const fetchFn = async () => new Response(brokenBody(cause));
    const client = new HttpClient({ fetchFn, retries: 0 });
    const error = await rejection(client.getText(new URL('https://example.test/x')));
    expect(error).toMatchObject({ name: 'HttpError', kind });
  });
});

describe('what the reader is told when eCFR gives no answer', () => {
  const unreachable = new HttpError('request failed for /api/x: fetch failed', '/api/x');
  const late = new HttpError(
    'request failed for /api/x: timed out',
    '/api/x',
    undefined,
    'timeout',
  );
  const cutOff = new HttpError(
    'request failed for /api/x: terminated',
    '/api/x',
    undefined,
    'interrupted',
  );

  it('separates "not reached", "not in time" and "cut off", and leaves an answer alone', () => {
    expect(noAnswerMessage(unreachable)).toContain('eCFR could not be reached');
    expect(noAnswerMessage(late)).toContain('eCFR did not answer in time');
    expect(noAnswerMessage(cutOff)).toContain('eCFR began to answer, but the connection broke');
    expect(noAnswerMessage(cutOff)).not.toContain('could not be reached');
    expect(noAnswerMessage(new HttpError('HTTP 503 for /api/x', '/api/x', 503))).toBeNull();
    expect(noAnswerMessage(new HttpError('bad', '/api/x', 200, 'parse'))).toBeNull();
    expect(noAnswerMessage(new Error('fetch failed'))).toBeNull();
  });

  it('says it on the command line', () => {
    expect(failureMessage(unreachable)).toBe(
      'eCFR could not be reached — Check your network connection and try again.',
    );
    expect(failureMessage(late)).toBe(
      'eCFR did not answer in time — Check your network connection and try again.',
    );
    expect(failureMessage(cutOff)).toBe(
      'eCFR began to answer, but the connection broke — ' +
        'Check your network connection and try again.',
    );
  });

  it.each([
    `/api/v1/diff?from=${FROM}&to=${TO}&title=38`,
    `/api/v1/redline?from=${FROM}&to=${TO}&citation=4.125&title=38`,
  ])('answers 504 upstream_unreachable: %s', async (path) => {
    const temp = openTempStore();
    const { ecfr, logger } = depsFor(refusedAfter(5));
    const server = createHttpServer(new CFRService(temp.store, 7, ecfr, logger), logger);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${port}${path}`);
      expect(response.status).toBe(504);
      expect(response.headers.get('cache-control')).toBeNull();
      expect(await response.json()).toEqual({
        error: 'upstream_unreachable',
        message: noAnswerMessage(unreachable),
      });
      // The raw detail is for the operator, not for the client.
      const logged = logger.records.find((record) => record.message === 'eCFR gave no answer');
      expect(String(logged?.fields?.['message'])).toContain('fetch failed');
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      temp.cleanup();
    }
  });

  it.each([
    ['get_section_at', { at_date: FROM, citation: '38 CFR 4.125' }],
    ['diff_issues', { from_date: FROM, to_date: TO, title: 38 }],
    ['redline', { from_date: FROM, to_date: TO, citation: '38 CFR 4.125' }],
  ])('says it from the MCP tool %s', async (name, args) => {
    const temp = openTempStore();
    const { ecfr, logger } = depsFor(refusedAfter(5));
    const server = buildMcpServer(new CFRService(temp.store, 7), logger, { ecfr });
    const client = new Client({ name: 'offline-probe', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([
        { type: 'text', text: `Error: ${noAnswerMessage(unreachable)}` },
      ]);
    } finally {
      await client.close();
      await server.close();
      temp.cleanup();
    }
  });
});
