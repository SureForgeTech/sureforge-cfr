import { corpusHash } from '../../../src/core/changes.js';
import type { Store } from '../../../src/core/store.js';
import type { RawSection } from '../../../src/core/xml.js';
import { makeSection } from '../../helpers.js';
import type { RetrievalQuery } from './queries.dev.js';

/**
 * MULTI-TITLE query set for the retrieval evaluation (issue #358 offline
 * half): a small fixed set keyed by title+citation across Titles
 * 12/32/38/48, evaluated against the pinned fixture index seeded by
 * `seedMultititleIndex` below — NOT a corpus measurement. Scores on this
 * set are fixture scores; the live full-index numbers remain the
 * non-Sandbox step recorded on #358.
 *
 * Scoped entries carry `title` (and optionally `part`); their expected
 * provisions are keyed `"<title>:<citation>"` so a hit in the wrong
 * authority never counts. The frozen Title 38 sets (dev/holdout/fresh)
 * are untouched and remain unscoped bare-citation expectations.
 */
export const MULTITITLE_FIXTURE_DATE = '2026-01-01';

export const MULTITITLE_FIXTURE_SECTIONS: readonly RawSection[] = [
  makeSection({
    title: 38,
    citation: '4.125',
    part: '4',
    path: '/title:38/chapter:I/part:4',
    heading: 'Diagnosis of mental disorders.',
    text: 'Mental disorder diagnosis criteria harbor.',
    markdown: 'Mental disorder diagnosis criteria harbor.',
  }),
  makeSection({
    title: 12,
    citation: '1026.17',
    part: '1026',
    path: '/title:12/chapter:I/part:1026',
    heading: 'Boundary requirements.',
    text: 'Boundary requirements for open-end credit quasar lending.',
    markdown: 'Boundary requirements for open-end credit quasar lending.',
  }),
  makeSection({
    title: 12,
    citation: '1.1',
    part: '1',
    path: '/title:12/chapter:I/part:1',
    heading: 'Duplicate citation in title twelve.',
    text: 'Duplicate citation in title twelve harbor.',
    markdown: 'Duplicate citation in title twelve harbor.',
  }),
  makeSection({
    title: 32,
    citation: '70.1',
    part: '70',
    path: '/title:32/chapter:I/part:70',
    heading: 'Discharge review procedures.',
    text: 'Discharge review procedures for separated members zeppelin.',
    markdown: 'Discharge review procedures for separated members zeppelin.',
  }),
  makeSection({
    title: 32,
    citation: '1.1',
    part: '1',
    path: '/title:32/chapter:I/part:1',
    heading: 'Duplicate citation in title thirty-two.',
    text: 'Duplicate citation in title thirty-two janitor.',
    markdown: 'Duplicate citation in title thirty-two janitor.',
  }),
  makeSection({
    title: 48,
    citation: '52.219-9',
    part: '52',
    path: '/title:48/chapter:I/part:52',
    heading: 'Small business subcontracting program.',
    text: 'Small business subcontracting program requirements falcon.',
    markdown: 'Small business subcontracting program requirements falcon.',
  }),
];

/**
 * Seed `store` with the pinned multi-title fixture corpus and per-title
 * receipts (issue date + corpus hash per title, the #360 journey
 * pattern), so runner provenance reports this fixture's own revision.
 */
export function seedMultititleIndex(store: Store): void {
  store.replaceAll(MULTITITLE_FIXTURE_SECTIONS, MULTITITLE_FIXTURE_DATE, {
    issue_date: MULTITITLE_FIXTURE_DATE,
    synced_at: new Date().toISOString(),
    appendices_count: '0',
    structure_json: '{}',
    parser_version: '1',
  });
  for (const title of [38, 12, 32, 48]) {
    store.setMeta(`title.${title}.issue_date`, MULTITITLE_FIXTURE_DATE);
    store.setMeta(`title.${title}.synced_at`, new Date().toISOString());
    store.setMeta(`title.${title}.corpus_hash`, corpusHash(store.snapshotTextHashes(title)));
  }
  // Legacy global receipt, mirroring production semantics (a Title 38
  // rebuild writes the legacy keys): this is what runner provenance reads.
  store.setMeta('corpus_hash', corpusHash(store.snapshotTextHashes(38)));
}

const SOURCE_DATE = MULTITITLE_FIXTURE_DATE;

export const MULTITITLE_QUERIES: readonly RetrievalQuery[] = [
  {
    query: '1026.17',
    category: 'bare-citation',
    title: 12,
    expected: ['12:1026.17'],
    rationale: 'exact citation pins its Title 12 provision when scoped',
    sourceDate: SOURCE_DATE,
    adjudication: 'provisional',
  },
  {
    query: 'open-end credit boundary requirements',
    category: 'natural-phrasing',
    title: 12,
    expected: ['12:1026.17'],
    rationale: 'plain-language wording finds the Title 12 boundary rule',
    sourceDate: SOURCE_DATE,
    adjudication: 'provisional',
  },
  {
    query: 'open-end credit',
    category: 'natural-phrasing',
    title: 12,
    part: '1026',
    expected: ['12:1026.17'],
    rationale: 'four-digit part filter narrows within the title scope',
    sourceDate: SOURCE_DATE,
    adjudication: 'provisional',
  },
  {
    query: '70.1',
    category: 'bare-citation',
    title: 32,
    expected: ['32:70.1'],
    rationale: 'exact citation pins its Title 32 provision when scoped',
    sourceDate: SOURCE_DATE,
    adjudication: 'provisional',
  },
  {
    query: 'discharge review procedures',
    category: 'natural-phrasing',
    title: 32,
    expected: ['32:70.1'],
    rationale: 'plain-language wording finds the Title 32 procedure',
    sourceDate: SOURCE_DATE,
    adjudication: 'provisional',
  },
  {
    query: 'small business subcontracting',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:52.219-9'],
    rationale: 'plain-language wording finds the FAR subcontracting clause',
    sourceDate: SOURCE_DATE,
    adjudication: 'provisional',
  },
  {
    query: '1.1',
    category: 'ambiguous',
    title: 32,
    expected: ['32:1.1'],
    rationale:
      'cross-title lookalike: the same citation in Titles 12 and 32 resolves to the scoped authority',
    sourceDate: SOURCE_DATE,
    adjudication: 'provisional',
  },
  {
    query: 'mental disorder diagnosis criteria',
    category: 'natural-phrasing',
    title: 38,
    expected: ['38:4.125'],
    rationale: 'plain-language wording finds the Title 38 diagnosis criteria',
    sourceDate: SOURCE_DATE,
    adjudication: 'provisional',
  },
  {
    query: 'nonexistent zizzleplum topic',
    category: 'no-answer',
    title: 12,
    expected: [],
    rationale: 'no fixture provision answers this in any title',
    sourceDate: SOURCE_DATE,
    adjudication: 'provisional',
  },
];
