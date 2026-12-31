import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import {
  agencyClauseNumber,
  EXTENDED_GRAMMAR,
  normalizeCitation,
  normalizeTitledCitation,
  parseAgencyPart,
} from '../src/core/citations.js';
import { CFRService } from '../src/core/service.js';
import { EXIT } from '../src/exit-codes.js';
import { buildMcpServer } from '../src/mcp/server.js';
import { createHttpServer } from '../src/titan/http-server.js';
import { createTestLogger, makeSection, openTempStore } from './helpers.js';

const FAR_HEADING = 'Basic Safeguarding of Covered Contractor Information Systems.';

const temp = openTempStore({
  sections: [
    makeSection({
      title: 48,
      chapter: 'I',
      part: '52',
      subpart: null,
      citation: '52.204-21',
      path: '/title:48/chapter:I/part:52',
      heading: FAR_HEADING,
    }),
  ],
});

const service = new CFRService(temp.store, 7);

afterAll(() => temp.cleanup());

describe('a chain of paragraph designators', () => {
  it.each([
    ['48 CFR 52.204-21(b)(1)', '52.204-21'],
    ['48 CFR 52.204-21(a)', '52.204-21'],
    ['48 CFR 52.204-21(b)(1)(i)', '52.204-21'],
    ['FAR 52.204-21(b)(1)', '52.204-21'],
    ['FAR clause 52.204-21(b)(1)', '52.204-21'],
    ['DFARS 252.204-7012(b)(2)(ii)', '252.204-7012'],
  ])('reads %s as the Title 48 section %s', (input, citation) => {
    expect(normalizeTitledCitation(input)).toEqual({ kind: 'section', citation, title: 48 });
  });

  it('reads the bare number with the chain too', () => {
    expect(normalizeCitation('52.204-21(b)(1)')).toEqual({
      kind: 'section',
      citation: '52.204-21',
    });
  });

  it('names the clause the whole query is', () => {
    expect(agencyClauseNumber('FAR 52.204-21(b)(1)')).toBe('52.204-21');
    expect(agencyClauseNumber('FAR 52.204-21(b)(1) (NOV 2024)')).toBe('52.204-21');
  });

  it('leaves a word in parentheses as prose', () => {
    // A word is not a designator: the CFR writes `(a)`, `(1)`, `(iv)`.
    for (const word of ['note', 'is', 'mix', 'civil']) {
      const input = 'FAR 52.204-21 (' + word + ')';
      expect(normalizeTitledCitation(input)).toBeNull();
      expect(normalizeTitledCitation(input, EXTENDED_GRAMMAR)).toBeNull();
      expect(agencyClauseNumber(input)).toBeNull();
    }
  });

  it('reads the roman-numeral designators the CFR writes', () => {
    expect(normalizeTitledCitation('FAR 52.204-21(iv)')).toEqual({
      kind: 'section',
      citation: '52.204-21',
      title: 48,
    });
    expect(normalizeTitledCitation('FAR 52.204-21(ii)')).toEqual({
      kind: 'section',
      citation: '52.204-21',
      title: 48,
    });
  });
});

describe('a whole part with a paragraph designator', () => {
  it('names the part', () => {
    expect(parseAgencyPart('FAR Part 15(a)')).toEqual({ title: 48, part: '15' });
    expect(parseAgencyPart('FAR Part 15')).toEqual({ title: 48, part: '15' });
  });

  it('still refuses a part that belongs to another regulation', () => {
    expect(parseAgencyPart('DFARS Part 15')).toBeNull();
  });
});

describe('the section read', () => {
  it('reads the chain', () => {
    const section = service.getSection('48 CFR 52.204-21(b)(1)');
    expect(section.citation).toBe('52.204-21');
    expect(section.title).toBe(48);
  });
});

describe('the command line', () => {
  it('reads the chain end to end', async () => {
    let out = '';
    const code = await main(['get', '48 CFR 52.204-21(b)(1)'], {
      env: { CFR_INDEX_PATH: temp.indexPath, CFR_AUTO_SYNC: '0' },
      out: (chunk) => (out += chunk),
      err: () => {},
    });
    expect(code).toBe(EXIT.OK);
    expect(out).toContain(FAR_HEADING);
  });
});

describe('the HTTP section route', () => {
  it('reads the chain', async () => {
    const server = createHttpServer(new CFRService(temp.store, 7), createTestLogger());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const path = encodeURIComponent('48 CFR 52.204-21(b)(1)');
      const read = await fetch('http://127.0.0.1:' + port + '/api/v1/sections/' + path);
      expect(read.status).toBe(200);
      const body = (await read.json()) as { citation: string; title: number };
      expect(body.citation).toBe('52.204-21');
      expect(body.title).toBe(48);
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  });
});

describe('the MCP get_section tool', () => {
  it('reads the chain', async () => {
    const server = buildMcpServer(new CFRService(temp.store, 7), createTestLogger());
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const call = {
        name: 'get_section',
        arguments: { citation: '48 CFR 52.204-21(b)(1)' },
      };
      const result = (await client.callTool(call)) as {
        structuredContent?: Record<string, unknown>;
      };
      expect(result.structuredContent?.['citation']).toBe('52.204-21');
    } finally {
      await client.close();
      await server.close();
    }
  });
});
