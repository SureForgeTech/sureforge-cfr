import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EcfrApi } from '../src/core/ecfr.js';
import { HttpClient } from '../src/core/http-client.js';
import { CFRService } from '../src/core/service.js';
import { buildMcpServer } from '../src/mcp/server.js';
import type { IndexAvailability } from '../src/mcp/tool-result.js';
import { createTestLogger, openTempStore, type TempStore } from './helpers.js';

interface ToolCallResult {
  content: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

describe('MCP answers while the index is not complete', () => {
  let temp: TempStore;
  let client: Client;
  let availability: IndexAvailability;

  const call = async (name: string, args: Record<string, unknown>): Promise<ToolCallResult> =>
    (await client.callTool({ name, arguments: args })) as ToolCallResult;

  beforeEach(async () => {
    temp = openTempStore();
    const logger = createTestLogger();
    const server = buildMcpServer(new CFRService(temp.store, 7), logger, {
      availability: () => availability,
      ecfr: new EcfrApi(
        new HttpClient({
          fetchFn: async () => {
            throw new TypeError('network disabled in tests');
          },
          sleep: async () => undefined,
          retries: 0,
        }),
      ),
    });
    client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  });
  afterEach(async () => {
    await client.close();
    temp.cleanup();
  });

  it('withholds rows it already has while the index is preparing', async () => {
    availability = { kind: 'preparing', message: 'Still preparing: 1 of 49 ready.' };
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
    const calls: Array<[string, Record<string, unknown>]> = [
      ['search_regulations', { query: 'mental disorder' }],
      ['get_section', { citation: '38 CFR 4.125' }],
      ['index_status', {}],
      ['health', {}],
    ];
    for (const [name, args] of calls) {
      expect(await call(name, args), name).toMatchObject({
        isError: true,
        content: [{ type: 'text', text: 'Still preparing: 1 of 49 ready.' }],
      });
    }
    for (const uri of ['cfr://index/status', 'cfr://title38/parts', 'cfr://title/38/parts']) {
      await expect(client.readResource({ uri }), uri).rejects.toThrow(/Still preparing/);
    }
  });

  it('marks every answer, a miss included, while titles are absent', async () => {
    availability = { kind: 'partial', message: 'INCOMPLETE INDEX: 1 of 49 ready.' };
    const found = await call('search_regulations', { query: 'mental disorder' });
    expect(found.isError).toBeFalsy();
    expect(found.content[0]?.text).toMatch(/^INCOMPLETE INDEX: 1 of 49 ready\./);
    expect(found.structuredContent?.['indexNotice']).toBe(found.content[0]?.text);

    const missed = await call('get_section', { citation: '4 CFR 21.2' });
    expect(missed.isError).toBe(true);
    expect(missed.content[0]?.text).toMatch(/^INCOMPLETE INDEX: 1 of 49 ready\./);

    const definitions = client.readResource({ uri: 'cfr://title38/definitions' });
    await expect(definitions).rejects.toThrow(/INCOMPLETE INDEX: 1 of 49 ready\. .*3\.1/);

    const status = await client.readResource({ uri: 'cfr://index/status' });
    expect(JSON.stringify(status.contents)).toContain('INCOMPLETE INDEX');
  });

  it('carries the notice in the published output of every tool that reads the index', async () => {
    availability = { kind: 'partial', message: 'INCOMPLETE INDEX: not covered: 1.' };
    // The citation check then has a notice of its own, which is kept beside this one.
    temp.store.markTitlesChosen();
    // Listing first makes the client check each answer against its schema.
    await client.listTools();
    const calls: Array<[string, Record<string, unknown>]> = [
      ['search_regulations', { query: 'mental disorder' }],
      ['get_section', { citation: '4.125' }],
      ['get_sections', { citations: ['4.125', '99.999'] }],
      ['verify_citations', { text: 'See § 4.125 and § 99.999.' }],
      ['browse_title38', {}],
      ['browse_cfr', {}],
      ['index_status', {}],
      ['list_parts', {}],
      ['health', {}],
    ];
    for (const [name, args] of calls) {
      const answer = await call(name, args);
      expect(answer.isError, name).toBeFalsy();
      expect(answer.structuredContent?.['indexNotice'], name).toMatch(
        /not covered: 1\..*without its title may also match a title that is not here yet/,
      );
    }
    // The bare citation is found in the one title held, and the missing one
    // is only missing so far: both verdicts travel with the notice above.
    const checked = await call('verify_citations', { text: 'See § 4.125 and § 99.999.' });
    expect(checked.structuredContent).toMatchObject({
      citations: [
        { citation: '4.125', status: 'verified' },
        { citation: '99.999', status: 'missing' },
      ],
      indexNotice: expect.stringMatching(/not covered: 1\..*holds only CFR Title 38\./),
    });
  });

  it('lets the eCFR-backed tools through, unless their title must come from the index', async () => {
    for (const kind of ['preparing', 'partial'] as const) {
      availability = { kind, message: 'Not complete.' };
      const dates = { from_date: '2026-01-05', to_date: '2026-02-05' };
      const unnamed = await call('diff_issues', dates);
      expect(unnamed.content[0]?.text).toContain('name the CFR title');
      const named = await call('diff_issues', { ...dates, title: 38 });
      expect(named.content[0]?.text).not.toMatch(/name the CFR title|Not complete/);
      for (const citation of ['38 CFR 4.125', 'DFARS 215.404-71-1', '48 CFR 215.404-71-1']) {
        const redline = await call('redline', { ...dates, citation });
        expect(redline.content[0]?.text).not.toMatch(/name the CFR title|Not complete/);
        const section = await call('get_section_at', { at_date: '2026-01-05', citation });
        expect(section.content[0]?.text).not.toMatch(/name the CFR title|Not complete/);
      }
    }
  });

  it('adds nothing once the index is ready', async () => {
    availability = { kind: 'ready' };
    const found = await call('search_regulations', { query: 'mental disorder' });
    expect(found.content).toHaveLength(1);
    expect(found.structuredContent).not.toHaveProperty('indexNotice');
  });
});
