import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
    expect(found.content[0]?.text).toBe('INCOMPLETE INDEX: 1 of 49 ready.');
    expect(found.structuredContent?.['notice']).toBe('INCOMPLETE INDEX: 1 of 49 ready.');

    const missed = await call('get_section', { citation: '4 CFR 21.2' });
    expect(missed.isError).toBe(true);
    expect(missed.content[0]?.text).toBe('INCOMPLETE INDEX: 1 of 49 ready.');

    const status = await client.readResource({ uri: 'cfr://index/status' });
    expect(JSON.stringify(status.contents)).toContain('INCOMPLETE INDEX');
  });

  it('adds nothing once the index is ready', async () => {
    availability = { kind: 'ready' };
    const found = await call('search_regulations', { query: 'mental disorder' });
    expect(found.content).toHaveLength(1);
    expect(found.structuredContent?.['notice']).toBeNull();
  });
});
