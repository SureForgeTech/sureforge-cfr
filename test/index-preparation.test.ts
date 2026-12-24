import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { indexCoverage } from '../src/commands/ensure-index.js';
import { prepareIndex, updateCommand } from '../src/commands/index-preparation.js';
import { runStartupSync } from '../src/commands/sync-worker.js';
import { loadConfig } from '../src/config.js';
import { CFRService } from '../src/core/service.js';
import { buildMcpServer } from '../src/mcp/server.js';
import { createTestLogger, makeSection, openTempStore, type TempStore } from './helpers.js';

const TITLES = [4, 38];

/** A download that commits one title each time the test lets it. */
function slowDownload(temp: TempStore) {
  const waiting: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
  return {
    build: async () => {
      for (const title of TITLES.filter((entry) => temp.store.countSections(entry) === 0)) {
        await new Promise<void>((resolve, reject) => waiting.push({ resolve, reject }));
        temp.store.replaceTitleWithBaseline(
          title,
          [makeSection({ citation: `${title}.1`, text: 'Protest rules.' })],
          '2026-12-01',
          { [title === 38 ? 'synced_at' : `title.${title}.synced_at`]: new Date().toISOString() },
          () => undefined,
        );
      }
    },
    next: async (outcome: 'commit' | 'fail') => {
      await vi.waitFor(() => expect(waiting).toHaveLength(1));
      const download = waiting.pop();
      if (outcome === 'commit') download?.resolve();
      else download?.reject(new Error('network down'));
    },
  };
}

describe('MCP server while the index is being prepared', () => {
  const config = loadConfig({ CFR_TITLES: TITLES.join(',') });
  let temp: TempStore;
  let client: Client;
  let clock: number;
  let download: ReturnType<typeof slowDownload>;

  const connect = async (): Promise<void> => {
    const logger = createTestLogger();
    const availability = prepareIndex({
      coverage: () => indexCoverage(temp.store, config),
      build: download.build,
      logger,
      now: () => clock,
    });
    const service = new CFRService(temp.store, 7, undefined, logger, { configuredTitles: TITLES });
    const server = buildMcpServer(service, logger, { availability });
    client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  };
  const search = async (): Promise<{ isError: boolean; text: string; notice: unknown }> => {
    const result = (await client.callTool({
      name: 'search_regulations',
      arguments: { query: 'protest rules' },
    })) as {
      isError?: boolean;
      content: Array<{ text?: string }>;
      structuredContent?: Record<string, unknown>;
    };
    return {
      isError: result.isError === true,
      text: result.content.map((item) => item.text ?? '').join('\n'),
      notice: result.structuredContent?.['notice'],
    };
  };

  beforeEach(() => {
    temp = openTempStore({ seed: false });
    clock = 1_000_000;
    download = slowDownload(temp);
  });
  afterEach(async () => {
    await client.close();
    temp.cleanup();
  });

  it('answers the handshake, holds tools back until every title is in, then serves', async () => {
    await connect();
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
    clock += 5_000;
    expect(await search()).toMatchObject({
      isError: true,
      text: expect.stringMatching(/still preparing: 0 of 2 CFR titles ready after 5s/),
    });

    await download.next('commit');
    await vi.waitFor(() => expect(temp.store.countSections(4)).toBe(1));
    const halfway = await search();
    expect(halfway).toMatchObject({ isError: true, text: expect.stringContaining('1 of 2') });
    expect(halfway.text).not.toContain('4.1');

    await download.next('commit');
    await vi.waitFor(async () => {
      expect(await search()).toMatchObject({ isError: false, notice: null });
    });
  });

  it('says a download failed, and names the titles it did not get', async () => {
    await connect();
    await download.next('fail');
    await vi.waitFor(async () => {
      expect((await search()).text).toMatch(
        /could not be downloaded.*`npx -y cfr-free update --title 4` \(then the same for 38\)/,
      );
    });
    // Another process, `cfr-free update` say, then gets one of the titles.
    void download.build();
    await download.next('commit');
    await vi.waitFor(async () => {
      const partial = await search();
      expect(partial.isError).toBe(false);
      expect(partial.text).toMatch(
        /1 of 2 .*not be downloaded; run `[^`]* --title 38`.*not covered: 38\./,
      );
    });
  });

  it('keeps serving an index that already held some titles', async () => {
    temp.cleanup();
    temp = openTempStore();
    download = slowDownload(temp);
    await connect();
    const answer = await search();
    expect(answer.isError).toBe(false);
    expect(answer.text).toMatch(/^INCOMPLETE INDEX: 1 of 2 .*still downloading.*not covered: 4\./);
  });
});

describe('updateCommand', () => {
  it('names one title, or all of them', () => {
    expect(updateCommand([4])).toBe('`npx -y cfr-free update --title 4`');
    expect(updateCommand([1, 2], true)).toBe('`npx -y cfr-free update --title all`');
  });
});

describe('runStartupSync', () => {
  it('leaves an index that needs nothing alone', async () => {
    const temp = openTempStore();
    try {
      const config = loadConfig({ CFR_INDEX_PATH: temp.indexPath, CFR_TITLES: '38' });
      await expect(runStartupSync(config, createTestLogger())).resolves.toEqual([]);
    } finally {
      temp.cleanup();
    }
  });
});
