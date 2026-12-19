import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CFRService } from '../src/core/service.js';
import { corpusHash } from '../src/core/changes.js';
import { Store } from '../src/core/store.js';
import { evaluateQuery, evaluateSet } from './fixtures/retrieval/run.js';
import {
  MULTITITLE_QUERIES,
  seedMultititleIndex,
} from './fixtures/retrieval/queries.multititle.js';
import { buildMultititleIndex } from './fixtures/retrieval/build-multititle-index.js';
import { openTempStore } from './helpers.js';

/**
 * Offline multi-title retrieval measurement (issue #358, offline half):
 * the multititle set evaluates against a pinned fixture index through
 * the same runner the frozen Title 38 sets use. Scores here are FIXTURE
 * scores on synthetic sections — not corpus measurements.
 */
const temp = openTempStore({ seed: false });
seedMultititleIndex(temp.store);
const service = new CFRService(temp.store, 7);

afterAll(() => {
  temp.cleanup();
});

describe('multi-title retrieval set (offline fixtures, issue #358)', () => {
  const report = evaluateSet(service, MULTITITLE_QUERIES);
  const byQuery = new Map(report.outcomes.map((o) => [o.query, o]));

  it('pins exact citations within their title scope', () => {
    expect(byQuery.get('1026.17')?.topHitExpected).toBe(true);
    expect(byQuery.get('1026.17')?.top5[0]).toBe('12:1026.17');
    expect(byQuery.get('70.1')?.topHitExpected).toBe(true);
    expect(byQuery.get('70.1')?.top5[0]).toBe('32:70.1');
  });

  it('resolves the cross-title lookalike to the scoped authority', () => {
    const lookalike = byQuery.get('1.1');
    expect(lookalike?.top5[0]).toBe('32:1.1');
    expect(lookalike?.topHitExpected).toBe(true);
  });

  it('passes the part filter through the runner scope', () => {
    expect(byQuery.get('open-end credit')?.topHitExpected).toBe(true);
  });

  it('finds plain-language queries in Titles 48 and 38', () => {
    expect(byQuery.get('small business subcontracting')?.recallAt5).toBe(true);
    expect(byQuery.get('mental disorder diagnosis criteria')?.recallAt5).toBe(true);
  });

  it('reports no confident wrong answer for the absent case', () => {
    const absent = byQuery.get('nonexistent zizzleplum topic');
    expect(absent?.expected).toEqual([]);
    expect(absent?.noAnswerViolation).toBe(false);
    expect(report.totals.noAnswerCases).toBe(1);
    expect(report.totals.noAnswerViolations).toBe(0);
  });

  it('aggregates per-title metrics alongside the frozen-set totals shape', () => {
    expect(report.totals.answerable).toBe(MULTITITLE_QUERIES.length - 1);
    expect(Object.keys(report.byTitle ?? {}).sort()).toEqual(['12', '32', '38', '48']);
    expect(report.byTitle?.['48']?.recallAt5).toBe(1);
    // Answerable-only denominators: Title 12 has exactly 3 scoped
    // answerable queries (the absent case does not inflate the count).
    expect(report.byTitle?.['12']?.queries).toBe(3);
    expect(report.byTitle?.['32']?.queries).toBe(3);
  });

  it('the part filter actually narrows (wrong part finds nothing)', () => {
    const wrongPart = evaluateQuery(service, {
      query: 'open-end credit',
      category: 'natural-phrasing',
      title: 12,
      part: '9999',
      expected: ['12:1026.17'],
      rationale: 'discriminating probe for part passthrough',
      sourceDate: '2026-01-01',
      adjudication: 'provisional',
    });
    expect(wrongPart.topHitExpected).toBe(false);
    expect(wrongPart.recallAt5).toBe(false);
  });

  it('keys part-only scoped hits by authority too', () => {
    const outcome = evaluateQuery(service, {
      query: 'open-end credit',
      category: 'natural-phrasing',
      part: '1026',
      expected: ['12:1026.17'],
      rationale: 'part-only scope still keys hits by title',
      sourceDate: '2026-01-01',
      adjudication: 'provisional',
    });
    expect(outcome.top5[0]).toBe('12:1026.17');
    expect(outcome.topHitExpected).toBe(true);
  });

  it('omits byTitle entirely when no scoped query is answerable', () => {
    const report2 = evaluateSet(service, [
      {
        query: 'nonexistent zizzleplum topic',
        category: 'no-answer',
        title: 12,
        expected: [],
        rationale: 'degenerate scoped set',
        sourceDate: '2026-01-01',
        adjudication: 'provisional',
      },
    ]);
    expect(report2.byTitle).toBeUndefined();
  });

  it('reports the fixture corpus receipt in provenance', () => {
    expect(report.provenance.indexCorpusHash).toBe(corpusHash(temp.store.snapshotTextHashes(38)));
    expect(report.provenance.indexCorpusHash).not.toBe('unknown');
  });

  it('keeps unscoped entries on the historical bare-citation outcome shape', () => {
    const outcome = evaluateQuery(service, {
      query: 'Boundary',
      category: 'natural-phrasing',
      expected: ['1026.17'],
      rationale: 'backward-compat probe',
      sourceDate: '2026-01-01',
      adjudication: 'provisional',
    });
    expect(outcome.top5[0]).toBe('1026.17');
    expect(outcome.topHitExpected).toBe(true);
  });

  it('builds a standalone fixture index file with per-title receipts', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-free-multititle-'));
    const file = path.join(dir, 'index.sqlite');
    try {
      buildMultititleIndex(file);
      const store = Store.open(file, { readOnly: 'live' });
      try {
        expect(store.countSections(48)).toBe(1);
        expect(store.countSections(12)).toBe(2);
        expect(store.getMeta('title.48.issue_date')).toBe('2026-01-01');
        expect(store.getMeta('title.48.corpus_hash')).not.toBeNull();
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
