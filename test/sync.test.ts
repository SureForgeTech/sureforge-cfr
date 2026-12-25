import { describe, expect, it, vi } from 'vitest';
import { runSyncCommand, SyncBatchError } from '../src/commands/sync.js';
import { loadConfig } from '../src/config.js';
import { corpusHash, hashContent } from '../src/core/changes.js';
import { HttpClient } from '../src/core/http-client.js';
import { EcfrApi } from '../src/core/ecfr.js';
import { syncIndex, SyncError, PARSER_VERSION } from '../src/core/sync.js';
import { Store, StoreError } from '../src/core/store.js';
import { parseTitleXml } from '../src/core/xml.js';
import { createTestLogger, FIXTURE_STRUCTURE, FIXTURE_SECTIONS, openTempStore } from './helpers.js';
import type { FetchLike } from '../src/core/http-client.js';

const ISSUE_DATE = '2026-10-09';

const FULL_XML = `<?xml version="1.0" encoding="UTF-8"?>
<ECFR>
<DIV1 N="38" TYPE="TITLE"><HEAD>Title 38</HEAD>
<DIV3 N="I" TYPE="CHAPTER"><HEAD>Chapter I</HEAD>
<DIV5 N="4" TYPE="PART"><HEAD>Part 4</HEAD>
<DIV8 N="4.125" TYPE="SECTION"><HEAD>§ 4.125 Diagnosis of mental disorders.</HEAD><P>Body text.</P></DIV8>
</DIV5>
<DIV9 N="Appendix A to Part 4" TYPE="APPENDIX"><HEAD>Appendix A to Part 4—Table</HEAD><P>Appendix text.</P></DIV9>
</DIV3>
</ECFR>`;

/**
 * Corrupt payload: a second row with the SAME citation but different
 * content. The sync refuses it before the rebuild — a citation naming two
 * different texts is a human decision, not a silent pick — so nothing
 * reaches the store's `sections.citation TEXT NOT NULL UNIQUE` INSERT.
 */
const DUPLICATE_CITATION_XML = FULL_XML.replace(
  '</DIV5>',
  '<DIV8 N="4.125" TYPE="SECTION"><HEAD>§ 4.125 Duplicate row.</HEAD><P>Duplicate citation row.</P></DIV8></DIV5>',
);

/**
 * One citation naming DIFFERENT texts in DIFFERENT parts (Title 47's
 * "Alphabetical Index" is the measured case): both rows are kept, keyed by
 * a part-scoped citation.
 */
const DISAMBIGUATED_XML = FULL_XML.replace(
  '</DIV5>',
  `</DIV5><DIV5 N="5" TYPE="PART"><HEAD>Part 5</HEAD>
<DIV8 N="4.125" TYPE="SECTION"><HEAD>§ 4.125 A different provision under one citation.</HEAD><P>Different body.</P></DIV8>
</DIV5>`,
);

/**
 * A heterogeneous group that ALSO contains a byte-identical repeat: the
 * part-6 row repeats the part-5 text verbatim. The repeat collapses into
 * the count; the two distinct texts disambiguate by part; parsed and
 * stored rows reconcile.
 */
const HETEROGENEOUS_REPEAT_XML = DISAMBIGUATED_XML.replace(
  '<DIV9 N="Appendix A to Part 4"',
  `<DIV5 N="6" TYPE="PART"><HEAD>Part 6</HEAD>
<DIV8 N="4.125" TYPE="SECTION"><HEAD>§ 4.125 A different provision under one citation.</HEAD><P>Different body.</P></DIV8>
</DIV5>
<DIV9 N="Appendix A to Part 4"`,
);

/**
 * eCFR's real shape for repeated appendices (Title 14's SFARs): the same
 * provision published again, byte-identical, in another part. Sync
 * collapses the repeat — the content lives in the index exactly once.
 */
const REPEATED_IDENTICAL_XML = FULL_XML.replace(
  '</DIV5>',
  '<DIV8 N="4.125" TYPE="SECTION"><HEAD>§ 4.125 Diagnosis of mental disorders.</HEAD><P>Body text.</P></DIV8></DIV5>',
);

interface FetchRouteOptions {
  issueDate?: string | null;
  latestIssueDate?: string | null;
  xml?: string;
  structure?: unknown;
  failFull?: boolean;
}

function makeFetch(options: FetchRouteOptions = {}): FetchLike {
  const issueDate = options.issueDate === undefined ? ISSUE_DATE : options.issueDate;
  return async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/titles.json')) {
      return json({
        titles: [
          // Reserved title with null dates — must not break validation.
          {
            number: 35,
            name: 'Reserved',
            latest_issue_date: null,
            up_to_date_as_of: null,
            latest_amended_on: null,
          },
          {
            number: 38,
            name: 'Pensions, Bonuses, and Veterans\u2019 Relief',
            latest_issue_date:
              options.latestIssueDate === undefined ? '2026-08-27' : options.latestIssueDate,
            up_to_date_as_of: issueDate,
            latest_amended_on: '2026-08-27',
          },
        ],
      });
    }
    if (url.pathname.includes('/structure/')) {
      return json(options.structure ?? FIXTURE_STRUCTURE);
    }
    if (url.pathname.includes('/full/')) {
      if (options.failFull) return new Response('upstream exploded', { status: 500 });
      return new Response(options.xml ?? FULL_XML, {
        status: 200,
        headers: { 'content-type': 'application/xml' },
      });
    }
    return new Response('not found', { status: 404 });
  };
}

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function makeDeps(fetchFn: FetchLike) {
  const temp = openTempStore({ seed: false });
  const logger = createTestLogger();
  const http = new HttpClient({
    fetchFn,
    sleep: async () => undefined,
    retryDelayMs: 0,
    retries: 0,
  });
  return { temp, store: temp.store, logger, ecfr: new EcfrApi(http) };
}

describe('syncIndex', () => {
  it('rebuilds the index and records metadata', async () => {
    const deps = makeDeps(makeFetch());
    try {
      const report = await syncIndex(deps);
      expect(report.issueDate).toBe(ISSUE_DATE);
      expect(report.sections).toBe(1);
      expect(report.appendices).toBe(1);
      expect(report.durationMs).toBeGreaterThanOrEqual(0);
      expect(deps.store.countSections()).toBe(2);
      expect(deps.store.getMeta('issue_date')).toBe(ISSUE_DATE);
      expect(deps.store.getMeta('parser_version')).toBe(PARSER_VERSION);
      expect(deps.store.getMeta('structure_expected_sections')).toBe('2');
      expect(deps.store.getMeta('structure_expected_appendices')).toBe('1');
      expect(JSON.parse(deps.store.getMeta('structure_json') ?? '{}')).toMatchObject({
        type: 'title',
      });
      expect(deps.logger.records.some((record) => record.message === 'index rebuilt')).toBe(true);
    } finally {
      deps.temp.cleanup();
    }
  });

  it('collapses a byte-identical repeat of one provision and counts it', async () => {
    // eCFR publishes some appendices under one citation in several places
    // (Title 14's SFARs: the full text once, identical editorial-note stubs
    // elsewhere). The repeat is collapsed — content lives in the index once.
    const deps = makeDeps(makeFetch({ xml: REPEATED_IDENTICAL_XML }));
    try {
      const report = await syncIndex(deps);
      expect(report.sections).toBe(1);
      expect(report.collapsedDuplicates).toBe(1);
      expect(deps.store.countSections()).toBe(2); // the provision once + the appendix
      expect(
        deps.logger.records.some((record) => record.message === 'duplicate citation collapsed'),
      ).toBe(true);
    } finally {
      deps.temp.cleanup();
    }
  });

  it('disambiguates a citation that names different texts in different parts', async () => {
    // Title 47's "Alphabetical Index" appears once per part, each index
    // different. Both stay reachable under a part-scoped citation — the
    // key shape itself is the invariant: neither text may keep the bare
    // citation (a silent preference).
    const deps = makeDeps(makeFetch({ xml: DISAMBIGUATED_XML }));
    try {
      const report = await syncIndex(deps);
      expect(report.sections).toBe(2);
      expect(report.partDisambiguated).toBe(2);
      expect(report.collapsedDuplicates).toBe(0);
      const citations = deps.store
        .allSections()
        .map((row) => row.citation)
        .sort();
      expect(citations).toEqual(['4.125 (part 4)', '4.125 (part 5)', 'Appendix A to Part 4']);
      expect(
        deps.logger.records.some(
          (record) => record.message === 'duplicate citation disambiguated by part',
        ),
      ).toBe(true);
    } finally {
      deps.temp.cleanup();
    }
  });

  it('counts identical repeats inside a heterogeneous group', async () => {
    // With part and path in the identity (review finding F5), the part-6
    // row is a copy in ANOTHER part, not a repeat: every part keeps its
    // own authority. Reconciliation still holds — 3 parsed, 3 stored.
    const deps = makeDeps(makeFetch({ xml: HETEROGENEOUS_REPEAT_XML }));
    try {
      const report = await syncIndex(deps);
      expect(report.sections).toBe(3);
      expect(report.partDisambiguated).toBe(3);
      expect(report.collapsedDuplicates).toBe(0);
      const citations = deps.store
        .allSections()
        .map((row) => row.citation)
        .sort();
      expect(citations).toEqual([
        '4.125 (part 4)',
        '4.125 (part 5)',
        '4.125 (part 6)',
        'Appendix A to Part 4',
      ]);
    } finally {
      deps.temp.cleanup();
    }
  });

  it('refuses a citation that names two different texts', async () => {
    const deps = makeDeps(makeFetch({ xml: DUPLICATE_CITATION_XML }));
    try {
      await expect(syncIndex(deps)).rejects.toThrow(
        /citation "4\.125" names different texts within part 4 of title 38/,
      );
      expect(deps.store.countSections()).toBe(0);
    } finally {
      deps.temp.cleanup();
    }
  });

  it('does not write retired meta keys', async () => {
    const deps = makeDeps(makeFetch());
    try {
      await syncIndex(deps);
      // getMeta returns null for a missing key (store.ts:609), not undefined.
      expect(deps.store.getMeta('up_to_date_as_of')).toBeNull();
      expect(deps.store.getMeta('title_name')).toBeNull();
      expect(deps.store.getMeta('sections_count')).toBeNull();
      expect(deps.store.getMeta('source')).toBeNull();
    } finally {
      deps.temp.cleanup();
    }
  });

  it('falls back to latest_issue_date when up_to_date_as_of is null', async () => {
    const deps = makeDeps(makeFetch({ issueDate: null }));
    try {
      const report = await syncIndex(deps);
      expect(report.issueDate).toBe('2026-08-27');
    } finally {
      deps.temp.cleanup();
    }
  });

  it('falls back to up_to_date_as_of when latest_issue_date is null', async () => {
    const deps = makeDeps(makeFetch({ latestIssueDate: null }));
    try {
      const report = await syncIndex(deps);
      expect(report.issueDate).toBe(ISSUE_DATE);
    } finally {
      deps.temp.cleanup();
    }
  });

  it('fails hard when the XML contains no sections', async () => {
    const deps = makeDeps(makeFetch({ xml: '<ECFR></ECFR>' }));
    try {
      await expect(syncIndex(deps)).rejects.toThrow(SyncError);
      await expect(syncIndex(deps)).rejects.toThrow(/parsed zero sections/);
      expect(deps.store.countSections()).toBe(0);
    } finally {
      deps.temp.cleanup();
    }
  });

  it('warns when parsed counts drift from the structure tree', async () => {
    const driftingStructure = {
      ...(FIXTURE_STRUCTURE as Record<string, unknown>),
      children: [],
    };
    const deps = makeDeps(makeFetch({ structure: driftingStructure }));
    try {
      await syncIndex(deps);
      expect(
        deps.logger.records.some(
          (record) => record.level === 'warn' && record.message.includes('differ'),
        ),
      ).toBe(true);
      // Expectations are persisted so drift stays visible after the sync.
      expect(deps.store.getMeta('structure_expected_sections')).toBe('0');
      expect(deps.store.getMeta('structure_expected_appendices')).toBe('0');
    } finally {
      deps.temp.cleanup();
    }
  });

  it('propagates upstream failures without touching the index', async () => {
    const deps = makeDeps(makeFetch({ failFull: true }));
    try {
      await expect(syncIndex(deps)).rejects.toThrow(/HTTP 500/);
      expect(deps.store.countSections()).toBe(0);
    } finally {
      deps.temp.cleanup();
    }
  });

  it('rejects invalid issue dates from upstream', async () => {
    const deps = makeDeps(async () =>
      json({
        titles: [
          {
            number: 38,
            name: 'x',
            latest_issue_date: 'not-a-date',
            up_to_date_as_of: 'also-bad',
            latest_amended_on: null,
          },
        ],
      }),
    );
    try {
      await expect(syncIndex(deps)).rejects.toThrow(/invalid date/);
    } finally {
      deps.temp.cleanup();
    }
  });

  it('fails when title 38 is missing upstream', async () => {
    const deps = makeDeps(async () =>
      json({
        titles: [
          {
            number: 1,
            name: 'general',
            latest_issue_date: ISSUE_DATE,
            up_to_date_as_of: ISSUE_DATE,
            latest_amended_on: null,
          },
        ],
      }),
    );
    try {
      await expect(syncIndex(deps)).rejects.toThrow(/does not include title 38/);
    } finally {
      deps.temp.cleanup();
    }
  });

  it('fails when title 38 has no usable dates upstream', async () => {
    const deps = makeDeps(async () =>
      json({
        titles: [
          {
            number: 38,
            name: 'x',
            latest_issue_date: null,
            up_to_date_as_of: null,
            latest_amended_on: null,
          },
        ],
      }),
    );
    try {
      await expect(syncIndex(deps)).rejects.toThrow(/no issue date for title 38/);
    } finally {
      deps.temp.cleanup();
    }
  });
});

describe('Store.open failures', () => {
  it('is re-exported for consumers', () => {
    expect(StoreError).toBeDefined();
  });
});

function makeEcfr(fetchFn: FetchLike): EcfrApi {
  return new EcfrApi(
    new HttpClient({ fetchFn, sleep: async () => undefined, retryDelayMs: 0, retries: 0 }),
  );
}

describe('syncIndex change reporting', () => {
  it('records a baseline on the first sync', async () => {
    const deps = makeDeps(makeFetch());
    try {
      const report = await syncIndex(deps);
      expect(report.changes).toEqual({ changed: 0, added: 0, removed: 0 });
      const changes = JSON.parse(deps.store.getMeta('last_changes') ?? '{}') as {
        baseline: boolean;
        changedCitations: string[];
        fromIssueDate: string | null;
      };
      expect(changes.baseline).toBe(true);
      expect(changes.changedCitations).toEqual([]);
      expect(changes.fromIssueDate).toBeNull();
    } finally {
      deps.temp.cleanup();
    }
  });

  it('reports a heading-only amendment as changed (M2(b))', async () => {
    // The retitle case: the body is identical, the heading is not. A
    // text-only comparison reported this as "no provision changes".
    const temp = openTempStore({ seed: false });
    const logger = createTestLogger();
    const retitledXml = FULL_XML.replace(
      '<HEAD>§ 4.125 Diagnosis of mental disorders.</HEAD>',
      '<HEAD>§ 4.125 Diagnosis of mental and behavioral disorders.</HEAD>',
    );
    try {
      await syncIndex({ ecfr: makeEcfr(makeFetch()), store: temp.store, logger });
      const report = await syncIndex({
        ecfr: makeEcfr(makeFetch({ xml: retitledXml })),
        store: temp.store,
        logger,
      });
      expect(report.changes.changed).toBe(1);
      expect(report.changes.added).toBe(0);
      expect(report.changes.removed).toBe(0);
      // The citation lists live in the persisted change report (the returned
      // summary carries the counts), as in the baseline test above.
      const changes = JSON.parse(temp.store.getMeta('last_changes') ?? '{}') as {
        changedCitations: string[];
      };
      expect(changes.changedCitations).toEqual(['4.125']);
    } finally {
      temp.cleanup();
    }
  });

  it('diffs amended, added and removed provisions across syncs', async () => {
    const temp = openTempStore({ seed: false });
    const logger = createTestLogger();
    const secondXml = FULL_XML.replace('<P>Body text.</P>', '<P>Body text, amended.</P>')
      .replace(
        '</DIV5>',
        '<DIV8 N="4.126" TYPE="SECTION"><HEAD>§ 4.126 Newly added.</HEAD><P>New.</P></DIV8></DIV5>',
      )
      .replace(/<DIV9[\s\S]*?<\/DIV9>/, '');
    try {
      await syncIndex({ ecfr: makeEcfr(makeFetch()), store: temp.store, logger });
      const report = await syncIndex({
        ecfr: makeEcfr(makeFetch({ xml: secondXml })),
        store: temp.store,
        logger,
      });
      expect(report.changes).toEqual({ changed: 1, added: 1, removed: 1 });
      const changes = JSON.parse(temp.store.getMeta('last_changes') ?? '{}') as {
        baseline: boolean;
        changed: number;
        changedCitations: string[];
        addedCitations: string[];
        removedCitations: string[];
        fromIssueDate: string | null;
        toIssueDate: string;
        parserChanged: boolean;
      };
      expect(changes.baseline).toBe(false);
      expect(changes.changedCitations).toEqual(['4.125']);
      expect(changes.addedCitations).toEqual(['4.126']);
      expect(changes.removedCitations).toEqual(['Appendix A to Part 4']);
      expect(changes.fromIssueDate).toBe(ISSUE_DATE);
      expect(changes.toIssueDate).toBe(ISSUE_DATE);
      expect(changes.parserChanged).toBe(false);
    } finally {
      temp.cleanup();
    }
  });

  it('rolls the rebuild back atomically so index and change report stay coherent', async () => {
    const temp = openTempStore({ seed: false });
    const logger = createTestLogger();
    try {
      // 1) First successful sync — baseline report committed.
      await syncIndex({ ecfr: makeEcfr(makeFetch()), store: temp.store, logger });
      const beforeIssueDate = temp.store.getMeta('issue_date');
      const beforeChanges = temp.store.getMeta('last_changes');
      const beforeSyncedAt = temp.store.getMeta('synced_at');
      const beforeCount = temp.store.countSections();
      expect(beforeIssueDate).toBe(ISSUE_DATE);
      expect(beforeCount).toBe(2);

      // 2) Failure BEFORE the rebuild (a citation naming two different
      //    texts is refused up front) → nothing is written; no partial
      //    state may be observable.
      await expect(
        syncIndex({
          ecfr: makeEcfr(makeFetch({ issueDate: '2026-10-16', xml: DUPLICATE_CITATION_XML })),
          store: temp.store,
          logger,
        }),
      ).rejects.toThrow(/citation "4\.125" names different texts within part 4 of title 38/);

      // Same handle: previous index and previous report intact, untouched.
      expect(temp.store.getMeta('issue_date')).toBe(beforeIssueDate);
      expect(temp.store.getMeta('last_changes')).toBe(beforeChanges);
      expect(temp.store.getMeta('synced_at')).toBe(beforeSyncedAt);
      expect(temp.store.countSections()).toBe(beforeCount);

      // A subsequent store on the SAME file sees the same previous state.
      temp.store.close();
      const reopened = Store.open(temp.indexPath);
      try {
        expect(reopened.getMeta('issue_date')).toBe(ISSUE_DATE);
        expect(reopened.getMeta('last_changes')).toBe(beforeChanges);
        expect(reopened.countSections()).toBe(beforeCount);

        // 3) Corrective sync on clean (amended) data: the committed triplet
        //    (issue_date, synced_at, last_changes) is coherent — the report
        //    can never be orphaned from the index it describes.
        const amendedXml = FULL_XML.replace('<P>Body text.</P>', '<P>Body text, amended.</P>')
          .replace(
            '</DIV5>',
            '<DIV8 N="4.126" TYPE="SECTION"><HEAD>§ 4.126 Newly added.</HEAD><P>New.</P></DIV8></DIV5>',
          )
          .replace(/<DIV9[\s\S]*?<\/DIV9>/, '');
        const report = await syncIndex({
          ecfr: makeEcfr(makeFetch({ issueDate: '2026-10-16', xml: amendedXml })),
          store: reopened,
          logger,
        });
        expect(report.issueDate).toBe('2026-10-16');
        expect(reopened.getMeta('issue_date')).toBe('2026-10-16');
        expect(reopened.getMeta('synced_at')).not.toBe(beforeSyncedAt);
        const after = JSON.parse(reopened.getMeta('last_changes') ?? '{}') as {
          baseline: boolean;
          changed: number;
          added: number;
          removed: number;
          fromIssueDate: string | null;
          toIssueDate: string;
          parserChanged: boolean;
        };
        expect(after.baseline).toBe(false);
        expect(after.fromIssueDate).toBe(ISSUE_DATE);
        expect(after.toIssueDate).toBe('2026-10-16');
        expect(after.parserChanged).toBe(false);
        expect({ changed: after.changed, added: after.added, removed: after.removed }).toEqual(
          report.changes,
        );
        expect(report.changes).toEqual({ changed: 1, added: 1, removed: 1 });
      } finally {
        reopened.close();
      }
    } finally {
      temp.cleanup();
    }
  });

  it('commits last_changes inside the rebuild transaction, not as a second write', async () => {
    const deps = makeDeps(makeFetch());
    try {
      const replace = vi.spyOn(deps.store, 'replaceTitleWithBaseline');
      const setMeta = vi.spyOn(deps.store, 'setMeta');
      await syncIndex(deps);
      expect(replace).toHaveBeenCalledTimes(1);
      // The report is a field of the SAME meta object the rebuild commits.
      const meta = replace.mock.calls[0]?.[3] ?? {};
      expect(Object.keys(meta)).toContain('last_changes');
      expect(meta.last_changes).toBe(deps.store.getMeta('last_changes'));
      // The per-title copy rides the same object, stamped for Title 38.
      expect(Object.keys(meta)).toContain('title.38.last_changes');
      expect(meta['title.38.last_changes']).toBe(deps.store.getMeta('title.38.last_changes'));
      // No separate post-commit write could orphan it from the new index.
      expect(setMeta.mock.calls.some(([key]) => key === 'last_changes')).toBe(false);
      replace.mockRestore();
      setMeta.mockRestore();
    } finally {
      deps.temp.cleanup();
    }
  });

  it('snapshots the baseline inside the rebuild transaction (interleaving regression)', async () => {
    const temp = openTempStore({ seed: false });
    const logger = createTestLogger();
    try {
      // 1) Baseline sync at issue date A succeeds and records a baseline report.
      await syncIndex({ ecfr: makeEcfr(makeFetch()), store: temp.store, logger });
      const first = JSON.parse(temp.store.getMeta('last_changes') ?? '{}') as {
        baseline: boolean;
        fromIssueDate: string | null;
      };
      expect(first.baseline).toBe(true);
      expect(first.fromIssueDate).toBeNull();

      // 2) Simulate a concurrent writer committing into the window between a
      //    pre-transaction snapshot and BEGIN IMMEDIATE: the spy fires exactly
      //    at transaction entry and overwrites the title's issue date there.
      //    With a PRE-transaction snapshot the report would still carry issue
      //    date A; with the snapshot INSIDE the transaction it sees the
      //    interleaved write. (The per-title key is the canonical baseline
      //    record; the legacy global key is its Title-38-era fallback.)
      let fired = false;
      const original = temp.store.transaction.bind(temp.store);
      const spy = vi.spyOn(temp.store, 'transaction').mockImplementation((fn) => {
        if (!fired) {
          fired = true;
          temp.store.setMeta('title.38.issue_date', 'SENTINEL');
        }
        original(fn);
      });

      // 3) Second sync (issue date B) — runs the same code path as a real
      //    concurrent `cfr-free update` would after the interleave above.
      const report = await syncIndex({
        ecfr: makeEcfr(makeFetch({ issueDate: '2026-10-16' })),
        store: temp.store,
        logger,
      });
      spy.mockRestore();
      expect(fired).toBe(true);

      // 4) The committed report must describe the state the rebuild ACTUALLY
      //    replaced — the interleaved live index — not a stale pre-tx snapshot.
      const changes = JSON.parse(temp.store.getMeta('last_changes') ?? '{}') as {
        baseline: boolean;
        fromIssueDate: string | null;
        toIssueDate: string;
        changed: number;
        added: number;
        removed: number;
      };
      expect(changes.fromIssueDate).toBe('SENTINEL');
      expect(changes.baseline).toBe(false);
      expect(changes.toIssueDate).toBe('2026-10-16');
      expect(report.issueDate).toBe('2026-10-16');
      expect({ changed: changes.changed, added: changes.added, removed: changes.removed }).toEqual(
        report.changes,
      );
    } finally {
      temp.cleanup();
    }
  });

  it('leaves no state at all when the very first rebuild is refused', async () => {
    const deps = makeDeps(makeFetch({ issueDate: '2026-10-16', xml: DUPLICATE_CITATION_XML }));
    try {
      await expect(syncIndex(deps)).rejects.toThrow(
        /citation "4\.125" names different texts within part 4 of title 38/,
      );
      // The refusal fires before the rebuild begins: the failed sync leaves
      // neither rows nor meta behind.
      expect(deps.store.countSections()).toBe(0);
      expect(deps.store.getMeta('issue_date')).toBeNull();
      expect(deps.store.getMeta('last_changes')).toBeNull();
      expect(deps.store.getMeta('synced_at')).toBeNull();
      // The receipt (SPEC §4) is part of "no state at all": a failed first
      // rebuild must not leave one behind either.
      expect(deps.store.getMeta('corpus_hash')).toBeNull();
    } finally {
      deps.temp.cleanup();
    }
  });
});

describe('Store.replaceAllWithBaseline', () => {
  it('runs the baseline callback inside the transaction, before the wipe', () => {
    const temp = openTempStore(); // seeded: 4 fixture sections, issue_date 2026-10-09
    try {
      expect(temp.store.countSections()).toBe(4);
      const seen = temp.store.replaceAllWithBaseline(
        FIXTURE_SECTIONS.slice(0, 1),
        '2026-10-16',
        { issue_date: '2026-10-16', synced_at: 'later' },
        (snapshot) => {
          // Chosen ordering: callback runs BEFORE the DELETE — the baseline
          // must still see the outgoing rows it is describing.
          const countAtSnapshot = snapshot.countSections();
          const issueDateAtSnapshot = snapshot.getMeta('issue_date');
          // A write performed here participates in the SAME transaction as
          // the rebuild: it must be visible only after the COMMIT.
          snapshot.setMeta('baseline_probe', 'inside-tx');
          return {
            countAtSnapshot,
            issueDateAtSnapshot,
            probe: snapshot.getMeta('baseline_probe'),
          };
        },
      );
      // Snapshot saw the OUTGOING index, not the new one.
      expect(seen.countAtSnapshot).toBe(4);
      expect(seen.issueDateAtSnapshot).toBe('2026-10-09');
      expect(seen.probe).toBe('inside-tx');
      // The rebuild committed...
      expect(temp.store.countSections()).toBe(1);
      expect(temp.store.getMeta('issue_date')).toBe('2026-10-16');
      // ...and the callback's own write rode the SAME commit.
      expect(temp.store.getMeta('baseline_probe')).toBe('inside-tx');
      // The callback's return value is handed back to the caller.
      expect(seen.countAtSnapshot).not.toBe(temp.store.countSections());
    } finally {
      temp.cleanup();
    }
  });

  it('rolls back wipe, meta and callback writes together when the callback throws', () => {
    const temp = openTempStore(); // seeded: 4 fixture sections, issue_date 2026-10-09
    try {
      expect(() =>
        temp.store.replaceAllWithBaseline([], '2026-10-16', { issue_date: '2026-10-16' }, () => {
          throw new Error('baseline failed');
        }),
      ).toThrow('baseline failed');
      // If the callback ran OUTSIDE the transaction its effects (or the
      // wipe) would survive; none do — proof it is part of the BEGIN
      // IMMEDIATE…COMMIT unit.
      expect(temp.store.countSections()).toBe(4);
      expect(temp.store.getMeta('issue_date')).toBe('2026-10-09');
      expect(temp.store.getMeta('baseline_probe')).toBeNull();
    } finally {
      temp.cleanup();
    }
  });

  it('commits baseline-written meta keys in the same rebuild (last_changes rides)', () => {
    const temp = openTempStore({ seed: false });
    try {
      const meta: Record<string, string> = { issue_date: '2026-10-16' };
      const changes = temp.store.replaceAllWithBaseline(
        FIXTURE_SECTIONS.slice(0, 1),
        '2026-10-16',
        meta,
        () => {
          const built = '{"fromIssueDate":"2026-10-09","baseline":false}';
          // Mirrors syncIndex: the report is derived from the in-tx
          // snapshot and injected into the SAME meta object the rebuild
          // upserts.
          meta.last_changes = built;
          return built;
        },
      );
      expect(changes).toBe(meta.last_changes);
      expect(temp.store.getMeta('last_changes')).toBe(changes);
      expect(temp.store.getMeta('issue_date')).toBe('2026-10-16');
    } finally {
      temp.cleanup();
    }
  });

  it('keeps a stale receipt behind when the rebuild writes no receipt (SPEC §4)', () => {
    // Seeded with a SUBSET of the fixture corpus, so the rebuild that writes
    // the full set visibly moves the rows instead of rewriting them in place.
    const temp = openTempStore({ sections: FIXTURE_SECTIONS.slice(0, 2) });
    try {
      const countBefore = temp.store.countSections();
      // A receipt from an earlier, receipt-bearing rebuild.
      const priorCorpusHash = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      temp.store.setMeta('corpus_hash', priorCorpusHash);
      const prior = temp.store.getMeta('corpus_hash');
      expect(prior).toBe(priorCorpusHash);

      // A build that predates the receipt: it writes only the meta keys it
      // knows, and corpus_hash is not one of them.
      const outgoing = temp.store.replaceAllWithBaseline(
        FIXTURE_SECTIONS,
        '2026-10-16',
        { issue_date: '2026-10-16', synced_at: 'later' },
        (snapshot) => {
          // The baseline of that build describes the outgoing rows and knows
          // nothing about a corpus hash.
          return snapshot.countSections();
        },
      );
      expect(outgoing).toBe(countBefore);

      // The rows moved on...
      expect(temp.store.countSections()).toBe(FIXTURE_SECTIONS.length);
      expect(temp.store.countSections()).not.toBe(countBefore);
      expect(temp.store.getMeta('issue_date')).toBe('2026-10-16');
      expect(temp.store.getSection('4.125', 'section')?.issueDate).toBe('2026-10-16');
      // ...but the stale receipt stayed behind (SPEC §4): the rebuild does
      // not clear the meta keys it does not know, so the previous receipt
      // survives until a receipt-bearing build re-syncs.
      expect(temp.store.getMeta('corpus_hash')).toBe(prior);
    } finally {
      temp.cleanup();
    }
  });

  it('reports provisions whose image content is not included (P1-01)', async () => {
    // A corpus whose provisions carry eCFR graphics: the count must be
    // derived from the parsed corpus, and persisted, so a fresh index never
    // implies complete textual coverage (review finding P1-01).
    const xml = FULL_XML.replace(
      '</DIV5>',
      '<DIV8 N="4.85" TYPE="SECTION"><HEAD>&#xA7; 4.85 Evaluation of hearing impairment.</HEAD>' +
        '<P>(a) An examination for hearing impairment.</P>' +
        '<img src="/graphics/er11my99.005.gif"/>' +
        '<img src="/graphics/er11my99.006.gif"/>' +
        '</DIV8></DIV5>',
    );
    const deps = makeDeps(makeFetch({ xml }));
    try {
      const report = await syncIndex(deps);
      expect(report.imageContentSections).toBe(1);
      expect(deps.store.getMeta('image_content_sections')).toBe('1');
      // The unaffected provision is not counted.
      const stored = deps.store.getSection('4.85', 'section');
      expect(stored?.text).toContain('[image content not included: /graphics/er11my99.005.gif]');
    } finally {
      deps.temp.cleanup();
    }
  });

  it('reports zero image-content provisions for a text-only corpus', async () => {
    const deps = makeDeps(makeFetch());
    try {
      const report = await syncIndex(deps);
      expect(report.imageContentSections).toBe(0);
      expect(deps.store.getMeta('image_content_sections')).toBe('0');
    } finally {
      deps.temp.cleanup();
    }
  });
});

describe('syncIndex corpus receipt', () => {
  it('records the receipt as a 64-char hex hash describing the corpus', async () => {
    const deps = makeDeps(makeFetch());
    try {
      const report = await syncIndex(deps);
      const stored = deps.store.getMeta('corpus_hash');
      expect(stored).toMatch(/^[0-9a-f]{64}$/);
      expect(report.corpusHash).toBe(stored);
      // The receipt is the hash of THIS corpus: recomputed independently
      // from the parsed XML, it must match what the rebuild recorded.
      const expected = corpusHash(
        new Map(
          parseTitleXml(FULL_XML).map((section) => [
            section.citation,
            hashContent(section.text, section.heading),
          ]),
        ),
      );
      expect(stored).toBe(expected);
    } finally {
      deps.temp.cleanup();
    }
  });

  it('is identical for two rebuilds of the same corpus and differs for an amended body', async () => {
    const temp = openTempStore({ seed: false });
    const logger = createTestLogger();
    try {
      await syncIndex({ ecfr: makeEcfr(makeFetch()), store: temp.store, logger });
      const first = temp.store.getMeta('corpus_hash');
      expect(first).toMatch(/^[0-9a-f]{64}$/);

      // The same corpus again: the receipt must not move (it depends on the
      // content, not on the sync time or the rebuild).
      await syncIndex({ ecfr: makeEcfr(makeFetch()), store: temp.store, logger });
      expect(temp.store.getMeta('corpus_hash')).toBe(first);

      // One amended character in one provision: the receipt must move.
      const amendedXml = FULL_XML.replace('<P>Body text.</P>', '<P>Body text, amended.</P>');
      const report = await syncIndex({
        ecfr: makeEcfr(makeFetch({ xml: amendedXml })),
        store: temp.store,
        logger,
      });
      expect(report.corpusHash).not.toBe(first);
      expect(temp.store.getMeta('corpus_hash')).toBe(report.corpusHash);
    } finally {
      temp.cleanup();
    }
  });

  it('commits the receipt inside the rebuild transaction, not as a second write', async () => {
    const deps = makeDeps(makeFetch());
    try {
      const replace = vi.spyOn(deps.store, 'replaceTitleWithBaseline');
      const setMeta = vi.spyOn(deps.store, 'setMeta');
      await syncIndex(deps);
      expect(replace).toHaveBeenCalledTimes(1);
      // The receipt is a field of the SAME meta object the rebuild commits.
      const meta = replace.mock.calls[0]?.[3] ?? {};
      expect(Object.keys(meta)).toContain('corpus_hash');
      expect(meta.corpus_hash).toBe(deps.store.getMeta('corpus_hash'));
      expect(Object.keys(meta)).toContain('title.38.corpus_hash');
      // No separate post-commit write could orphan it from the new index.
      expect(setMeta.mock.calls.some(([key]) => key === 'corpus_hash')).toBe(false);
      replace.mockRestore();
      setMeta.mockRestore();
    } finally {
      deps.temp.cleanup();
    }
  });
});

const TITLE_32_ISSUE_DATE = '2026-11-06';

const TITLE_32_XML = `<?xml version="1.0" encoding="UTF-8"?>
<ECFR>
<DIV1 N="32" TYPE="TITLE"><HEAD>Title 32—National Defense</HEAD>
<DIV3 N="I" TYPE="CHAPTER"><HEAD>Chapter I</HEAD>
<DIV5 N="70" TYPE="PART"><HEAD>Part 70</HEAD>
<DIV8 N="70.3" TYPE="SECTION"><HEAD>§ 70.3 Definitions.</HEAD><P>National defense terms.</P></DIV8>
</DIV5>
</DIV3>
</DIV1></ECFR>`;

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
          children: [{ type: 'section', identifier: '70.3', label: '§ 70.3', children: [] }],
        },
      ],
    },
  ],
};

interface TitleFetchOptions {
  /** Replace the Title 32 full-title body (a second sync's amendment). */
  title32Xml?: string;
  /** Fail the Title 32 full-title fetch with HTTP 500. */
  failTitle32Full?: boolean;
}

/**
 * A stub eCFR that serves BOTH titles: titles.json carries schedule entries
 * for 38 and 32, and the structure/full routes answer per `title-N` path
 * segment. Proves syncIndex resolves title-scoped URLs end to end.
 */
function makeTitleFetch(options: TitleFetchOptions = {}): FetchLike {
  return async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/titles.json')) {
      return json({
        titles: [
          {
            number: 35,
            name: 'Reserved',
            latest_issue_date: null,
            up_to_date_as_of: null,
            latest_amended_on: null,
          },
          {
            number: 32,
            name: 'National Defense',
            latest_issue_date: TITLE_32_ISSUE_DATE,
            up_to_date_as_of: TITLE_32_ISSUE_DATE,
            latest_amended_on: TITLE_32_ISSUE_DATE,
          },
          {
            number: 38,
            name: 'Pensions, Bonuses, and Veterans\u2019 Relief',
            latest_issue_date: '2026-08-27',
            up_to_date_as_of: ISSUE_DATE,
            latest_amended_on: '2026-08-27',
          },
        ],
      });
    }
    if (url.pathname.includes('/structure/')) {
      return json(url.pathname.includes('title-32') ? TITLE_32_STRUCTURE : FIXTURE_STRUCTURE);
    }
    if (url.pathname.includes('/full/')) {
      if (url.pathname.includes('title-32')) {
        if (options.failTitle32Full) return new Response('upstream exploded', { status: 500 });
        return new Response(options.title32Xml ?? TITLE_32_XML, {
          status: 200,
          headers: { 'content-type': 'application/xml' },
        });
      }
      return new Response(FULL_XML, {
        status: 200,
        headers: { 'content-type': 'application/xml' },
      });
    }
    return new Response('not found', { status: 404 });
  };
}

describe('sync command title selection', () => {
  it('syncs a selected title and keeps the other authority in the index', async () => {
    const temp = openTempStore();
    try {
      const config = loadConfig({ CFR_INDEX_PATH: temp.indexPath });
      const reports = await runSyncCommand(
        config,
        createTestLogger(),
        { createEcfr: () => makeEcfr(makeTitleFetch()) },
        32,
      );
      expect(reports.map(({ title }) => title)).toEqual([32]);
      expect(temp.store.storeSummary().titles).toEqual([32, 38]);
    } finally {
      temp.cleanup();
    }
  });

  it('reports partial progress for an explicit multi-title list', async () => {
    const temp = openTempStore({ seed: false });
    try {
      const config = loadConfig({ CFR_INDEX_PATH: temp.indexPath, CFR_TITLES: '32,38' });
      await expect(
        runSyncCommand(config, createTestLogger(), {
          createEcfr: () => makeEcfr(makeTitleFetch({ failTitle32Full: true })),
        }),
      ).rejects.toMatchObject({ reports: [{ title: 38 }], failures: [{ title: 32 }] });
      expect(temp.store.storeSummary().titles).toEqual([38]);
    } finally {
      temp.cleanup();
    }
  });

  it('says in plain words that the title list could not be reached', async () => {
    const temp = openTempStore({ seed: false });
    try {
      const logger = createTestLogger();
      const run = runSyncCommand(loadConfig({ CFR_INDEX_PATH: temp.indexPath }), logger, {
        createEcfr: () =>
          makeEcfr(async () => {
            throw new TypeError('fetch failed');
          }),
      });
      // The refresh worker passes on only this message.
      await expect(run).rejects.toThrow(/eCFR could not be reached/);
      await expect(run).rejects.not.toThrow(/\/api\/versioner/);
      expect(JSON.stringify(logger.records)).toContain('/api/versioner');
    } finally {
      temp.cleanup();
    }
  });

  it('skips reserved titles and reports failures with completed titles', async () => {
    const temp = openTempStore({ seed: false });
    try {
      const config = loadConfig({ CFR_INDEX_PATH: temp.indexPath });
      const run = runSyncCommand(config, createTestLogger(), {
        createEcfr: () => makeEcfr(makeTitleFetch({ failTitle32Full: true })),
      });
      await expect(run).rejects.toBeInstanceOf(SyncBatchError);
      // The refresh worker passes on only this message, so it carries the reason.
      await expect(run).rejects.toThrow(/Title 32: could not build the index from eCFR/);
      await expect(run).rejects.toMatchObject({
        reports: [{ title: 38 }],
        failures: [{ title: 32 }],
      });
      expect(temp.store.storeSummary().titles).toEqual([38]);
      expect(temp.store.activeTitleCatalog()).toEqual([32, 38]);
    } finally {
      temp.cleanup();
    }
  });
});

describe('syncIndex multi-title (Title 32)', () => {
  it('stores title-32 rows and per-title meta without touching title 38 or the global keys', async () => {
    const temp = openTempStore(); // seeded: 4 fixture rows + global meta, all Title 38
    const logger = createTestLogger();
    try {
      const report = await syncIndex({
        ecfr: makeEcfr(makeTitleFetch()),
        store: temp.store,
        logger,
        title: 32,
      });
      expect(report.title).toBe(32);
      expect(report.issueDate).toBe(TITLE_32_ISSUE_DATE);
      expect(report.sections).toBe(1);
      // The seeded Title 38 rows survived the scoped rebuild.
      expect(temp.store.countSections()).toBe(FIXTURE_SECTIONS.length);
      expect(temp.store.countSections(32)).toBe(1);
      expect(temp.store.storeSummary().provisions).toBe(FIXTURE_SECTIONS.length + 1);
      const stored32 = temp.store.getSection('70.3', 'section', 32);
      expect(stored32?.title).toBe(32);
      expect(stored32?.issueDate).toBe(TITLE_32_ISSUE_DATE);
      expect(temp.store.getSection('4.125', 'section')).not.toBeNull();
      // Per-title meta keys describe Title 32...
      expect(temp.store.getMeta('title.32.issue_date')).toBe(TITLE_32_ISSUE_DATE);
      expect(temp.store.getMeta('title.32.appendices_count')).toBe('0');
      expect(temp.store.getMeta('title.32.structure_expected_sections')).toBe('1');
      expect(temp.store.getMeta('title.32.structure_expected_appendices')).toBe('0');
      expect(
        (
          JSON.parse(temp.store.getMeta('title.32.structure_json') ?? '{}') as {
            identifier: string;
          }
        ).identifier,
      ).toBe('32');
      expect(temp.store.getMeta('title.32.corpus_hash')).toMatch(/^[0-9a-f]{64}$/);
      expect(temp.store.getMeta('title.32.last_changes')).not.toBeNull();
      expect(temp.store.getMeta('title.32.parser_version')).toBe(PARSER_VERSION);
      // ...and the legacy Title 38 / global keys are exactly as the seed left
      // them: a Title 32 sync must not stomp the Title 38 read surface.
      expect(temp.store.getMeta('issue_date')).toBe('2026-10-09');
      expect(
        (JSON.parse(temp.store.getMeta('structure_json') ?? '{}') as { identifier: string })
          .identifier,
      ).toBe('38');
      expect(temp.store.getMeta('parser_version')).toBe('1');
      expect(temp.store.getMeta('corpus_hash')).toBeNull();
      expect(temp.store.getMeta('last_changes')).toBeNull();
    } finally {
      temp.cleanup();
    }
  });

  it('scopes the change baseline to one title: a sibling title is neither added nor removed', async () => {
    const temp = openTempStore(); // seeded Title 38 rows exist
    const logger = createTestLogger();
    try {
      // First Title 32 sync: baseline against an empty Title 32 slice, NOT
      // against the Title 38 rows that share the table.
      const first = await syncIndex({
        ecfr: makeEcfr(makeTitleFetch()),
        store: temp.store,
        logger,
        title: 32,
      });
      expect(first.changes).toEqual({ changed: 0, added: 0, removed: 0 });
      const baseline = JSON.parse(temp.store.getMeta('title.32.last_changes') ?? '{}') as {
        baseline: boolean;
      };
      expect(baseline.baseline).toBe(true);

      // Second Title 32 sync with one amended provision: exactly one change,
      // zero added/removed — the untouched Title 38 rows in the same table
      // never appear in this title's diff.
      const amended = TITLE_32_XML.replace(
        '<P>National defense terms.</P>',
        '<P>National defense terms, amended.</P>',
      );
      const second = await syncIndex({
        ecfr: makeEcfr(makeTitleFetch({ title32Xml: amended })),
        store: temp.store,
        logger,
        title: 32,
      });
      expect(second.changes).toEqual({ changed: 1, added: 0, removed: 0 });
      const changes = JSON.parse(temp.store.getMeta('title.32.last_changes') ?? '{}') as {
        changedCitations: string[];
        fromIssueDate: string | null;
        toIssueDate: string;
      };
      expect(changes.changedCitations).toEqual(['70.3']);
      expect(changes.fromIssueDate).toBe(TITLE_32_ISSUE_DATE);
      expect(changes.toIssueDate).toBe(TITLE_32_ISSUE_DATE);
      // Title 38's rows and meta still untouched.
      expect(temp.store.getMeta('title.38.issue_date')).toBe('2026-10-09');
      expect(temp.store.getSection('4.125', 'section')?.text).toContain('DSM-5');
    } finally {
      temp.cleanup();
    }
  });

  it('fails a title-32 sync without touching committed title-38 rows', async () => {
    const temp = openTempStore();
    const logger = createTestLogger();
    try {
      await expect(
        syncIndex({
          ecfr: makeEcfr(makeTitleFetch({ failTitle32Full: true })),
          store: temp.store,
          logger,
          title: 32,
        }),
      ).rejects.toThrow(/HTTP 500/);
      expect(temp.store.countSections()).toBe(FIXTURE_SECTIONS.length);
      expect(temp.store.getMeta('title.32.issue_date')).toBeNull();
      expect(temp.store.getMeta('issue_date')).toBe('2026-10-09');
    } finally {
      temp.cleanup();
    }
  });

  it('records the title-38 legacy keys when syncing the default title', async () => {
    const temp = openTempStore({ seed: false });
    const logger = createTestLogger();
    try {
      const report = await syncIndex({
        ecfr: makeEcfr(makeTitleFetch()),
        store: temp.store,
        logger,
      });
      expect(report.title).toBe(38);
      // The default sync keeps the whole legacy meta surface working...
      expect(temp.store.getMeta('issue_date')).toBe(ISSUE_DATE);
      expect(temp.store.getMeta('corpus_hash')).toBe(report.corpusHash);
      expect(temp.store.getMeta('last_changes')).not.toBeNull();
      // ...alongside the per-title keys other titles also get.
      expect(temp.store.getMeta('title.38.issue_date')).toBe(ISSUE_DATE);
      expect(temp.store.getMeta('title.38.corpus_hash')).toBe(report.corpusHash);
      expect(temp.store.getMeta('title.38.last_changes')).toBe(temp.store.getMeta('last_changes'));
    } finally {
      temp.cleanup();
    }
  });
});
