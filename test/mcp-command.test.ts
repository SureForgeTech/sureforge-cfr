import { once } from 'node:events';
import net from 'node:net';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureIndex, syncInWorker } from '../src/commands/ensure-index.js';
import { tryBuildLock } from '../src/commands/index-preparation.js';
import { runMcpCommand } from '../src/commands/mcp.js';
import { startRefreshScheduler } from '../src/commands/refresh-scheduler.js';
import { runServeCommand } from '../src/commands/serve.js';
import { runSyncCommand } from '../src/commands/sync.js';
import { loadConfig, type AppConfig } from '../src/config.js';
import type { EcfrApi } from '../src/core/ecfr.js';
import { createTestLogger, makeSection, openTempStore, type TempStore } from './helpers.js';

/** The transport the command connects to in place of the process's own stdio. */
const stdio = vi.hoisted(() => ({ transport: {} as object }));

vi.mock('@modelcontextprotocol/server/stdio', () => ({
  StdioServerTransport: class {
    constructor() {
      return stdio.transport;
    }
  },
}));

vi.mock('../src/commands/ensure-index.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // A startup that waits for either of these never reaches the handshake.
  ensureIndex: vi.fn(() => new Promise(() => undefined)),
  syncInWorker: vi.fn(
    (_config: unknown, _logger: unknown, options: { stop?: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        options.stop?.addEventListener('abort', () => reject(new Error('stopped')));
      }),
  ),
}));

vi.mock('../src/commands/refresh-scheduler.js', () => ({
  startRefreshScheduler: vi.fn(() => ({ schedule: () => undefined, dispose: () => undefined })),
}));

/** Start either server on an index that needs nothing; `status` is its index status as text. */
async function startServer(
  command: string,
  config: AppConfig,
): Promise<{ status: () => Promise<string>; stop: () => Promise<unknown> }> {
  const handlers = vi.spyOn(process, 'once').mockReturnValue(process);
  if (command === 'mcp') {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    stdio.transport = serverSide;
    await runMcpCommand(config, createTestLogger());
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    await client.connect(clientSide);
    const status = async (): Promise<string> =>
      JSON.stringify(await client.callTool({ name: 'index_status', arguments: {} }));
    const onExit = handlers.mock.calls.find(([event]) => String(event) === 'exit')?.[1];
    const stop = async (): Promise<void> => {
      await client.close();
      // Closes the command's own store.
      (onExit as unknown as (() => void) | undefined)?.();
    };
    return { status, stop };
  }
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address() as net.AddressInfo;
  probe.close();
  await once(probe, 'close');
  vi.mocked(ensureIndex).mockResolvedValueOnce('fresh');
  const stop = new AbortController();
  let running: Promise<unknown> = Promise.resolve();
  const url = await new Promise<string>((resolve, reject) => {
    const options = { onListening: resolve, stop: stop.signal };
    running = runServeCommand({ ...config, port }, createTestLogger(), options);
    running.catch(reject);
  });
  return {
    status: async () => (await fetch(`${url}/health`)).text(),
    stop: async () => {
      stop.abort();
      await running;
    },
  };
}

function addTitle(temp: TempStore, title: number): void {
  const rows = [makeSection({ citation: `${title}.1` })];
  const meta = { [`title.${title}.synced_at`]: new Date().toISOString() };
  temp.store.replaceTitleWithBaseline(title, rows, '2026-12-01', meta, () => undefined);
}

/** Run the refresh the last server scheduled; returns the settings it used. */
async function refresh(): Promise<AppConfig | undefined> {
  vi.mocked(syncInWorker).mockResolvedValueOnce();
  await vi.mocked(startRefreshScheduler).mock.lastCall?.[0].refresh();
  return vi.mocked(syncInWorker).mock.lastCall?.[0];
}

describe('runMcpCommand', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('answers while the first download runs, and ends it when the client goes away', async () => {
    const temp = openTempStore({ seed: false });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    stdio.transport = serverSide;
    // Kept here instead of on the test process, which outlives the command.
    const onProcess = new Map<unknown, () => void>();
    vi.spyOn(process, 'once').mockImplementation(((event: unknown, listener: () => void) => {
      onProcess.set(event, listener);
      return process;
    }) as typeof process.once);
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    try {
      const config = loadConfig({ CFR_INDEX_PATH: temp.indexPath, CFR_TITLES: '38' });
      await runMcpCommand(config, createTestLogger());
      await client.connect(clientSide);
      expect(await client.callTool({ name: 'health', arguments: {} })).toMatchObject({
        isError: true,
        content: [{ text: expect.stringContaining('still preparing: 0 of 1') }],
      });

      const { startupAt, stop } = vi.mocked(syncInWorker).mock.calls[0]?.[2] ?? {};
      expect(startupAt).toBeGreaterThan(0);
      expect(stop?.aborted).toBe(false);
      // The build is claimed, so a second server would wait for it.
      expect(tryBuildLock(temp.indexPath)).toBeNull();
      process.stdin.emit('end');
      expect(stop?.aborted).toBe(true);
    } finally {
      await client.close();
      onProcess.get('exit')?.();
      temp.cleanup();
    }
  });

  it('stops a scheduled refresh when the client goes away', async () => {
    const temp = openTempStore();
    const env = { CFR_INDEX_PATH: temp.indexPath, CFR_TITLES: '38', CFR_REFRESH_HOURS: '1' };
    const server = await startServer('mcp', loadConfig(env));
    try {
      const running = vi.mocked(startRefreshScheduler).mock.lastCall?.[0].refresh();
      // Other processes keep off the index meanwhile.
      expect(tryBuildLock(temp.indexPath)).toBeNull();
      process.stdin.emit('end');
      await expect(running).rejects.toThrow('stopped');
    } finally {
      await server.stop();
      temp.cleanup();
    }
  });

  it('ends the first download quietly when the start fails', async () => {
    const temp = openTempStore({ seed: false });
    const logger = createTestLogger();
    vi.spyOn(process, 'once').mockReturnValue(process);
    stdio.transport = { start: () => Promise.reject(new Error('no stdio')) };
    try {
      const config = loadConfig({ CFR_INDEX_PATH: temp.indexPath, CFR_TITLES: '38' });
      await expect(runMcpCommand(config, logger)).rejects.toThrow('no stdio');
      expect(vi.mocked(syncInWorker).mock.lastCall?.[2]?.stop?.aborted).toBe(true);
      await new Promise((resolve) => setImmediate(resolve));
      expect(logger.records.map(({ message }) => message)).not.toContain(
        'index preparation failed',
      );
    } finally {
      temp.cleanup();
    }
  });

  it('marks answers from a partial index with auto-sync off, and downloads nothing', async () => {
    const temp = openTempStore();
    vi.mocked(syncInWorker).mockClear();
    vi.mocked(ensureIndex).mockResolvedValueOnce('stale');
    const env = { CFR_INDEX_PATH: temp.indexPath, CFR_TITLES: '32,38', CFR_AUTO_SYNC: '0' };
    const server = await startServer('mcp', loadConfig(env));
    try {
      expect(await server.status()).toMatch(/INCOMPLETE INDEX: 1 of 2 .*not covered: 32\./);
      expect(syncInWorker).not.toHaveBeenCalled();
    } finally {
      await server.stop();
      temp.cleanup();
    }
  });
});

describe.each(['mcp', 'serve'])('%s, when another process changes the titles', (command) => {
  let temp: TempStore;
  const start = (titles: string): ReturnType<typeof startServer> => {
    const env = { CFR_INDEX_PATH: temp.indexPath, CFR_TITLES: titles, CFR_REFRESH_HOURS: '1' };
    return startServer(command, loadConfig(env));
  };

  beforeEach(() => {
    temp = openTempStore();
    temp.store.saveActiveTitleCatalog([38]);
    vi.mocked(syncInWorker).mockClear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    temp.cleanup();
  });

  it('names a title that joins the active list, without building it again', async () => {
    const server = await start('all');
    try {
      expect(await server.status()).toContain('"missingTitles":[]');
      temp.store.saveActiveTitleCatalog([32, 38]);
      const status = await server.status();
      expect(status).toContain('"missingTitles":[32]');
      if (command === 'mcp') expect(status).toMatch(/INCOMPLETE INDEX: 1 of 2 .*not in this index/);
      expect(syncInWorker).not.toHaveBeenCalled();
      expect(await refresh()).toMatchObject({ syncAllTitles: true });

      addTitle(temp, 32);
      const whole = await server.status();
      expect(whole).toContain('"missingTitles":[]');
      expect(whole).not.toContain('INCOMPLETE');
    } finally {
      await server.stop();
    }
  });

  it('follows the remembered titles, then every title once that is asked for', async () => {
    temp.cleanup();
    temp = openTempStore();
    temp.store.markTitlesChosen();
    const server = await start('');
    try {
      addTitle(temp, 4);
      expect(await server.status()).toContain('"missingTitles":[]');
      expect((await refresh())?.titles).toEqual([4, 38]);

      // `update --title all`, which saves the list first; no download succeeds.
      const offline = {
        getSyncTitles: () => Promise.resolve({ active: [4, 32, 38], reserved: [] }),
        getTitleSchedule: () => Promise.reject(new Error('offline')),
      } as unknown as EcfrApi;
      const deps = { createEcfr: () => offline };
      const other = loadConfig({ CFR_INDEX_PATH: temp.indexPath });
      await expect(runSyncCommand(other, createTestLogger(), deps, 'all')).rejects.toThrow();
      const status = await server.status();
      expect(status).toContain('"missingTitles":[32]');
      if (command === 'mcp') expect(status).toMatch(/INCOMPLETE INDEX: 2 of 3 .*--title all/);
      expect(await refresh()).toMatchObject({ syncAllTitles: true });
      // The two refreshes: the server started no build of its own.
      expect(syncInWorker).toHaveBeenCalledTimes(2);
    } finally {
      await server.stop();
    }
  });

  it('skips a scheduled refresh while another process builds the index', async () => {
    const server = await start('38');
    const release = tryBuildLock(temp.indexPath);
    try {
      const skipped = vi.mocked(startRefreshScheduler).mock.lastCall?.[0].refresh();
      await expect(skipped).rejects.toThrow(/another cfr-free process/);
      expect(syncInWorker).not.toHaveBeenCalled();
    } finally {
      release?.();
      await server.stop();
    }
  });

  it('keeps an explicit CFR_TITLES exactly as set', async () => {
    const server = await start('38');
    try {
      temp.store.saveActiveTitleCatalog([4, 32, 38]);
      addTitle(temp, 4);
      const status = await server.status();
      expect(status).toContain('"missingTitles":[]');
      expect(status).not.toContain('INCOMPLETE');
      const used = await refresh();
      expect(used?.titles).toEqual([38]);
      expect(used?.syncAllTitles).toBeUndefined();
    } finally {
      await server.stop();
    }
  });
});
