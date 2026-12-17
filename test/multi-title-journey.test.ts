import { existsSync } from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { main, type MainIO } from '../src/cli.js';
import { loadConfig } from '../src/config.js';
import { ensureIndex } from '../src/commands/ensure-index.js';
import { UI_JS } from '../src/titan/ui.js';
import { corpusHash } from '../src/core/changes.js';
import { CFRService } from '../src/core/service.js';
import { createHttpServer } from '../src/titan/http-server.js';
import { createTestLogger, makeSection, openTempStore } from './helpers.js';

/**
 * Offline multi-title researcher journey (issue #360).
 *
 * A pinned saved index holds Title 38, Title 12 (Part 1026), and Title 48
 * (hyphenated FAR § 52.219-9, plus a part-disambiguated duplicate). The
 * journey goes from a CLI search → saved snapshot export + verify → web
 * search → provision open (title, date, and dated source URL intact) →
 * missing/stale evidence visibly surfaced, with zero network calls.
 */
const ISSUE_DATE = '2026-01-01';

const temp = openTempStore({
  issueDate: ISSUE_DATE,
  sections: [
    makeSection({
      title: 38,
      part: '4',
      citation: '4.125',
      path: '/title:38/chapter:I/part:4',
      heading: 'Diagnosis of mental disorders.',
      text: 'Mental disorder diagnosis criteria.',
    }),
    makeSection({
      title: 12,
      part: '1026',
      citation: '1026.17',
      path: '/title:12/chapter:I/part:1026',
      heading: 'Boundary requirements.',
      text: 'Boundary rules for open-end credit.',
    }),
    makeSection({
      title: 48,
      part: '52',
      citation: '52.219-9',
      path: '/title:48/chapter:I/part:52',
      heading: 'Small business subcontracting program.',
      text: 'Small business subcontracting program requirements.',
    }),
    makeSection({
      title: 48,
      part: '4',
      citation: '4.1 (part 4)',
      path: '/title:48/chapter:I/part:4',
      heading: 'Part 4 duplicate.',
      text: 'Part-scoped duplicate text.',
    }),
  ],
});

// Record per-title receipts so verify checks real provenance, not 'absent'.
for (const title of [38, 12, 48]) {
  temp.store.setMeta(`title.${title}.issue_date`, ISSUE_DATE);
  temp.store.setMeta(`title.${title}.synced_at`, new Date().toISOString());
  temp.store.setMeta(
    `title.${title}.corpus_hash`,
    corpusHash(temp.store.snapshotTextHashes(title)),
  );
}

const service = new CFRService(temp.store, 7);
const snapshotPath = path.join(temp.dir, 'evidence-copy.sqlite');

afterAll(() => {
  temp.cleanup();
});

function cliIo(): { io: MainIO; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      out: (chunk) => out.push(chunk),
      err: (chunk) => err.push(chunk),
      env: {
        CFR_INDEX_PATH: temp.indexPath,
        // Pin the offline title scope so startup readiness does not try to fetch the other 46 titles.
        CFR_TITLES: '38,12,48',
        CFR_AUTO_SYNC: '0',
      },
      logger: createTestLogger(),
    },
  };
}

describe('offline multi-title researcher journey (issue #360)', () => {
  it('finds a hyphenated FAR provision via CLI search and exports + verifies a 3-title snapshot', async () => {
    const search = cliIo();
    expect(await main(['search', 'subcontracting', '--json'], search.io)).toBe(0);
    const hits = JSON.parse(search.out.join('')) as {
      hits: Array<{ title: number; citation: string }>;
    };
    expect(hits.hits.some((hit) => hit.title === 48 && hit.citation === '52.219-9')).toBe(true);

    const exported = cliIo();
    expect(await main(['export', snapshotPath], exported.io)).toBe(0);
    expect(existsSync(snapshotPath)).toBe(true);

    const verified = cliIo();
    expect(await main(['verify', snapshotPath, '--title', 'all'], verified.io)).toBe(0);
    const report = verified.out.join('');
    expect(report).toContain('Title 38');
    expect(report).toContain('Title 12');
    expect(report).toContain('Title 48');
    expect(report.split('corpus receipt: match').length - 1).toBe(3);
  });

  it('carries title, provision identity, issue date, and dated source link through the web app', async () => {
    const server = createHttpServer(new CFRService(temp.store, 7), createTestLogger());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const shell = await (await fetch(`${base}/`)).text();
      expect(shell).toContain('id="search-title"');
      // The copy-citation block is composed in /ui.js from these fields (behavioral VM harness in test/ui.test.ts).
      const uiJs = await (await fetch(`${base}/ui.js`)).text();
      expect(uiJs).toBe(UI_JS);
      expect(uiJs).toContain('citation-block');
      expect(uiJs).toContain('Verify at the indexed revision:');

      const search = (await (await fetch(`${base}/api/v1/search?q=52.219-9`)).json()) as {
        hits: Array<{ title: number; citation: string }>;
      };
      expect(search.hits.some((hit) => hit.title === 48 && hit.citation === '52.219-9')).toBe(true);

      const section = (await (
        await fetch(`${base}/api/v1/sections/${encodeURIComponent('48 CFR 52.219-9')}`)
      ).json()) as {
        title: number;
        citation: string;
        issueDate: string;
        heading: string;
        sourceUrlAtIndexDate: string;
        indexStale: boolean;
      };
      expect(section).toMatchObject({
        title: 48,
        citation: '52.219-9',
        issueDate: ISSUE_DATE,
        heading: 'Small business subcontracting program.',
        sourceUrlAtIndexDate: `https://www.ecfr.gov/on/${ISSUE_DATE}/title-48/section-52.219-9`,
        indexStale: false,
      });
      // Inputs to the UI copy-citation block (behavioral DOM check in test/ui.test.ts 'UI copy-a-citation').
      expect(section.title).toBe(48);
      expect(section.issueDate).toBe(ISSUE_DATE);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('makes CFR_AUTO_SYNC=0 load-bearing on startup when a configured title is stale', async () => {
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    temp.store.setMeta('title.48.synced_at', eightDaysAgo);
    try {
      const staleConfig = loadConfig({
        CFR_INDEX_PATH: temp.indexPath,
        CFR_TITLES: '38,12,48',
        CFR_AUTO_SYNC: '0',
      });
      let clientBuilt = 0;
      const freshness = await ensureIndex(temp.store, staleConfig, createTestLogger(), {
        createEcfr: () => {
          clientBuilt += 1;
          throw new Error('unexpected network client during offline boot');
        },
      });
      // Complete-but-stale index starts 'fresh' with auto-sync off, and never builds an eCFR client.
      expect(freshness).toBe('fresh');
      expect(clientBuilt).toBe(0);
      // Control: with auto-sync ON, the same stale title does trigger the client factory (then degrades to 'stale').
      const onlineAttempt = await ensureIndex(
        temp.store,
        loadConfig({
          CFR_INDEX_PATH: temp.indexPath,
          CFR_TITLES: '38,12,48',
          CFR_AUTO_SYNC: '1',
        }),
        createTestLogger(),
        {
          createEcfr: () => {
            clientBuilt += 1;
            throw new Error('offline control: sync attempted');
          },
        },
      );
      expect(onlineAttempt).toBe('stale');
      expect(clientBuilt).toBe(1);
    } finally {
      temp.store.setMeta('title.48.synced_at', new Date().toISOString());
    }
  });

  it('surfaces missing-link, missing-provision, and stale evidence visibly', () => {
    // Missing exact official link on a part-disambiguated duplicate.
    const duplicate = service.getSection('48 CFR 4.1 (part 4)');
    expect(duplicate.sourceUrl).toBeNull();
    expect(duplicate.sourceUrlGap).toMatch(/no exact official link/);

    // Missing provision returns 404 with guidance, never another title's text.
    expect(() => service.getSection('48 CFR 2635.101')).toThrow(/Title 48/);

    // Stale evidence is flagged on the read and in health.
    temp.store.setMeta('title.48.synced_at', '2026-01-01T00:00:00.000Z');
    try {
      const staleRead = service.getSection('52.219-9', 48);
      expect(staleRead.indexStale).toBe(true);
      expect(staleRead.notice).not.toBeNull();
      const health = service.health();
      expect(health.titles?.find((t) => t.title === 48)?.status).toBe('stale');
      expect(health.titles?.find((t) => t.title === 38)?.status).toBe('ready');
      expect(service.status().titles?.find((t) => t.title === 48)?.stale).toBe(true);
    } finally {
      temp.store.setMeta('title.48.synced_at', new Date().toISOString());
    }
  });
});
