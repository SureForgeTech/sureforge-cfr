import { describe, expect, it, vi } from 'vitest';
import { loadConfig, type AppConfig } from '../src/config.js';
import { createTerminalLogger } from '../src/terminal-logger.js';
import { createTestLogger, openTempStore } from './helpers.js';
import { syncInWorker } from '../src/commands/ensure-index.js';
import {
  runStartupSync,
  runSyncWorker,
  startSyncWorker,
  type SyncWorkerIo,
  type SyncWorkerMessage,
} from '../src/commands/sync-worker.js';

const config = loadConfig({ CFR_INDEX_PATH: ':memory:' });

function dataUrl(script: string): URL {
  return new URL(`data:text/javascript,${encodeURIComponent(script)}`);
}

describe('syncInWorker', () => {
  it('resolves when the worker exits zero and rejects otherwise', async () => {
    const ok = dataUrl(
      `import { parentPort } from 'node:worker_threads'; parentPort.postMessage({ ok: true });`,
    );
    await expect(
      syncInWorker(config, createTestLogger(), { workerUrl: ok }),
    ).resolves.toBeUndefined();

    const failing = dataUrl(`process.exit(3);`);
    await expect(syncInWorker(config, createTestLogger(), { workerUrl: failing })).rejects.toThrow(
      /code 3/,
    );
  });

  it('passes the index path, titles and log level through as worker data', async () => {
    const echo = dataUrl(
      `import { parentPort, workerData } from 'node:worker_threads';
       if (workerData.indexPath !== '/tmp/worker-index.sqlite') process.exit(11);
       if (workerData.titles !== '32,38') process.exit(12);
       if (workerData.logLevel !== 'error') process.exit(13);
       parentPort.postMessage({ ok: true });`,
    );
    const cfg = loadConfig({
      CFR_INDEX_PATH: '/tmp/worker-index.sqlite',
      CFR_TITLES: '32,38',
      CFR_LOG_LEVEL: 'error',
    });
    await expect(
      syncInWorker(cfg, createTestLogger(), { workerUrl: echo }),
    ).resolves.toBeUndefined();
  });

  it('marks a startup build, and ends it when told to stop', async () => {
    const endless = dataUrl(
      `import { workerData } from 'node:worker_threads';
       const { maxAgeDays, at } = workerData.startup;
       if (maxAgeDays !== 7 || at !== 1234) process.exit(14);
       setInterval(() => undefined, 1000);`,
    );
    const stop = new AbortController();
    const build = syncInWorker(config, createTestLogger(), {
      workerUrl: endless,
      startupAt: 1234,
      stop: stop.signal,
    });
    setTimeout(() => stop.abort(), 100);
    await expect(build).rejects.toThrow(/exited with code 1$/);
  });

  it('starts no worker when it was already told to stop', async () => {
    const started = dataUrl(`process.exit(0);`);
    await expect(
      syncInWorker(config, createTestLogger(), { workerUrl: started, stop: AbortSignal.abort() }),
    ).rejects.toThrow('refresh stopped before it started');
  });

  it('forwards worker stderr into the structured log', async () => {
    const logger = createTestLogger();
    const noisy = dataUrl(
      `import { parentPort } from 'node:worker_threads';
       process.stderr.write('sync progress 100%\\n');
       process.stderr.write('\\n');
       parentPort.postMessage({ ok: true });`,
    );
    await expect(syncInWorker(config, logger, { workerUrl: noisy })).resolves.toBeUndefined();
    // The stderr pipe flushes around the exit event, so wait for the record.
    await vi.waitFor(() => {
      expect(logger.records).toContainEqual(
        expect.objectContaining({ level: 'warn', fields: { detail: 'sync progress 100%' } }),
      );
    });
    // A blank line carries no detail, so it must never become a record.
    expect(logger.records.filter((record) => record.fields?.['detail'] === '')).toHaveLength(0);
  });

  it('keeps a worker error at error level, so CFR_LOG_LEVEL=error still shows it', async () => {
    const logger = createTestLogger();
    const record = JSON.stringify({ level: 'error', message: 'failed', url: '/api/versioner' });
    const failing = dataUrl(`process.stderr.write(${JSON.stringify(`${record}\n`)});`);
    await syncInWorker(loadConfig({}), logger, { workerUrl: failing });
    await vi.waitFor(() => {
      expect(logger.records).toContainEqual(
        expect.objectContaining({ level: 'error', fields: { detail: record } }),
      );
    });
  });

  it('shows a person the warnings of a refresh that succeeds, and nothing routine', async () => {
    const chunks: string[] = [];
    const terminal = createTerminalLogger({ write: (chunk: string) => void chunks.push(chunk) });
    // Written the way a pipe delivers it: several records in one chunk, and
    // one record split across two.
    const drifting = dataUrl(
      `import { parentPort } from 'node:worker_threads';
       const line = (record) => JSON.stringify(record) + '\\n';
       const drift = line({ level: 'warn', message: 'counts differ', title: 7 });
       process.stderr.write(line({ level: 'info', message: 'index rebuilt' }) + drift.slice(0, 9));
       process.stderr.write(drift.slice(9) + '\\n' + 'not json\\n');
       process.stderr.write(line({ level: 'error', message: 'request failed for /api/x', url: '/api/x', kind: 'network' }));
       parentPort.postMessage({ ok: true });`,
    );
    await expect(syncInWorker(config, terminal, { workerUrl: drifting })).resolves.toBeUndefined();
    await vi.waitFor(() => {
      expect(chunks.join('')).toBe(
        'Warning: counts differ — Title 7\nWarning: refresh worker — not json\n',
      );
    });
  });

  it('logs a failure the worker reports on the port without failing the exit code', async () => {
    const logger = createTestLogger();
    const withMessage = dataUrl(
      `import { parentPort } from 'node:worker_threads';
       parentPort.postMessage({ ok: false, message: 'sync failed' });`,
    );
    await expect(syncInWorker(config, logger, { workerUrl: withMessage })).resolves.toBeUndefined();
    await vi.waitFor(() => {
      expect(logger.records).toContainEqual(
        expect.objectContaining({
          level: 'error',
          message: 'refresh worker reported failure',
          fields: { message: 'sync failed' },
        }),
      );
    });

    const withoutMessage = dataUrl(
      `import { parentPort } from 'node:worker_threads'; parentPort.postMessage({ ok: false });`,
    );
    await expect(
      syncInWorker(config, logger, { workerUrl: withoutMessage }),
    ).resolves.toBeUndefined();
    await vi.waitFor(() => {
      expect(logger.records).toContainEqual(
        expect.objectContaining({
          level: 'error',
          message: 'refresh worker reported failure',
          fields: { message: null },
        }),
      );
    });
  });
});

describe('runSyncWorker', () => {
  const capture = (
    runSync: SyncWorkerIo['runSync'],
  ): {
    posted: SyncWorkerMessage[];
    state: { failed: boolean };
    io: SyncWorkerIo;
  } => {
    const posted: SyncWorkerMessage[] = [];
    const state = { failed: false };
    return {
      posted,
      state,
      io: {
        runSync,
        post: (message: SyncWorkerMessage) => {
          posted.push(message);
        },
        onFailure: () => {
          state.failed = true;
        },
      },
    };
  };

  it('syncs the configured titles and posts them on success', async () => {
    let seen: AppConfig | undefined;
    const { posted, state, io } = capture(async (config) => {
      seen = config;
      return [{ title: 32 }, { title: 38 }];
    });
    await runSyncWorker(
      { indexPath: '/tmp/worker-index.sqlite', titles: '32,38', logLevel: 'error' },
      io,
    );
    expect(posted).toEqual([{ ok: true, titles: [32, 38] }]);
    expect(state.failed).toBe(false);
    // The worker data must reach the sync as configuration, not as raw env.
    expect(seen?.indexPath).toBe('/tmp/worker-index.sqlite');
    expect(seen?.titles).toEqual([32, 38]);
    expect(seen?.logLevel).toBe('error');
  });

  it('posts the failure and signals non-zero when the sync throws', async () => {
    const { posted, state, io } = capture(async () => {
      throw new Error('upstream unavailable');
    });
    await runSyncWorker({ indexPath: '/tmp/worker-index.sqlite', titles: '38' }, io);
    expect(posted).toEqual([{ ok: false, message: 'upstream unavailable' }]);
    expect(state.failed).toBe(true);
  });

  it('stringifies a rejection that is not an Error', async () => {
    const notAnError: unknown = 'upstream unavailable';
    const { posted, state, io } = capture(async () => {
      throw notAnError;
    });
    await runSyncWorker({ indexPath: '/tmp/worker-index.sqlite', titles: '38' }, io);
    expect(posted).toEqual([{ ok: false, message: 'upstream unavailable' }]);
    expect(state.failed).toBe(true);
  });
});
describe('startSyncWorker (the real-worker wiring)', () => {
  const flush = async (): Promise<void> => {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  };

  it('posts the outcome to the port and leaves the exit code alone on success', async () => {
    const posted: SyncWorkerMessage[] = [];
    const port = { postMessage: (message: SyncWorkerMessage) => posted.push(message) };
    const before = process.exitCode;
    startSyncWorker(port, { indexPath: '/tmp/worker-index.sqlite', titles: '38' }, async () => [
      { title: 38 },
    ]);
    await flush();
    expect(posted).toEqual([{ ok: true, titles: [38] }]);
    expect(process.exitCode).toBe(before);
  });

  it('posts the failure and sets a non-zero exit code when the sync throws', async () => {
    const posted: SyncWorkerMessage[] = [];
    const port = { postMessage: (message: SyncWorkerMessage) => posted.push(message) };
    const before = process.exitCode;
    try {
      startSyncWorker(port, { indexPath: '/tmp/worker-index.sqlite', titles: '38' }, async () => {
        throw new Error('upstream unavailable');
      });
      await flush();
      expect(posted).toEqual([{ ok: false, message: 'upstream unavailable' }]);
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = before;
    }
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
