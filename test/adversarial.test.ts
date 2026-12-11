/**
 * Adversarial property tests: seeded, deterministic, and fast enough for
 * the gate. They pin the FAILURE CLASSES the release must never see — a
 * raw exception escaping a parser, a query builder that can throw on
 * hostile input, a config that dies with a non-ConfigError, or an HTTP
 * request that crashes the handler — by hammering each surface with
 * seeded mutations and asserting the only errors ever raised are the
 * domain's own.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { XmlFormatError, parseTitleXml } from '../src/core/xml.js';
import { normalizeCitation, normalizeTitledCitation } from '../src/core/citations.js';
import { queryTerms, ftsParts } from '../src/core/query.js';
import { CFRService } from '../src/core/service.js';
import { ServiceError } from '../src/core/errors.js';
import { loadConfig } from '../src/config.js';
import { createHttpServer } from '../src/titan/http-server.js';
import { createTestLogger, makeSection, openTempStore } from './helpers.js';
import http from 'node:http';
import net from 'node:net';
import type { HttpServerOptions } from '../src/titan/http-server.js';

/** Deterministic PRNG — a failing case is always reproducible from its seed. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const VALID_DOCUMENT = `<?xml version="1.0" encoding="UTF-8"?>
<ECFR>
<DIV1 N="38" TYPE="TITLE"><HEAD>Title 38</HEAD>
<DIV3 N="I" TYPE="CHAPTER"><HEAD>Chapter I</HEAD>
<DIV5 N="4" TYPE="PART"><HEAD>Part 4</HEAD>
<DIV8 N="4.1" TYPE="SECTION"><HEAD>§ 4.1 One.</HEAD><P>Body about widgets.</P></DIV8>
<DIV9 N="Appendix A to Part 4" TYPE="APPENDIX"><HEAD>Appendix A to Part 4—Table</HEAD><P>Appendix text.</P></DIV9>
</DIV5>
</DIV3>
</DIV1>
</ECFR>`;

function mutate(input: string, rand: () => number): string {
  const pos = Math.floor(rand() * input.length);
  const choice = Math.floor(rand() * 5);
  if (choice === 0) return input.slice(0, pos) + input.slice(pos + 1);
  if (choice === 1) return input.slice(0, pos) + '<' + input.slice(pos);
  if (choice === 2) {
    const len = Math.min(1 + Math.floor(rand() * 40), input.length - pos);
    return input.slice(0, pos) + input.slice(pos + len);
  }
  if (choice === 3) return input.slice(0, pos) + '\u0000' + input.slice(pos);
  return input.slice(0, pos) + String.fromCharCode(32 + Math.floor(rand() * 95)) + input.slice(pos);
}

describe('the xml parser under adversarial input', () => {
  it('accepts or raises XmlFormatError on 400 seeded mutations — never anything else', () => {
    const rand = mulberry32(0xc0ffee);
    for (let i = 0; i < 400; i += 1) {
      const mutated = mutate(VALID_DOCUMENT, rand);
      try {
        parseTitleXml(mutated);
      } catch (error) {
        expect(error, `mutation ${i}`).toBeInstanceOf(XmlFormatError);
      }
    }
  });

  it.each([
    ['truncated', '<ECFR><DIV1 N="38" TYPE="TITLE"><HEAD>T</HEAD><DIV3'],
    ['doctype', '<!DOCTYPE x [<!ENTITY a SYSTEM "file:///etc/passwd">]><ECFR/>'],
  ])('rejects %s with XmlFormatError', (_name, document) => {
    expect(() => parseTitleXml(document)).toThrow(XmlFormatError);
  });

  // The remaining shapes are ACCEPTED today (zero sections, no throw).
  // What is pinned is the contract: parse or XmlFormatError, never a raw
  // error, never a crash. The DOCTYPE gate itself is pinned separately by
  // test/xml.test.ts — the seeded fuzz's role is the error-class
  // backstop, not branch coverage (a seeded draw will practically never
  // spell a specific word).
  it.each([
    ['unbalanced', '<ECFR><DIV1 N="38"><DIV1 N="1"></ECFR>'],
    ['control bytes', `<ECFR><DIV1 N="38"><HEAD>\u0001\u0002\u0007</HEAD></DIV1></ECFR>`],
    ['binary junk', `<ECFR>\uFFFE\uD800\uDFFF</ECFR>`],
    [
      'script payload',
      '<ECFR><DIV1 N="38"><DIV8 N="4.1"><P><script>alert(1)</script></P></DIV8></DIV1></ECFR>',
    ],
  ])('never throws anything but XmlFormatError on %s', (_name, document) => {
    try {
      parseTitleXml(document);
    } catch (error) {
      expect(error).toBeInstanceOf(XmlFormatError);
    }
  });
});

describe('the citation grammar under adversarial input', () => {
  it('never throws and never returns a malformed citation on 500 seeded strings', () => {
    const alphabet =
      ' abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.()[]{}§"\';\\-*^~`/\\,|<>=+_?!%$#@\u0000\u200b\uFFFD';
    const rand = mulberry32(0xc17a710);
    for (let i = 0; i < 500; i += 1) {
      const length = Math.floor(rand() * 140);
      let input = '';
      for (let c = 0; c < length; c += 1) {
        input += alphabet[Math.floor(rand() * alphabet.length)];
      }
      for (const parse of [normalizeCitation, normalizeTitledCitation]) {
        const result = parse(input);
        if (result !== null) {
          expect(result.kind === 'section' || result.kind === 'appendix').toBe(true);
          expect(typeof result.citation).toBe('string');
          expect(result.citation.length).toBeGreaterThan(0);
          expect(result.citation.length).toBeLessThanOrEqual(120);
        }
      }
    }
  });

  it('the grammar refuses hostile titled forms', () => {
    expect(normalizeTitledCitation('1e2 CFR 4.125')).toBeNull();
    expect(normalizeTitledCitation('99 CFR 4.125')).toBeNull();
    expect(normalizeTitledCitation('38 CFR 4.125" OR "1"="1')).toBeNull();
    expect(normalizeCitation('38 C.F.R. \u00a7 4.125\u0000')).toBeNull();
  });
});

describe('search under adversarial input', () => {
  const temp = openTempStore({
    sections: [makeSection({ citation: '4.1', text: 'Body about widgets and appeals.' })],
  });
  const service = new CFRService(temp.store, 7);

  afterAll(() => {
    temp.cleanup();
  });

  it('labels a digit-leading appendix by the ROW kind, not the lexical guess', () => {
    // kindForCitation guesses section for anything starting with a digit;
    // the row's kind is the authority (review finding F2). A stored
    // appendix whose citation starts with a digit pins the divergence.
    const temp2 = openTempStore({
      sections: [
        makeSection({
          citation: '1-2 Special Appendix',
          kind: 'appendix',
          text: 'A digit-leading appendix.',
        }),
      ],
    });
    try {
      const svc = new CFRService(temp2.store, 7);
      const hit = svc.search({ query: 'digit-leading', page: 1, perPage: 10 }).hits[0];
      expect(hit?.citation).toBe('1-2 Special Appendix');
      // Title 38 appendices keep their bare published form; the lexical
      // guess would have produced "38 C.F.R. § 1-2 Special Appendix".
      expect(hit?.citationDisplay).toBe('1-2 Special Appendix');
      expect(hit?.citationDisplay).not.toContain('§');
    } finally {
      temp2.cleanup();
    }
  });

  it('answers with a response or ServiceError on 300 seeded queries — never a raw error', () => {
    const alphabet = ' abcdefghijklmnopqrstuvwxyz0123456789.()"\';\\-*^~`/\\,|<>=+_?';
    const rand = mulberry32(0x5eac7);
    for (let i = 0; i < 300; i += 1) {
      const length = Math.floor(rand() * 60);
      let query = '';
      for (let c = 0; c < length; c += 1) {
        query += alphabet[Math.floor(rand() * alphabet.length)];
      }
      try {
        const result = service.search({ query, page: 1, perPage: 10 });
        expect(Array.isArray(result.hits)).toBe(true);
        for (const hit of result.hits) {
          expect(hit.citation).toBeTruthy();
          expect(typeof hit.title).toBe('number');
        }
      } catch (error) {
        expect(error, `query ${JSON.stringify(query)}`).toBeInstanceOf(ServiceError);
      }
    }
  });

  it('answers or refuses with ServiceError on the classic injection shapes', () => {
    for (const query of [
      '" OR 1=1 --',
      "a' OR 'a'='a",
      '* NEAR(a b) AND NOT x',
      '\u0000\u0000\u0000',
      '1'.repeat(10_000),
    ]) {
      try {
        const result = service.search({ query, page: 1, perPage: 10 });
        expect(Array.isArray(result.hits)).toBe(true);
      } catch (error) {
        // The 10 000-character query hits the frozen 200-char contract.
        expect(error).toBeInstanceOf(ServiceError);
      }
    }
  });
});

describe('the FTS query builder', () => {
  it('emits only quoted alphanumeric tokens on 300 seeded inputs', () => {
    const alphabet = ' abcdefghijklmnopqrstuvwxyz0123456789.()"\';\\-*^~`/\\,|<>=+_?';
    const rand = mulberry32(0xf757);
    for (let i = 0; i < 300; i += 1) {
      const length = Math.floor(rand() * 40);
      let raw = '';
      for (let c = 0; c < length; c += 1) {
        raw += alphabet[Math.floor(rand() * alphabet.length)];
      }
      const parts = ftsParts(queryTerms(raw));
      for (const part of parts) {
        // Strip the quoted-token layer: what remains must hold no
        // FTS/SQL metacharacter — every operator token is quoted.
        const bare = part.replace(/"[^"]*"/g, '');
        // Every operator token is quoted; only FTS5 prefix stars may sit
        // outside the quotes.
        expect(bare).toMatch(/^[\s*]*$/);
      }
    }
  });
});

describe('the HTTP request handler under adversarial input', () => {
  /**
   * The status reported when the handler never ends the response.
   *
   * Not a real HTTP status, so it can never satisfy
   * `expect(status).toBe(expected)`. The deadline used to resolve with
   * `res.statusCode`, which is **200** on a response that never ended — so
   * the header-bomb and oversized-header cases, which expect 200, would
   * have passed while the handler hung. Answering for a hung handler is
   * how a security case silently stops guarding.
   */
  const NO_RESPONSE = -1;

  /**
   * Resolve with the status the handler actually wrote, or
   * {@link NO_RESPONSE} after `timeoutMs`.
   *
   * A socket-less ServerResponse never emits `finish` — the writes stay
   * buffered until a socket exists — so this polls `writableEnded`, which
   * `end()` sets the moment the handler calls it. A handler that never
   * answers is left to the caller's timeout rather than answered for here.
   */
  function responseStatus(res: http.ServerResponse, timeoutMs: number): Promise<number> {
    return new Promise((resolve) => {
      const deadline = Date.now() + timeoutMs;
      const poll = (): void => {
        if (res.writableEnded) return resolve(res.statusCode);
        if (Date.now() > deadline) return resolve(NO_RESPONSE);
        setTimeout(poll, 5);
      };
      poll();
    });
  }

  function requestStatus(
    options: HttpServerOptions,
    url: string,
    headers: http.IncomingHttpHeaders,
  ): Promise<number> {
    return new Promise((resolve) => {
      const temp = openTempStore();
      const server = createHttpServer(new CFRService(temp.store, 7), createTestLogger(), options);
      const socket = new net.Socket();
      Object.defineProperty(socket, 'remoteAddress', { value: '203.0.113.7' });
      const req = new http.IncomingMessage(socket);
      req.method = 'GET';
      req.url = url;
      req.headers = headers;
      const res = new http.ServerResponse(req);
      server.emit('request', req, res);
      void responseStatus(res, 1_000).then((status) => {
        temp.cleanup();
        resolve(status);
      });
    });
  }

  it('reports NO_RESPONSE for a handler that never answers, instead of 200', async () => {
    // The regression this pins: a response that never ends has
    // `statusCode === 200`, so a deadline that resolved with it made every
    // 200-expecting adversarial case pass without the handler replying.
    const res = new http.ServerResponse(new http.IncomingMessage(new net.Socket()));
    await expect(responseStatus(res, 50)).resolves.toBe(NO_RESPONSE);
    expect(res.writableEnded).toBe(false);
  });

  it('reports the status the handler actually wrote', async () => {
    const res = new http.ServerResponse(new http.IncomingMessage(new net.Socket()));
    const pending = responseStatus(res, 1_000);
    res.statusCode = 404;
    res.end();
    await expect(pending).resolves.toBe(404);
  });

  it.each([
    ['garbage request line', 'GARBAGE\r\n', {}, 404],
    ['bad percent-encoding', '/api/v1/sections/%zz%', {}, 400],
    ['null byte in path', '/api/v1/sections/4.1\u0000x', { host: 'cfr.example.org' }, 400],
    ['absolute-form URL', 'http://evil.example/api/v1/health', { host: 'cfr.example.org' }, 404],
    ['5000-char path', `/${'a'.repeat(5000)}`, {}, 414],
    ['hostile host', '/health', { host: 'evil.example' }, 421],
    [
      'cross-site fetch',
      '/health',
      { host: 'cfr.example.org', 'sec-fetch-site': 'cross-site' },
      403,
    ],
    // The two header cases answer 200 at the HANDLER layer: a synthetic
    // IncomingMessage bypasses the real listener's socket-level
    // maxHeaderSize (16 KB), which rejects them with 431 before any
    // handler runs in production.
    [
      'header bomb',
      '/health',
      Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`x-h${i}`, 'v'.repeat(100)])),
      200,
    ],
    ['oversized header', '/health', { 'x-big': 'b'.repeat(200_000) }, 200],
  ])(
    'answers with a bounded status instead of crashing: %s',
    async (_name, url, headers, expected) => {
      const status = await requestStatus(
        { localOnly: true, allowedHosts: ['cfr.example.org'] },
        url,
        headers,
      );
      expect(status).toBe(expected);
    },
  );

  it('keeps a sane request answering after the hostile ones', async () => {
    await requestStatus({ localOnly: true }, '/api/v1/sections/%zz%', {});
    const status = await requestStatus({ localOnly: true }, '/health', {});
    expect(status).toBe(200);
  });
});

describe('config parsing under adversarial input', () => {
  const knobs = [
    'CFR_INDEX_PATH',
    'CFR_TITLES',
    'CFR_PORT',
    'CFR_MAX_AGE_DAYS',
    'CFR_REFRESH_HOURS',
    'CFR_LOG_LEVEL',
    'CFR_HOST',
    'CFR_ALLOWED_HOSTS',
    'CFR_TRUSTED_PROXIES',
    'CFR_AUTO_SYNC',
    'CFR_ALLOW_REMOTE',
  ];

  it('fails only with ConfigError on 300 seeded environments', () => {
    const alphabet = '0123456789,abcdefghijklmnopqrstuvwxyz .:_-';
    const rand = mulberry32(0xcf9);
    for (let i = 0; i < 300; i += 1) {
      const env: NodeJS.ProcessEnv = {};
      for (const knob of knobs) {
        if (rand() < 0.6) {
          let value = '';
          const length = Math.floor(rand() * 20);
          for (let c = 0; c < length; c += 1) {
            value += alphabet[Math.floor(rand() * alphabet.length)];
          }
          env[knob] = value;
        }
      }
      try {
        loadConfig(env);
      } catch (error) {
        expect(error, `env ${JSON.stringify(env)}`).toBeInstanceOf(Error);
        expect((error as Error).name).toBe('ConfigError');
      }
    }
  });
});
