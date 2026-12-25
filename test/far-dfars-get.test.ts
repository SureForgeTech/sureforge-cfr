import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it, onTestFinished } from 'vitest';
import { main } from '../src/cli.js';
import { ServiceError } from '../src/core/errors.js';
import { CFRService } from '../src/core/service.js';
import { EXIT } from '../src/exit-codes.js';
import { buildMcpServer } from '../src/mcp/server.js';
import { createHttpServer } from '../src/titan/http-server.js';
import { createTestLogger, makeSection, openTempStore } from './helpers.js';

const FAR_HEADING = 'Basic Safeguarding of Covered Contractor Information Systems.';
const DFARS_HEADING = 'Safeguarding of covered defense information and cyber incident reporting.';

/** One Title 48 section, in the chapter the agency name implies. */
const agencySection = (citation: string, part: string, chapter: string, heading: string) =>
  makeSection({
    title: 48,
    chapter,
    part,
    subpart: null,
    citation,
    path: `/title:48/chapter:${chapter}/part:${part}`,
    heading,
  });

const temp = openTempStore({
  sections: [
    agencySection('52.204-21', '52', 'I', FAR_HEADING),
    agencySection('252.204-7012', '252', 'II', DFARS_HEADING),
    agencySection('215.404-71-1', '215', 'II', 'General.'),
    makeSection({ title: 38, citation: '4.130' }),
  ],
});

const service = new CFRService(temp.store, 7);

afterAll(() => temp.cleanup());

/** The service error a read raises, so a test can assert its code and its text. */
function refusal(input: string, reader: CFRService = service): ServiceError {
  try {
    reader.getSection(input);
  } catch (error) {
    return error as ServiceError;
  }
  throw new Error(`expected ${input} to be refused`);
}

describe('agency names a contractor writes', () => {
  it.each([
    ['FAR 52.204-21', '52.204-21'],
    ['FAR clause 52.204-21', '52.204-21'],
    ['DFARS 252.204-7012', '252.204-7012'],
    ['DFARS clause 252.204-7012', '252.204-7012'],
    ['far 52.204-21', '52.204-21'],
    ['DfArS Clause 252.204-7012', '252.204-7012'],
    ['FAR\n52.204-21', '52.204-21'],
    ['FAR\t52.204-21', '52.204-21'],
    ['FAR\u00a052.204-21', '52.204-21'],
    ['FAR 52.204-21(b)(1)', '52.204-21'],
    ['DFARS 252.204-7012 (NOV 2024)', '252.204-7012'],
    ['DFARS 215.404-71-1', '215.404-71-1'],
    ['DFARS 252.204-7012 (JUNE 2020)', '252.204-7012'],
    ['DFARS 252.204-7012 (SEPT 2023)', '252.204-7012'],
    ['FAR 52.204-21 (Nov. 2024)', '52.204-21'],
    ['DFARS § 252.204-7012', '252.204-7012'],
  ])('reads %s as the Title 48 section %s', (input, citation) => {
    const section = service.getSection(input);
    expect(section.citation).toBe(citation);
    expect(section.title).toBe(48);
  });
});

describe('a prefix that disagrees with the part it names', () => {
  it.each([
    ['FAR 252.204-7012', 'FAR covers Title 48 parts 1-99', 'part 252'],
    ['DFARS 52.204-21', 'DFARS covers Title 48 parts 200-299', 'part 52'],
    ['FAR 150.1', 'FAR covers Title 48 parts 1-99', 'part 150'],
    ['FAR 215.404-71-1', 'FAR covers Title 48 parts 1-99', 'part 215'],
    ['FAR § 215.404-71-1', 'FAR covers Title 48 parts 1-99', 'part 215'],
  ])('reports %s instead of reading it', (input, range, part) => {
    const error = refusal(input);
    expect(error.code).toBe('invalid_input');
    expect(error.message).toContain(range);
    expect(error.message).toContain(part);
  });
});

describe('the whole input has to be the citation', () => {
  it.each([
    'FAR 52.204-21 competitive range',
    'DFARS 252.204-7012 (see note)',
    'DFARS 252.204-7012 (XYZ 2024)',
    'FAR 52.204-21 (note)',
    'FAR 52.204-21 (b) junk',
    'Offerors shall comply with FAR 52.204-21 and DFARS 252.204-7012 (MAY 2024).',
  ])('refuses %s as an unrecognized citation', (input) => {
    const error = refusal(input);
    expect(error.code).toBe('invalid_input');
    expect(error.message).toContain('unrecognized citation');
  });
});

describe('every other input keeps its behaviour', () => {
  it('reads the titled and bare forms as before', () => {
    expect(service.getSection('48 CFR 52.204-21').title).toBe(48);
    expect(service.getSection('48 C.F.R. § 52.204-21').citation).toBe('52.204-21');
    expect(service.getSection('52.204-21', 48).citation).toBe('52.204-21');
    expect(service.getSection('38 CFR 4.130').title).toBe(38);
    expect(service.getSection('4.130').citation).toBe('4.130');
  });

  it('refuses an agency appendix name and garbage as before', () => {
    expect(refusal('FAR appendix A to part 52').message).toContain('unrecognized citation');
    expect(refusal('not a citation at all').code).toBe('invalid_input');
  });
});

describe('an index that does not hold the title', () => {
  it('says the title is not in the index', () => {
    const narrow = openTempStore();
    onTestFinished(() => narrow.cleanup());
    const error = refusal('FAR 52.204-21', new CFRService(narrow.store, 7));
    expect(error.code).toBe('not_found');
    expect(error.message).toContain('CFR Title 48 is not in this index');
  });
});

describe('the command line', () => {
  it('reads a FAR name end to end', async () => {
    let out = '';
    const code = await main(['get', 'FAR 52.204-21'], {
      env: { CFR_INDEX_PATH: temp.indexPath, CFR_AUTO_SYNC: '0' },
      out: (chunk) => (out += chunk),
      err: () => {},
    });
    expect(code).toBe(EXIT.OK);
    expect(out).toContain(FAR_HEADING);
  });

  it('reports a disagreement on stderr with the usage exit code', async () => {
    let err = '';
    const code = await main(['get', 'FAR 252.204-7012'], {
      env: { CFR_INDEX_PATH: temp.indexPath, CFR_AUTO_SYNC: '0' },
      out: () => {},
      err: (chunk) => (err += chunk),
    });
    expect(code).toBe(EXIT.USAGE);
    expect(err).toContain('parts 1-99');
  });
});

describe('the HTTP section route', () => {
  it('reads a FAR name and reports a disagreement', async () => {
    const server = createHttpServer(new CFRService(temp.store, 7), createTestLogger());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const read = await fetch(`http://127.0.0.1:${port}/api/v1/sections/FAR%2052.204-21`);
      expect(read.status).toBe(200);
      const body = (await read.json()) as { citation: string };
      expect(body.citation).toBe('52.204-21');

      const refused = await fetch(`http://127.0.0.1:${port}/api/v1/sections/FAR%20252.204-7012`);
      expect(refused.status).toBe(400);
      const error = (await refused.json()) as { error: string; message: string };
      expect(error.error).toBe('invalid_input');
      expect(error.message).toContain('parts 1-99');
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  });
});

describe('the MCP get_section tool', () => {
  it('reads a DFARS name', async () => {
    const server = buildMcpServer(new CFRService(temp.store, 7), createTestLogger());
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const call = { name: 'get_section', arguments: { citation: 'DFARS clause 252.204-7012' } };
      const result = (await client.callTool(call)) as {
        structuredContent?: Record<string, unknown>;
      };
      expect(result.structuredContent?.['citation']).toBe('252.204-7012');
    } finally {
      await client.close();
      await server.close();
    }
  });
});
