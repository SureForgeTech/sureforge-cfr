import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createTestLogger } from './helpers.js';
import { syncInWorker } from '../src/commands/ensure-index.js';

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
});
