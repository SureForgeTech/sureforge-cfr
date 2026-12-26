import { describe, expect, it } from 'vitest';
import { loadConfig, servingTitle } from '../src/config.js';
import { HttpClient, type FetchLike } from '../src/core/http-client.js';
import { EcfrApi } from '../src/core/ecfr.js';
import { CommandError } from '../src/exit-codes.js';
import { CFRService } from '../src/core/service.js';
import { formatCiteCheckReport } from '../src/commands/cite-check.js';
import { createEcfrApi, currentTitles, ensureIndex } from '../src/commands/ensure-index.js';
import { runSyncCommand } from '../src/commands/sync.js';
import { runSyncWorker, syncFor } from '../src/commands/sync-worker.js';
import { createTestLogger, FIXTURE_SECTIONS, makeSection, openTempStore } from './helpers.js';

const MINIMAL_XML = `<ECFR><DIV1 N="38" TYPE="TITLE"><HEAD>T</HEAD><DIV3 N="I" TYPE="CHAPTER"><HEAD>C</HEAD>
<DIV5 N="4" TYPE="PART"><HEAD>P</HEAD><DIV8 N="4.1" TYPE="SECTION"><HEAD>§ 4.1 One.</HEAD><P>Body.</P></DIV8></DIV5>
</DIV3></DIV1></ECFR>`;

const MINIMAL_STRUCTURE = {
  type: 'title',
  identifier: '38',
  label: 'Title 38',
  children: [
    {
      type: 'chapter',
      identifier: 'I',
      label: 'Chapter I',
      children: [
        {
          type: 'part',
          identifier: '4',
          label: 'Part 4',
          children: [{ type: 'section', identifier: '4.1', label: '§ 4.1', children: [] }],
        },
      ],
    },
  ],
};

function offlineEcfr(): EcfrApi {
  const failingFetch: FetchLike = async () => {
    throw new TypeError('network disabled in tests');
  };
  return new EcfrApi(
    new HttpClient({ fetchFn: failingFetch, sleep: async () => undefined, retries: 0 }),
  );
}

function workingEcfr(): EcfrApi {
  const fetchFn: FetchLike = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/titles.json')) {
      return new Response(
        JSON.stringify({
          titles: [
            {
              number: 38,
              name: 'Pensions',
              latest_issue_date: '2026-08-27',
              up_to_date_as_of: '2026-10-09',
              latest_amended_on: null,
            },
          ],
        }),
        { status: 200 },
      );
    }
    if (url.pathname.includes('/structure/'))
      return new Response(JSON.stringify(MINIMAL_STRUCTURE), { status: 200 });
    return new Response(MINIMAL_XML, { status: 200 });
  };
  return new EcfrApi(new HttpClient({ fetchFn, sleep: async () => undefined, retries: 0 }));
}

const TITLE_32_XML = `<ECFR><DIV1 N="32" TYPE="TITLE"><HEAD>Title 32</HEAD><DIV3 N="I" TYPE="CHAPTER"><HEAD>Chapter I</HEAD><DIV5 N="70" TYPE="PART"><HEAD>Part 70</HEAD><DIV8 N="70.1" TYPE="SECTION"><HEAD>§ 70.1 Definitions.</HEAD><P>National defense terms.</P></DIV8></DIV5></DIV3></DIV1></ECFR>`;

const TITLE_32_STRUCTURE = {
  type: 'title',
  identifier: '32',
  label: 'Title 32—National Defense',
  children: [
    {
      type: 'chapter',
      identifier: 'I',
      label: 'Chapter I',
      children: [
        {
          type: 'part',
          identifier: '70',
          label: 'Part 70',
          children: [{ type: 'section', identifier: '70.1', label: '§ 70.1', children: [] }],
        },
      ],
    },
  ],
};

/**
 * Offline stub serving BOTH configured titles — canned answers only, so no
 * test here can reach the network. `failTitle` makes that title's document
 * routes throw (an upstream failure for one title alone), and `fetched`
 * records every pathname the client asked for, so a test can prove which
 * fetches the startup decision actually caused.
 */
function multiTitleFetch(
  options: { readonly failTitle?: number | undefined; readonly fetched?: string[] } = {},
): FetchLike {
  return async (input) => {
    const url = new URL(String(input));
    options.fetched?.push(url.pathname);
    if (url.pathname.endsWith('/titles.json')) {
      return Response.json({
        titles: [
          {
            number: 38,
            name: 'Pensions',
            latest_issue_date: '2026-08-27',
            up_to_date_as_of: '2026-10-09',
            latest_amended_on: null,
          },
          {
            number: 32,
            name: 'National Defense',
            latest_issue_date: '2026-11-06',
            up_to_date_as_of: '2026-11-06',
            latest_amended_on: null,
          },
        ],
      });
    }
    const title32 = url.pathname.includes('title-32');
    if (options.failTitle !== undefined && url.pathname.includes(`title-${options.failTitle}`)) {
      throw new TypeError('network disabled in tests');
    }
    if (url.pathname.includes('/structure/')) {
      return Response.json(title32 ? TITLE_32_STRUCTURE : MINIMAL_STRUCTURE);
    }
    return new Response(title32 ? TITLE_32_XML : MINIMAL_XML, { status: 200 });
  };
}

/** An offline client over {@link multiTitleFetch}. */
function multiTitleEcfr(options: Parameters<typeof multiTitleFetch>[0] = {}): EcfrApi {
  const fetchFn = multiTitleFetch(options);
  return new EcfrApi(new HttpClient({ fetchFn, sleep: async () => undefined, retries: 0 }));
}

/** Seed fixture sections but mark the index as long-stale. */
function seedStale(store: {
  replaceAll: (
    s: readonly (typeof FIXTURE_SECTIONS)[number][],
    d: string,
    m: Record<string, string>,
  ) => void;
}): void {
  store.replaceAll(FIXTURE_SECTIONS, '2026-01-01', {
    issue_date: '2026-01-01',
    synced_at: '2020-01-01T00:00:00.000Z',
    appendices_count: '1',
  });
}

describe('ensureIndex', () => {
  it('fails with guidance when the index is empty and auto-sync is off', async () => {
    const temp = openTempStore({ seed: false });
    try {
      const config = loadConfig({ CFR_AUTO_SYNC: '0', CFR_TITLES: '38' });
      await expect(ensureIndex(temp.store, config, createTestLogger())).rejects.toThrow(
        CommandError,
      );
      await expect(ensureIndex(temp.store, config, createTestLogger())).rejects.toMatchObject({
        exitCode: 3,
      });
      await expect(ensureIndex(temp.store, config, createTestLogger())).rejects.toThrow(
        /cfr-free update/,
      );
    } finally {
      temp.cleanup();
    }
  });

  it('boots a store indexed for a CFR_TITLES list without 38', async () => {
    const temp = openTempStore({
      sections: [makeSection({ title: 32, citation: '70.1', text: 'Title 32 body.' })],
    });
    try {
      const config = loadConfig({ CFR_AUTO_SYNC: '0', CFR_TITLES: '32' });
      // Before the fix this threw exit 3 on every boot: the emptiness test
      // counted Title 38's zero rows instead of the whole store (review
      // finding F3). The store is usable as-is, so the verdict is "fresh"
      // (ensureIndex does not refresh with auto-sync off — same as the
      // seeded-stale case below).
      await expect(ensureIndex(temp.store, config, createTestLogger())).resolves.toBe('fresh');
      const service = new CFRService(temp.store, config.maxAgeDays, undefined, undefined, {
        statusTitle: servingTitle(config.titles),
      });
      expect(service.status().sections).toBe(1);
    } finally {
      temp.cleanup();
    }
  });

  it('starts offline from a usable Title 32-only index without building a client', async () => {
    // Issue #314 acceptance 1: readiness comes from the CONFIGURED title,
    // and an auto-sync-off boot must never reach for the network — the
    // injected client below throws if it is even created.
    const temp = openTempStore({
      sections: [makeSection({ title: 32, citation: '70.1', text: 'Title 32 body.' })],
    });
    try {
      const config = loadConfig({ CFR_AUTO_SYNC: '0', CFR_TITLES: '32' });
      let clients = 0;
      const freshness = await ensureIndex(temp.store, config, createTestLogger(), {
        createEcfr: () => {
          clients += 1;
          throw new Error('a fresh offline boot must not create an eCFR client');
        },
      });
      expect(freshness).toBe('fresh');
      expect(clients).toBe(0);
      expect(temp.store.countSections(32)).toBe(1);
    } finally {
      temp.cleanup();
    }
  });

  it('refreshes a legacy index using the live active catalog and keeps catalog scope offline', async () => {
    const temp = openTempStore();
    try {
      const config = { ...loadConfig({ CFR_TITLES: 'all' }), titles: [35, 38] };
      const fetched: string[] = [];
      const freshness = await ensureIndex(temp.store, config, createTestLogger(), {
        createEcfr: () => multiTitleEcfr({ fetched }),
      });
      expect(freshness).toBe('synced');
      expect(fetched).toContain('/api/versioner/v1/titles.json');
      expect(fetched.some((url) => url.includes('title-32'))).toBe(true);
      expect(fetched.some((url) => url.includes('title-35') || url.includes('title-38'))).toBe(
        false,
      );
      expect(temp.store.activeTitleCatalog()).toEqual([32, 38]);
      const service = new CFRService(temp.store, 7, undefined, undefined, {
        expectedTitles: () => currentTitles(temp.store, config),
      });
      expect(service.status().missingTitles).toEqual([]);
      const offline = await ensureIndex(
        temp.store,
        { ...config, autoSync: false },
        createTestLogger(),
        {
          createEcfr: () => {
            throw new Error('unexpected network refresh');
          },
        },
      );
      expect(offline).toBe('fresh');
    } finally {
      temp.cleanup();
    }
  });

  it('prepares a configured Title 32 missing from a current Title 38 index', async () => {
    // Issue #314 acceptance 2: before the fix this returned 'fresh' with
    // zero clients — the fresh serving title masked the never-indexed
    // configured title, which was then never synced.
    const temp = openTempStore();
    try {
      expect(temp.store.countSections(32)).toBe(0);
      const config = loadConfig({ CFR_AUTO_SYNC: '1', CFR_TITLES: '38,32' });
      const fetched: string[] = [];
      let clients = 0;
      const freshness = await ensureIndex(temp.store, config, createTestLogger(), {
        createEcfr: () => {
          clients += 1;
          return multiTitleEcfr({ fetched });
        },
      });
      expect(freshness).toBe('synced');
      expect(clients).toBe(1);
      // The injected client was used, for Title 32's own endpoints — and
      // only the missing title was synced: no Title 38 document was pulled
      // to prepare it.
      expect(fetched.some((path) => path.includes('title-32'))).toBe(true);
      expect(fetched.some((path) => path.includes('title-38'))).toBe(false);
      expect(temp.store.countSections(32)).toBe(1);
      expect(temp.store.getMeta('title.32.issue_date')).toBe('2026-11-06');
      // The valid Title 38 slice keeps serving, untouched.
      expect(temp.store.countSections(38)).toBe(FIXTURE_SECTIONS.length);
    } finally {
      temp.cleanup();
    }
  });

  it('names a missing configured title without calling the indexed titles empty', async () => {
    // Issue #314 acceptance 3: with auto-sync off the store still starts,
    // the warning names exactly the missing title, and neither the store
    // nor the valid Title 38 is described as empty — and the verdict is
    // NOT 'fresh', so no caller can read "all configured titles present".
    const temp = openTempStore();
    try {
      const config = loadConfig({ CFR_AUTO_SYNC: '0', CFR_TITLES: '38,32' });
      const logger = createTestLogger();
      const freshness = await ensureIndex(temp.store, config, logger);
      expect(freshness).toBe('stale');
      const warnings = logger.records.filter((record) => record.level === 'warn');
      expect(warnings.length).toBeGreaterThan(0);
      // The warning names exactly the missing title, in its own field.
      const gap = warnings.find((record) => record.message.includes('missing from the index'));
      expect(gap, 'a warning must report the gap').toBeDefined();
      expect(gap?.fields?.['titles']).toEqual([32]);
      // Neither the warning nor any other line calls the store empty.
      expect(warnings.map((record) => record.message).join(' ')).not.toMatch(/empty/i);
      expect(temp.store.countSections(38)).toBe(FIXTURE_SECTIONS.length);
    } finally {
      temp.cleanup();
    }
  });

  it('serves the existing index with a warning when the secondary title fails to sync', async () => {
    // Issue #314 acceptance 4, failure half: the injected upstream throws
    // for Title 32 only. Startup must not crash — the already-indexed
    // Title 38 keeps serving, and the warning says which refresh failed.
    const temp = openTempStore();
    try {
      const config = loadConfig({ CFR_AUTO_SYNC: '1', CFR_TITLES: '38,32' });
      // Both titles are due, so Title 38 is refreshed in the same run.
      temp.store.setMeta('synced_at', '2020-01-01T00:00:00.000Z');
      const logger = createTestLogger();
      const freshness = await ensureIndex(temp.store, config, logger, {
        createEcfr: () => multiTitleEcfr({ failTitle: 32 }),
      });
      expect(freshness).toBe('stale');
      const warning = logger.records.find(
        (record) => record.level === 'warn' && record.message.includes('refresh failed'),
      );
      // Only the title that failed is named, not every title attempted.
      expect(warning?.fields).toMatchObject({ titles: [32] });
      expect(JSON.stringify(warning?.fields)).not.toContain('Title 32');
      // The failure was the SECONDARY title's, and it is on the record.
      const errors = logger.records.filter((record) => record.level === 'error');
      expect(JSON.stringify(errors)).toContain('title-32');
      expect(temp.store.countSections(38)).toBe(1);
      expect(temp.store.countSections(32)).toBe(0);
    } finally {
      temp.cleanup();
    }
  });

  it('says a shared reason once when every title fails, and that it was every title', async () => {
    const temp = openTempStore({ seed: false });
    try {
      const working = multiTitleFetch();
      // Readable title list, unreadable documents: the reason names the title.
      const fetchFn: FetchLike = async (input, init) =>
        String(input).includes('/full/')
          ? new Response('<ECFR></ECFR>', { status: 200 })
          : await working(input, init);
      const failure = ensureIndex(temp.store, loadConfig({}), createTestLogger(), {
        createEcfr: () =>
          new EcfrApi(new HttpClient({ fetchFn, sleep: async () => undefined, retries: 0 })),
      });
      await expect(failure).rejects.toThrow(
        /^all 2 titles failed: parsed zero sections for the title — /,
      );
      await expect(failure).rejects.not.toThrow(/zero sections.*zero sections/);
    } finally {
      temp.cleanup();
    }
  });

  it('says a shared reason once, and names both titles, when a third succeeds', async () => {
    const temp = openTempStore();
    try {
      // Due for a refresh, so it is attempted beside two titles eCFR does not list.
      temp.store.setMeta('synced_at', '2020-01-01T00:00:00.000Z');
      const logger = createTestLogger();
      const state = await ensureIndex(temp.store, loadConfig({ CFR_TITLES: '38,40,41' }), logger, {
        createEcfr: () => multiTitleEcfr(),
      });
      expect(state).toBe('stale');
      const warning = logger.records.find((record) => record.message.includes('refresh failed'));
      expect(warning?.fields).toMatchObject({ titles: [40, 41] });
      const message = String((warning?.fields as Record<string, unknown>)['message']);
      expect(message.match(/does not include the title/g)).toHaveLength(1);
      expect(message).not.toMatch(/Title|all 2/);
    } finally {
      temp.cleanup();
    }
  });

  it('names no title when the title list itself could not be read', async () => {
    const temp = openTempStore();
    try {
      temp.store.setMeta('synced_at', '2020-01-01T00:00:00.000Z');
      const logger = createTestLogger();
      expect(
        await ensureIndex(temp.store, loadConfig({}), logger, { createEcfr: offlineEcfr }),
      ).toBe('stale');
      const warning = logger.records.find((record) => record.message.includes('refresh failed'));
      expect(warning?.fields).not.toHaveProperty('titles');
    } finally {
      temp.cleanup();
    }
  });

  it('gives each title its own reason when titles fail for different reasons', async () => {
    const temp = openTempStore({ seed: false });
    try {
      const config = loadConfig({ CFR_AUTO_SYNC: '1', CFR_TITLES: '38,32' });
      const working = multiTitleFetch();
      const fetchFn: FetchLike = async (input, init) => {
        if (String(input).includes('title-32')) throw new TypeError('network disabled in tests');
        if (String(input).includes('title-38')) return new Response('', { status: 404 });
        return await working(input, init);
      };
      const failure = ensureIndex(temp.store, config, createTestLogger(), {
        createEcfr: () =>
          new EcfrApi(new HttpClient({ fetchFn, sleep: async () => undefined, retries: 0 })),
      });
      await expect(failure).rejects.toMatchObject({
        exitCode: 1,
        message:
          'Title 38: could not build the index from eCFR — eCFR answered HTTP 404. ' +
          'Title 32: could not build the index from eCFR — eCFR could not be reached. ' +
          'Check your network connection and try again. ' +
          'Run `cfr-free update` to build the index.',
      });
    } finally {
      temp.cleanup();
    }
  });

  it('storeSummary counts provisions across every indexed title', () => {
    // Independent pin for the emptiness test's other half (review note on
    // the CFR_TITLES=32 boot test): provisions is whole-store, so a store
    // indexed for titles without 38 is not "empty".
    const temp = openTempStore({
      sections: [
        makeSection({ title: 12, citation: '1026.1', text: 'Title 12 body.' }),
        makeSection({ citation: '4.1', text: 'Title 38 body.' }),
      ],
    });
    try {
      const summary = temp.store.storeSummary();
      expect(summary.provisions).toBe(2);
      expect(summary.titles).toEqual([12, 38]);
    } finally {
      temp.cleanup();
    }
  });

  it('keeps preparing the active corpus when the first title fails at startup', async () => {
    const temp = openTempStore({ seed: false });
    try {
      const config = loadConfig({});
      const logger = createTestLogger();
      const state = await ensureIndex(temp.store, config, logger, {
        createEcfr: () => multiTitleEcfr({ failTitle: 32 }),
      });
      expect(state).toBe('stale');
      expect(temp.store.storeSummary().titles).toEqual([38]);
      const incomplete = logger.records.find(({ message }) => message.includes('incomplete'));
      expect(incomplete?.fields).toMatchObject({ titles: [32] });
      // The next start retries that one title: one title is not "all 1 titles".
      await ensureIndex(temp.store, config, logger, {
        createEcfr: () => multiTitleEcfr({ failTitle: 32 }),
      });
      const retried = logger.records.find(({ message }) => message.includes('refresh failed'));
      expect(retried?.fields).toMatchObject({ titles: [32] });
      expect(JSON.stringify(retried?.fields)).not.toContain('all 1');
    } finally {
      temp.cleanup();
    }
  });

  it('fails loudly when the initial sync cannot run', async () => {
    // The error a first-time user is most likely to hit: no network, no
    // index yet. It must say what happened and what to do, and it must not
    // show the upstream path — no user action depends on which endpoint
    // failed, and the raw message is developer-facing.
    const temp = openTempStore({ seed: false });
    try {
      const config = loadConfig({ CFR_AUTO_SYNC: '1', CFR_TITLES: '38' });
      const logger = createTestLogger();
      const failure = ensureIndex(temp.store, config, logger, { createEcfr: offlineEcfr });
      await expect(failure).rejects.toThrow(/could not build the index from eCFR/);
      await expect(failure).rejects.toThrow(/eCFR could not be reached/);
      await expect(failure).rejects.toThrow(/cfr-free update/);
      await expect(failure).rejects.not.toThrow(/\/api\/versioner/);
      // The detail belongs in the log, where an operator can act on it.
      const logged = logger.records.filter((record) => record.level === 'error');
      expect(logged.length).toBeGreaterThan(0);
      expect(logged.map((record) => record.message).join(' ')).toContain('eCFR request failed');
      expect(JSON.stringify(logged)).toContain('/api/versioner');
      // The kind travels with it. The reader's line tells the kinds apart
      // ("eCFR could not be reached" against "eCFR answered, but not with
      // valid JSON"), and the operator's record must say the same thing:
      // a status alone cannot tell an upstream that answered 200 with a
      // page of HTML from one that answered 200 with a body over the cap.
      const fields = logged[logged.length - 1]?.fields as Record<string, unknown> | undefined;
      expect(fields?.['kind']).toBe('transport');
    } finally {
      temp.cleanup();
    }
  });

  it('performs the initial sync when the index is empty', async () => {
    const temp = openTempStore({ seed: false });
    try {
      const config = loadConfig({ CFR_AUTO_SYNC: '1', CFR_TITLES: '38' });
      const freshness = await ensureIndex(temp.store, config, createTestLogger(), {
        createEcfr: workingEcfr,
      });
      expect(freshness).toBe('synced');
      expect(temp.store.countSections()).toBe(1);
    } finally {
      temp.cleanup();
    }
  });

  it('leaves a fresh index alone', async () => {
    const temp = openTempStore();
    try {
      const config = loadConfig({ CFR_AUTO_SYNC: '1', CFR_TITLES: '38' });
      // A failing client proves no sync attempt happens on the fresh path.
      const freshness = await ensureIndex(temp.store, config, createTestLogger(), {
        createEcfr: offlineEcfr,
      });
      expect(freshness).toBe('fresh');
      expect(temp.store.countSections()).toBe(FIXTURE_SECTIONS.length);
    } finally {
      temp.cleanup();
    }
  });

  it('serves stale data with a warning when a refresh fails', async () => {
    const temp = openTempStore();
    try {
      seedStale(temp.store);
      const config = loadConfig({ CFR_AUTO_SYNC: '1', CFR_MAX_AGE_DAYS: '7', CFR_TITLES: '38' });
      const logger = createTestLogger();
      const freshness = await ensureIndex(temp.store, config, logger, { createEcfr: offlineEcfr });
      expect(freshness).toBe('stale');
      expect(
        logger.records.some(
          (record) => record.level === 'warn' && record.message.includes('refresh failed'),
        ),
      ).toBe(true);
      // Stale rows remain readable — no empty window.
      expect(temp.store.countSections()).toBe(FIXTURE_SECTIONS.length);
    } finally {
      temp.cleanup();
    }
  });

  it('refreshes a stale index when sync succeeds', async () => {
    const temp = openTempStore();
    try {
      seedStale(temp.store);
      const config = loadConfig({ CFR_AUTO_SYNC: '1', CFR_TITLES: '38' });
      const freshness = await ensureIndex(temp.store, config, createTestLogger(), {
        createEcfr: workingEcfr,
      });
      expect(freshness).toBe('synced');
      expect(temp.store.countSections()).toBe(1);
      expect(temp.store.getMeta('issue_date')).toBe('2026-10-09');
    } finally {
      temp.cleanup();
    }
  });

  it('keeps an index built for chosen titles at those titles, until all are asked for', async () => {
    const temp = openTempStore({ seed: false });
    try {
      const fetched: string[] = [];
      const deps = { createEcfr: () => multiTitleEcfr({ fetched }) };
      const env = { CFR_INDEX_PATH: temp.indexPath };
      await runSyncCommand(loadConfig(env), createTestLogger(), deps, 38);
      fetched.length = 0;
      // A plain search: CFR_TITLES is not set.
      expect(await ensureIndex(temp.store, loadConfig(env), createTestLogger(), deps)).toBe(
        'fresh',
      );
      expect(fetched).toEqual([]);
      const updated = await runSyncCommand(loadConfig(env), createTestLogger(), deps);
      expect(updated.map(({ title }) => title)).toEqual([38]);
      const all = loadConfig({ ...env, CFR_TITLES: 'all' });
      expect(await ensureIndex(temp.store, all, createTestLogger(), deps)).toBe('synced');
      expect(temp.store.storeSummary().titles).toEqual([32, 38]);
      expect(temp.store.chosenTitles()).toBeUndefined();
    } finally {
      temp.cleanup();
    }
  });

  it('adds a chosen title to the ones an older index holds, but not one that fails', async () => {
    const temp = openTempStore();
    try {
      const deps = { createEcfr: () => multiTitleEcfr() };
      const config = loadConfig({ CFR_INDEX_PATH: temp.indexPath });
      // Title 35 is reserved: eCFR does not list it, so it can never sync.
      const logger = createTestLogger();
      const warned = (): string => logger.records.map(({ message }) => message).join('\n');
      await expect(runSyncCommand(config, logger, deps, 35)).rejects.toThrow();
      expect(temp.store.chosenTitles()).toBeUndefined();
      expect(warned()).toMatch(
        /no choice of titles is saved.*`update --title 35`.*CFR_INDEX_PATH or container/,
      );
      await runSyncCommand(config, createTestLogger(), deps, 32);
      await expect(runSyncCommand(config, logger, deps, 35)).rejects.toThrow();
      expect(temp.store.chosenTitles()).toEqual([32, 38]);
      expect(warned()).toContain('leave out Title 35');
      const updated = await runSyncCommand(config, createTestLogger(), deps);
      expect(updated.map(({ title }) => title)).toEqual([38, 32]);
    } finally {
      temp.cleanup();
    }
  });

  it('names the chosen titles when a search or an untitled citation finds no more', () => {
    const temp = openTempStore();
    try {
      const service = new CFRService(temp.store, 7);
      const held = /holds only CFR Title 38\b.*No other title was checked/;
      expect(service.search({ query: 'zebrafish' }).notice).toBeNull();
      temp.store.markTitlesChosen();
      expect(service.search({ query: 'zebrafish' }).notice).toMatch(held);
      expect(service.search({ query: 'zebrafish', title: 38 }).notice).toBeNull();
      expect(service.search({ query: 'mental disorder' }).notice).toBeNull();
      expect(service.verifyCitations('See § 4.125.').indexNotice).toMatch(held);
      expect(formatCiteCheckReport(service.verifyCitations('See § 99.999.'))).toMatch(held);
      expect(service.verifyCitations('See 38 CFR 4.125.')).not.toHaveProperty('indexNotice');
      expect(service.getSection('4.125').notice).toMatch(held);
      expect(service.getSection('38 CFR 4.125').notice).toBeNull();
      expect(() => service.getSection('99.999')).toThrow(held);
      const [miss] = service.getSectionsBatch(['99.999']).results;
      expect(JSON.stringify(miss)).toMatch(held);
    } finally {
      temp.cleanup();
    }
  });

  it('says that a title a request names is not in the index, whatever else matches', () => {
    const temp = openTempStore();
    try {
      temp.store.markTitlesChosen();
      const service = new CFRService(temp.store, 7);
      const lacks = /CFR Title 32 is not in this index/;
      expect(service.search({ query: '32 CFR 4.125' }).total).toBeGreaterThan(0);
      for (const query of ['32 CFR 4.125', '32 CFR4.125', 'what does 32 CFR 4.125 say']) {
        expect(service.search({ query }).notice).toMatch(lacks);
      }
      expect(service.search({ query: 'mental disorder', title: 32 }).notice).toMatch(lacks);
      for (const query of ['38 CFR 4.125', 'the 38 CFR 4.125-32 CFR clause']) {
        expect(service.search({ query }).notice).toBeNull();
      }
      // A clause in a title the index holds, but a clause it does not hold:
      // the search says the clause was not found rather than answering with
      // keyword noise.
      expect(service.search({ query: '38 CFR 99.999' }).notice).toMatch(
        /Title 38 in this index does not hold 99\.999, so no exact clause was found/,
      );
      expect(service.search({ query: '4.125' }).notice).toMatch(/holds only CFR Title 38/);
      expect(() => service.getSection('32 CFR 4.125')).toThrow(lacks);
      expect(() => service.getSection('9.9 (part 9)')).toThrow(/holds only CFR Title 38/);
      // No link either: eCFR has no page for a title that does not exist.
      const unreal = /^CFR Title 99 does not exist \(titles run from 1 to 50\)$/;
      for (const citation of ['99 CFR 1.1', '99 CFR 4.125', '99 CFR 9.9 (part 9)']) {
        expect(() => service.getSection(citation)).toThrow(unreal);
        expect(service.search({ query: citation }).notice).toMatch(unreal);
      }
    } finally {
      temp.cleanup();
    }
  });

  it('gives no notice when the chosen titles are all the active ones', () => {
    const temp = openTempStore({ seed: false });
    try {
      temp.store.markTitlesChosen();
      const { titles } = loadConfig({});
      temp.store.holdsTitle = (title) => titles.includes(title);
      expect(new CFRService(temp.store, 7).search({ query: 'zebrafish' }).notice).toBeNull();
    } finally {
      temp.cleanup();
    }
  });

  it('names a title an index of every title still lacks', () => {
    const temp = openTempStore();
    try {
      temp.store.markTitlesChosen();
      temp.store.saveActiveTitleCatalog([3, 38]);
      const service = new CFRService(temp.store, 7);
      const lacks = /does not hold CFR Title 3\. That was not checked/;
      expect(service.search({ query: 'zebrafish' }).notice).toMatch(lacks);
      expect(service.getSection('4.125').notice).toMatch(lacks);
      expect(() => service.getSection('99.999')).toThrow(lacks);
      expect(service.verifyCitations('See § 4.125.').indexNotice).toMatch(lacks);
      expect(service.getSection('38 CFR 4.125').notice).toBeNull();
      temp.store.saveActiveTitleCatalog([38]);
      expect(service.search({ query: 'zebrafish' }).notice).toBeNull();
    } finally {
      temp.cleanup();
    }
  });

  it('does not attempt a refresh when auto-sync is disabled', async () => {
    const temp = openTempStore();
    try {
      seedStale(temp.store);
      const config = loadConfig({ CFR_AUTO_SYNC: '0', CFR_TITLES: '38' });
      const freshness = await ensureIndex(temp.store, config, createTestLogger());
      expect(freshness).toBe('fresh');
      expect(temp.store.countSections()).toBe(FIXTURE_SECTIONS.length);
    } finally {
      temp.cleanup();
    }
  });

  it.each(['32,38', 'all'])('keeps finished titles when a build of %s retries', async (titles) => {
    const temp = openTempStore({ seed: false });
    try {
      const fetched: string[] = [];
      const startup = { maxAgeDays: 0, at: Date.now() };
      const data = { indexPath: temp.indexPath, titles, logLevel: 'error', startup };
      const build = (failTitle?: number): Promise<void> =>
        runSyncWorker(data, {
          runSync: syncFor(data, { createEcfr: () => multiTitleEcfr({ failTitle, fetched }) }),
          post: () => undefined,
          onFailure: () => undefined,
        });
      await build(32);
      expect(temp.store.countSections(38)).toBe(1);
      fetched.length = 0;
      await build();
      expect(temp.store.countSections(32)).toBe(1);
      expect(fetched.join()).toContain('title-32');
      expect(fetched.join()).not.toContain('title-38');
    } finally {
      temp.cleanup();
    }
  });

  it('builds a versioned eCFR client', () => {
    expect(createEcfrApi()).toBeInstanceOf(EcfrApi);
  });
});
