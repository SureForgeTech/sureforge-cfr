import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { syncInWorker } from '../src/commands/ensure-index.js';
import { tryBuildLock } from '../src/commands/index-preparation.js';
import { runMcpCommand } from '../src/commands/mcp.js';
import { loadConfig } from '../src/config.js';
import { createTestLogger, openTempStore } from './helpers.js';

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
});
