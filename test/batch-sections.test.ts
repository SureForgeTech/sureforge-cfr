import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { CFRService, MAX_BATCH_CITATIONS } from '../src/core/service.js';
import { createHttpServer } from '../src/titan/http-server.js';
import { createTestLogger, makeSection, openTempStore } from './helpers.js';

const temp = openTempStore({
  issueDate: '2026-01-15',
  sections: [
    makeSection({
      title: 38,
      part: '3',
      citation: '3.303',
      heading: 'Principles relating to service connection.',
      text: 'Service connection principles.',
    }),
    makeSection({
      title: 38,
      part: '4',
      citation: '4.130',
      heading: 'Schedule of ratings—Mental disorders.',
      text: 'Mental disorders schedule.',
    }),
    makeSection({
      title: 28,
      part: '16',
      citation: '16.3',
      heading: 'Requirements for making requests.',
      text: 'FOIA requests under Title 28.',
    }),
  ],
});

const service = new CFRService(temp.store, 7);

afterAll(() => temp.cleanup());

describe('CFRService.getSectionsBatch', () => {
  it('resolves multiple sections, deduplicates, and isolates per-item misses', () => {
    const batch = service.getSectionsBatch(['3.303', '3.303', '28 CFR 16.3', '99.999']);
    expect(batch.requested).toBe(3);
    expect(batch.found).toBe(2);
    expect(batch.missing).toBe(1);
    expect(batch.results[0]).toMatchObject({
      query: '3.303',
      ok: true,
      section: { title: 38, citation: '3.303' },
    });
    expect(batch.results[1]).toMatchObject({
      query: '28 CFR 16.3',
      ok: true,
      section: { title: 28, citation: '16.3' },
    });
    expect(batch.results[2]).toMatchObject({
      query: '99.999',
      ok: false,
      error: { code: 'not_found' },
    });
  });

  it('applies default title only to bare citations and rejects invalid batch titles', () => {
    const mixed = service.getSectionsBatch(['3.303', '28 CFR 16.3'], 38);
    expect(mixed.found).toBe(2);
    expect(mixed.results[0]).toMatchObject({ ok: true, section: { title: 38, citation: '3.303' } });
    expect(mixed.results[1]).toMatchObject({ ok: true, section: { title: 28, citation: '16.3' } });
    expect(() => service.getSectionsBatch(['3.303'], 'all')).toThrow(/invalid|between 1 and 50/i);
    expect(() => service.getSectionsBatch(['3.303'], 99)).toThrow();
  });

  it('rejects empty lists and batches exceeding MAX_BATCH_CITATIONS', () => {
    expect(() => service.getSectionsBatch([])).toThrow(/at least one/);
    const tooMany = Array.from({ length: MAX_BATCH_CITATIONS + 1 }, (_, i) => `3.${i + 1}`);
    expect(() => service.getSectionsBatch(tooMany)).toThrow(/at most 20/);
  });
});

describe('GET /api/v1/sections/batch', () => {
  it('serves batch lookups over HTTP and rejects missing citations parameter', async () => {
    const server = createHttpServer(service, createTestLogger());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const okRes = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        http
          .get(
            `http://127.0.0.1:${port}/api/v1/sections/batch?citations=3.303,4.130,99.99&title=38`,
            (res) => {
              let body = '';
              res.on('data', (chunk) => (body += String(chunk)));
              res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
            },
          )
          .on('error', reject);
      });
      expect(okRes.status).toBe(200);
      const parsed = JSON.parse(okRes.body) as {
        requested: number;
        found: number;
        missing: number;
      };
      expect(parsed.requested).toBe(3);
      expect(parsed.found).toBe(2);
      expect(parsed.missing).toBe(1);

      const badRes = await new Promise<number>((resolve, reject) => {
        http
          .get(`http://127.0.0.1:${port}/api/v1/sections/batch`, (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode ?? 0));
          })
          .on('error', reject);
      });
      expect(badRes).toBe(400);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
