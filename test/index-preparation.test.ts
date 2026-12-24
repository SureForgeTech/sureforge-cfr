import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { symlinkSync } from 'node:fs';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { indexCoverage } from '../src/commands/ensure-index.js';
import {
  prepareIndex,
  tryBuildLock,
  updateCommand,
  type IndexPreparationDeps,
} from '../src/commands/index-preparation.js';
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

  const connect = async (overrides: Partial<IndexPreparationDeps> = {}): Promise<void> => {
    const logger = createTestLogger();
    const availability = prepareIndex({
      coverage: () => indexCoverage(temp.store, config),
      build: download.build,
      logger,
      tryLock: () => () => undefined,
      now: () => clock,
      ...overrides,
    });
    const service = new CFRService(temp.store, 7, undefined, logger, {
      expectedTitles: () => TITLES,
    });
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
        /1 of 2 .*not in this index; run `[^`]* --title 38`.*not covered: 38\./,
      );
    });
  });

  it('tries a failed download again after a pause that grows', async () => {
    await connect();
    await download.next('fail');
    await vi.waitFor(async () => {
      expect((await search()).text).toContain('could not be downloaded');
    });
    clock += 60_000;
    expect((await search()).text).toContain('still preparing');
    await download.next('fail');
    await vi.waitFor(async () => {
      expect((await search()).text).toContain('could not be downloaded');
    });
    clock += 60_000;
    expect((await search()).text).toContain('could not be downloaded');
    clock += 60_000;
    expect((await search()).text).toContain('still preparing');
  });

  it('serves a complete but stale index, and retries its refresh until that succeeds', async () => {
    const age = (title: number): void =>
      temp.store.setMeta(
        title === 38 ? 'synced_at' : `title.${title}.synced_at`,
        '2020-01-01T00:00:00.000Z',
      );
    void download.build();
    await download.next('commit');
    await download.next('commit');
    await vi.waitFor(() => expect(temp.store.countSections(38)).toBe(1));
    TITLES.forEach(age);
    // The worker exits 0 when a refresh fails but rows are held, so a failure
    // here is a build that resolves and leaves the index stale.
    let online = false;
    const build = vi.fn(async () => {
      const now = new Date().toISOString();
      if (online) temp.store.setMeta('title.4.synced_at', now);
      if (online) temp.store.setMeta('synced_at', now);
    });
    await connect({ build });
    const stale = await search();
    expect(stale).toMatchObject({ isError: false, notice: expect.stringContaining('stale') });
    clock += 59_000;
    await search();
    expect(build).toHaveBeenCalledTimes(1);

    online = true;
    clock += 1_000;
    await search();
    await vi.waitFor(() => expect(build).toHaveBeenCalledTimes(2));
    expect(await search()).toMatchObject({ isError: false, notice: null });
    // Finished: titles that age later belong to the periodic refresh.
    TITLES.forEach(age);
    clock += 10 * 60 * 60_000;
    await search();
    expect(build).toHaveBeenCalledTimes(2);
  });

  it('never rebuilds a fresh index, and judges ages at the moment it started', async () => {
    void download.build();
    await download.next('commit');
    await download.next('commit');
    await vi.waitFor(() => expect(temp.store.countSections(38)).toBe(1));
    const build = vi.fn(async () => undefined);
    await connect({ build });
    clock += 10 * 60 * 60_000;
    expect((await search()).isError).toBe(false);
    expect(build).not.toHaveBeenCalled();

    const daily = loadConfig({ CFR_TITLES: TITLES.join(','), CFR_MAX_AGE_DAYS: '0' });
    const synced = Date.parse(temp.store.getMeta('title.4.synced_at') ?? '');
    expect(indexCoverage(temp.store, daily, synced + 60_000).needsSync).toBe(true);
    expect(indexCoverage(temp.store, daily, synced - 60_000).needsSync).toBe(false);
  });

  it('waits for a build another process is running instead of repeating it', async () => {
    let otherIsBuilding = true;
    const build = vi.fn(download.build);
    await connect({
      build,
      tryLock: () => (otherIsBuilding ? null : () => undefined),
      waitForOther: () => new Promise((resolve) => setImmediate(resolve)),
    });
    expect((await search()).text).toMatch(/still preparing.*Another cfr-free process is preparing/);
    const other = download.build();
    await download.next('commit');
    await download.next('commit');
    await other;
    otherIsBuilding = false;
    await vi.waitFor(async () => expect((await search()).isError).toBe(false));
    expect(build).not.toHaveBeenCalled();
  });

  it('keeps serving an index that already held some titles', async () => {
    temp.cleanup();
    temp = openTempStore();
    download = slowDownload(temp);
    await connect();
    const answer = await search();
    expect(answer.isError).toBe(false);
    expect(answer.text).toMatch(/^INCOMPLETE INDEX: 1 of 2 .*being prepared.*not covered: 4\./);
  });
});

describe('tryBuildLock', () => {
  it('keeps a second process out, and is free again when its holder is killed', async () => {
    const temp = openTempStore({ seed: false });
    const holder = spawn(process.execPath, [
      '-e',
      `const { DatabaseSync } = require('node:sqlite');
       const lock = new DatabaseSync(process.argv[1]);
       lock.exec('BEGIN EXCLUSIVE');
       console.log('held');
       setInterval(() => lock, 1000);`,
      `${temp.indexPath}.build-lock`,
    ]);
    try {
      await once(holder.stdout, 'data');
      expect(tryBuildLock(temp.indexPath)).toBeNull();
      holder.kill('SIGKILL');
      await once(holder, 'exit');
      const release = tryBuildLock(temp.indexPath);
      expect(release).not.toBeNull();
      release?.();
    } finally {
      holder.kill('SIGKILL');
      temp.cleanup();
    }
  });

  it('gives a symbolic link the same lock as the index itself', () => {
    const temp = openTempStore({ seed: false });
    try {
      const link = path.join(temp.dir, 'link.sqlite');
      symlinkSync(temp.indexPath, link);
      const release = tryBuildLock(temp.indexPath);
      expect(release).not.toBeNull();
      expect(tryBuildLock(link)).toBeNull();
      release?.();
    } finally {
      temp.cleanup();
    }
  });
});

describe('updateCommand', () => {
  it('names one title, or all of them', () => {
    expect(updateCommand([4])).toBe('`npx -y cfr-free update --title 4`');
    expect(updateCommand([1, 2], true)).toBe('`npx -y cfr-free update --title all`');
  });
});
