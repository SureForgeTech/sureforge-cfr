/**
 * The retrieval evaluation runner (M3).
 *
 * Runs a frozen query set against a local index through the SAME service
 * the product uses, and reports per-query ranks plus aggregate metrics
 * with full provenance. It measures the RETRIEVER — a 'provisional'
 * expectation is the orchestrator's working assumption, not legal ground
 * truth — so the numbers say how the search behaves, not what the law is.
 *
 * Human use (run from the repo root, against your own index):
 *   npx tsx test/fixtures/retrieval/run.ts dev
 *   npx tsx test/fixtures/retrieval/run.ts holdout
 *   npx tsx test/fixtures/retrieval/run.ts fresh
 *   npx tsx test/fixtures/retrieval/run.ts contractor   # issue #441 set, DRAFT answers
 *   CFR_INDEX_PATH=/tmp/some-index.sqlite npx tsx test/fixtures/retrieval/run.ts dev
 *   # reproduce one-title retrieval on a multi-title index (bare-citation sets only)
 *   CFR_INDEX_PATH=/tmp/some-index.sqlite npx tsx test/fixtures/retrieval/run.ts dev --title 38
 *   npx tsx test/fixtures/retrieval/build-multititle-index.ts /tmp/multititle.sqlite
 *   CFR_INDEX_PATH=/tmp/multititle.sqlite npx tsx test/fixtures/retrieval/run.ts multititle
 *
 * A caller may also hand `evaluateSet` its OWN query list — the SYNTHETIC
 * path. The array bypasses `queriesFor` and is evaluated verbatim, and the
 * report is labelled 'synthetic': it is not one of the three frozen sets
 * and must not borrow a set's name.
 *
 * Deterministic: sorted keys, no timestamps in the compared output. The
 * latency numbers are measurements, not part of the pass/fail surface.
 */

import { arch, cpus, platform, release, totalmem } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { CFRService } from '../../../src/core/service.js';
import { Store } from '../../../src/core/store.js';
import { DEV_QUERIES, type RetrievalQuery } from './queries.dev.js';
import { HOLDOUT_QUERIES } from './queries.holdout.js';
import { FRESH_QUERIES } from './queries.fresh.js';
import { MULTITITLE_QUERIES } from './queries.multititle.js';
import { CONTRACTOR_QUESTIONS } from './queries.contractor.js';

export interface QueryOutcome {
  readonly query: string;
  readonly category: string;
  /** The expected provisions for this query (empty = a genuine no-answer case). */
  readonly expected: readonly string[];
  /** 1-based rank of each expected citation in the returned hits. */
  readonly ranks: Record<string, number>;
  /** True when an EXPECTED citation is the pinned/top hit. */
  readonly topHitExpected: boolean;
  /** True when at least one expected citation appears in the top 5. */
  readonly recallAt5: boolean;
  /** Reciprocal rank of the BEST expected citation (0 when none found). */
  readonly reciprocalRank: number;
  /** For no-answer queries: whether the search confidently returned something. */
  readonly noAnswerViolation: boolean;
  /** The top 5 hits as citations. */
  readonly top5: readonly string[];
  /**
   * Warm search latency in milliseconds: the median of the two timed
   * runs. Two untimed searches ran before those and are discarded —
   * the first warm-up outright, the second when the first timed run
   * overwrites its result.
   */
  readonly latencyMs: number;
}

export interface EvaluationReport {
  readonly set: ReportSet;
  readonly provenance: {
    readonly platform: string;
    readonly arch: string;
    readonly node: string;
    readonly cpus: number;
    readonly totalMemMb: number;
    readonly indexIssueDate: string;
    /**
     * The index's corpus receipt (SPEC §4): sha256 over the whole corpus at
     * rebuild time. Two runs are comparable only when their receipts agree;
     * 'unknown' marks an index built before the receipt existed.
     */
    readonly indexCorpusHash: string;
    readonly adjudicatedExpectations: number;
    readonly provisionalExpectations: number;
  };
  readonly totals: {
    readonly queries: number;
    /** Queries with at least one expected citation (no-answer cases excluded). */
    readonly answerable: number;
    readonly exactCitationSuccess: number;
    readonly recallAt5: number;
    readonly meanReciprocalRank: number;
    readonly noAnswerCases: number;
    readonly noAnswerViolations: number;
  };
  readonly byCategory: Record<string, { readonly queries: number; readonly recallAt5: number }>;
  /**
   * Per-title aggregates, present only when at least one evaluated entry
   * carried a title scope (multi-title sets). Frozen-set reports are
   * unchanged and carry no byTitle field.
   */
  readonly byTitle?: Record<
    string,
    { readonly queries: number; readonly recallAt5: number; readonly exactCitationSuccess: number }
  >;
  readonly outcomes: readonly QueryOutcome[];
}

/**
 * The sets a set NAME may resolve to. `contractor` is issue #441's fixed
 * contractor set (Titles 2/32/48, DRAFT answers awaiting review). Its
 * held-back half (`queries.contractor-holdout.ts`) is deliberately NOT a
 * member: no set name can reach the held-back questions, so they cannot be
 * run by accident while search is being tuned.
 */
export type EvaluationSet = 'dev' | 'holdout' | 'fresh' | 'multititle' | 'contractor';

/**
 * The label a SYNTHETIC run carries. A caller-supplied query list is not
 * one of the three frozen sets, so its report says 'synthetic' instead of
 * borrowing a set's name.
 */
export type SyntheticSet = 'synthetic';

/** Every label an {@link EvaluationReport} may carry. */
export type ReportSet = EvaluationSet | SyntheticSet;

/**
 * The SYNTHETIC label as a value: ONE definition, so the label a report
 * carries and the label the renderer prints cannot drift apart.
 */
export const SYNTHETIC_SET: SyntheticSet = 'synthetic';

export function queriesFor(set: EvaluationSet): readonly RetrievalQuery[] {
  if (set === 'holdout') return HOLDOUT_QUERIES;
  if (set === 'fresh') return FRESH_QUERIES;
  if (set === 'multititle') return MULTITITLE_QUERIES;
  if (set === 'contractor') return CONTRACTOR_QUESTIONS;
  return DEV_QUERIES;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  const low = sorted[mid - 1] ?? 0;
  const high = sorted[mid] ?? 0;
  return sorted.length % 2 === 1 ? high : (low + high) / 2;
}

/**
 * Evaluate one query against the service. Two untimed warm-up searches
 * run first — one discarded outright, one overwritten by the first
 * timed run — and the median of the last two (timed) searches is
 * reported as {@link QueryOutcome.latencyMs}.
 */
export function evaluateQuery(
  service: CFRService,
  entry: RetrievalQuery,
  titleOverride?: number,
): QueryOutcome {
  // A title override reproduces the documented single-title workflow on a
  // multi-title index (a frozen set was adjudicated for a Title 38-only
  // index, so an unscoped run measures a different query).
  const scopedTitle = titleOverride ?? entry.title;
  const searchScope = {
    query: entry.query,
    perPage: 5,
    ...(scopedTitle !== undefined ? { title: scopedTitle } : {}),
    ...(entry.part !== undefined ? { part: entry.part } : {}),
  };
  service.search(searchScope); // warm-up, discarded
  const timings: number[] = [];
  let result = service.search(searchScope);
  for (let i = 0; i < 2; i += 1) {
    const started = process.hrtime.bigint();
    result = service.search(searchScope);
    timings.push(Number(process.hrtime.bigint() - started) / 1e6);
  }
  // Scoped entries key hits by authority (`12:1026.17`); unscoped entries
  // keep the historical bare-citation keys the frozen sets were scored on.
  // An override is a reproduction of a frozen set, so it keeps the bare
  // keys: the set's expectations are bare citations.
  const scoped =
    titleOverride === undefined && (entry.title !== undefined || entry.part !== undefined);
  const top5 = result.hits
    .slice(0, 5)
    .map((hit) => (scoped ? `${hit.title}:${hit.citation}` : hit.citation));
  const ranks: Record<string, number> = {};
  for (const citation of entry.expected) {
    const index = top5.indexOf(citation);
    if (index >= 0) ranks[citation] = index + 1;
  }
  const bestRank = Math.min(...Object.values(ranks).filter((r) => r > 0), Number.POSITIVE_INFINITY);
  const isNoAnswer = entry.expected.length === 0;
  return {
    query: entry.query,
    category: entry.category,
    expected: entry.expected,
    ranks,
    topHitExpected: entry.expected.includes(top5[0] ?? ''),
    recallAt5: !isNoAnswer && Number.isFinite(bestRank),
    reciprocalRank: Number.isFinite(bestRank) ? 1 / bestRank : 0,
    noAnswerViolation: isNoAnswer && top5.length > 0 && result.total > 0,
    top5,
    latencyMs: median(timings),
  };
}

/** Whether the caller named a frozen set rather than passing its queries. */
function isEvaluationSet(value: EvaluationSet | readonly RetrievalQuery[]): value is EvaluationSet {
  return typeof value === 'string';
}

/**
 * Per-title aggregates over answerable scoped entries (denominators match
 * the totals semantics). Returns undefined when no entry carries a title,
 * or when no scoped entry is answerable — a degenerate empty section
 * must never render.
 */
function aggregateByTitle(
  entries: readonly RetrievalQuery[],
  outcomes: readonly QueryOutcome[],
): EvaluationReport['byTitle'] {
  const byTitle: NonNullable<EvaluationReport['byTitle']> = {};
  outcomes.forEach((outcome, index) => {
    const title = entries[index]?.title;
    if (title === undefined || outcome.expected.length === 0) return;
    const key = String(title);
    const existing = byTitle[key];
    byTitle[key] = {
      queries: (existing?.queries ?? 0) + 1,
      recallAt5: (existing?.recallAt5 ?? 0) + (outcome.recallAt5 ? 1 : 0),
      exactCitationSuccess:
        (existing?.exactCitationSuccess ?? 0) + (outcome.topHitExpected ? 1 : 0),
    };
  });
  return Object.keys(byTitle).length > 0 ? byTitle : undefined;
}

/**
 * Evaluate a whole set and aggregate it. Deterministic (sorted keys).
 *
 * A NAMED set ('dev' | 'holdout' | 'fresh') is resolved through
 * `queriesFor`, exactly as before. A caller-supplied query ARRAY is the
 * SYNTHETIC path: it bypasses `queriesFor` and evaluates exactly the
 * queries given, and its report is labelled 'synthetic'.
 */
export function evaluateSet(
  service: CFRService,
  set: EvaluationSet,
  options?: { readonly title?: number },
): EvaluationReport;
export function evaluateSet(
  service: CFRService,
  entries: readonly RetrievalQuery[],
  options?: { readonly title?: number },
): EvaluationReport;
export function evaluateSet(
  service: CFRService,
  setOrEntries: EvaluationSet | readonly RetrievalQuery[],
  options: { readonly title?: number } = {},
): EvaluationReport {
  const set: ReportSet = isEvaluationSet(setOrEntries) ? setOrEntries : SYNTHETIC_SET;
  const entries: readonly RetrievalQuery[] = isEvaluationSet(setOrEntries)
    ? queriesFor(setOrEntries)
    : setOrEntries;
  const outcomes = entries.map((entry) => evaluateQuery(service, entry, options.title));
  // A query is a NO-ANSWER case when its EXPECTATION is empty — not when its
  // category label says so. (A category is a label; the expectation is the
  // ground truth, and an entry whose expectation was corrected must stop
  // being counted as a no-answer case.)
  const answerable = outcomes.filter((o) => o.expected.length > 0);
  const noAnswerCases = outcomes.filter((o) => o.expected.length === 0);
  const byCategory: EvaluationReport['byCategory'] = {};
  for (const outcome of outcomes) {
    const existing = byCategory[outcome.category];
    const bucket = {
      queries: (existing?.queries ?? 0) + 1,
      recallAt5: (existing?.recallAt5 ?? 0) + (outcome.recallAt5 ? 1 : 0),
    };
    byCategory[outcome.category] = bucket;
  }
  const byTitleFinal = aggregateByTitle(entries, outcomes);
  const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);
  // The provenance pair must describe ONE index state, so both fields come
  // from a SINGLE meta snapshot (one SELECT over the meta table). NOT from
  // service.status(): that reads meta per key, so its issue date and its
  // receipt are two reads, not one snapshot.
  const meta = readMetaSnapshot(indexPathOf(service));
  return {
    set,
    provenance: {
      platform: `${platform()} ${release()}`,
      arch: arch(),
      node: process.version,
      cpus: cpus().length,
      totalMemMb: Math.round(totalmem() / 1024 / 1024),
      indexIssueDate: meta.get('issue_date') ?? 'unknown',
      indexCorpusHash: meta.get('corpus_hash') ?? 'unknown',
      adjudicatedExpectations: entries.filter((e) => e.adjudication === 'adjudicated').length,
      provisionalExpectations: entries.filter((e) => e.adjudication === 'provisional').length,
    },
    totals: {
      queries: outcomes.length,
      answerable: answerable.length,
      exactCitationSuccess: sum(answerable.map((o) => (o.topHitExpected ? 1 : 0))),
      recallAt5: sum(answerable.map((o) => (o.recallAt5 ? 1 : 0))),
      meanReciprocalRank:
        answerable.length === 0
          ? 0
          : Number((sum(answerable.map((o) => o.reciprocalRank)) / answerable.length).toFixed(4)),
      noAnswerCases: noAnswerCases.length,
      noAnswerViolations: sum(noAnswerCases.map((o) => (o.noAnswerViolation ? 1 : 0))),
    },
    byCategory,
    ...(byTitleFinal !== undefined ? { byTitle: byTitleFinal } : {}),
    outcomes,
  };
}

/**
 * Render a report as deterministic text.
 *
 * Every number comes from the REPORT, never from a lookup by set name: the
 * report carries the adjudication counts of the entries THIS run evaluated.
 * That is what lets a SYNTHETIC run render honestly. It has no frozen set
 * to resolve, so a renderer that asked `queriesFor(report.set)` for the
 * counts would answer with a DIFFERENT set's numbers ('synthetic' is not a
 * set name `queriesFor` knows at all).
 */
export function renderReport(report: EvaluationReport): string {
  const lines: string[] = [];
  // The label is the set's own name: a synthetic run says 'synthetic' and
  // never borrows a frozen set's name.
  lines.push(`retrieval evaluation — ${report.set} set`);
  lines.push(
    `  provenance: ${report.provenance.platform} ${report.provenance.arch}, node ${report.provenance.node}, ` +
      `${report.provenance.cpus} cpus, ${report.provenance.totalMemMb} MB, index issue date ${report.provenance.indexIssueDate}, ` +
      `corpus hash ${report.provenance.indexCorpusHash}`,
  );
  // The counts are the REPORT's own: the adjudication statuses of the
  // entries this run evaluated, whatever set (or no set) they came from.
  const adjudicated = report.provenance.adjudicatedExpectations;
  const provisional = report.provenance.provisionalExpectations;
  lines.push(
    `  expectations: ${adjudicated} adjudicated, ` +
      `${provisional} provisional (provisional = orchestrator's assumption, not legal ground truth)`,
  );
  const t = report.totals;
  lines.push('');
  lines.push(`  queries ${t.queries} (answerable ${t.answerable}, no-answer ${t.noAnswerCases})`);
  lines.push(`  exact-citation success ${t.exactCitationSuccess}/${t.answerable}`);
  lines.push(`  recall@5 ${t.recallAt5}/${t.answerable}`);
  lines.push(`  mean reciprocal rank ${t.meanReciprocalRank}`);
  lines.push(`  no-answer violations ${t.noAnswerViolations}/${t.noAnswerCases}`);
  lines.push('');
  lines.push('  by category:');
  for (const category of Object.keys(report.byCategory).sort()) {
    const bucket = report.byCategory[category];
    if (bucket === undefined) continue;
    lines.push(`    ${category.padEnd(18)} ${bucket.recallAt5}/${bucket.queries}`);
  }
  if (report.byTitle !== undefined) {
    lines.push('');
    lines.push('  by title:');
    for (const title of Object.keys(report.byTitle).sort()) {
      const bucket = report.byTitle[title];
      if (bucket === undefined) continue;
      lines.push(
        `    title ${title.padEnd(4)} exact ${bucket.exactCitationSuccess}/${bucket.queries} recall@5 ${bucket.recallAt5}/${bucket.queries}`,
      );
    }
  }
  lines.push('');
  lines.push('  per query:');
  for (const outcome of report.outcomes) {
    const ranks = Object.entries(outcome.ranks)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([citation, rank]) => `${citation}@${rank}`)
      .join(' ');
    lines.push(
      `    [${outcome.category}] ${JSON.stringify(outcome.query)} -> ${outcome.top5.join(', ')}` +
        ` ${ranks === '' ? '' : `(${ranks})`} ${outcome.latencyMs.toFixed(1)}ms`,
    );
  }
  return `${lines.join('\n')}\n`;
}

/**
 * The index file behind the service. CFRService keeps its store private and
 * publishes no path, so the fixture reaches the store the service was built
 * with — a deliberate, fixture-side peek at a private field — and takes the
 * file path from the store's PUBLIC `path` getter. No production API change.
 */
function indexPathOf(service: CFRService): string {
  const store = (service as unknown as { readonly store: Store }).store;
  return store.path;
}

/**
 * The index's meta rows as ONE snapshot: a single SELECT over the meta
 * table, so two fields can never come from two different points in time.
 * The connection is read-only and short-lived — it reads, it never writes.
 */
function readMetaSnapshot(indexPath: string): Map<string, string> {
  const db = new DatabaseSync(indexPath, { readOnly: true });
  try {
    const rows = db.prepare('SELECT key, value FROM meta').all() as Record<string, unknown>[];
    const meta = new Map<string, string>();
    for (const row of rows) {
      meta.set(String(row['key']), String(row['value']));
    }
    return meta;
  } finally {
    db.close();
  }
}

// Human entry point: run a set against the index at CFR_INDEX_PATH.
if (process.argv[1]?.endsWith('run.ts') || process.argv[1]?.endsWith('run.js')) {
  const args = process.argv.slice(2);
  const setNames = ['dev', 'holdout', 'fresh', 'multititle', 'contractor'] as const;
  const requestedSet = args.find((arg) => (setNames as readonly string[]).includes(arg));
  const set = (requestedSet ?? 'dev') as EvaluationSet;
  // `--title N` reproduces one-title retrieval on a multi-title index.
  // Only the frozen bare-citation sets may be overridden: a set whose
  // entries carry their own title scope (multititle) is scored on
  // `title:citation` keys, so forcing a title would score every hit as a
  // miss (or, worse, count a colliding citation from another authority as
  // a success). Refuse rather than print a misleading number.
  const titleIndex = args.findIndex((arg) => arg === '--title' || arg.startsWith('--title='));
  const titleArg = titleIndex === -1 ? undefined : args[titleIndex];
  const titleValue =
    titleArg === undefined
      ? undefined
      : titleArg.startsWith('--title=')
        ? titleArg.slice('--title='.length)
        : args[titleIndex + 1];
  const titleOverride = titleValue === undefined ? undefined : Number(titleValue);
  const known = new Set(['--title', titleValue, requestedSet].filter((v) => v !== undefined));
  const unknown = args.filter((arg) => !known.has(arg) && !arg.startsWith('--title='));
  const carriesOwnScope = queriesFor(set).some(
    (entry) => entry.title !== undefined || entry.part !== undefined,
  );
  if (unknown.length > 0) {
    console.error(
      `unexpected arguments: ${unknown.join(' ')} (usage: run.ts [dev|holdout|fresh|multititle|contractor] [--title N])`,
    );
    process.exitCode = 2;
  } else if (titleArg !== undefined && (titleValue === undefined || titleValue.startsWith('-'))) {
    console.error('--title takes a CFR title number (1-50)');
    process.exitCode = 2;
  } else if (
    titleOverride !== undefined &&
    (!Number.isInteger(titleOverride) || titleOverride < 1 || titleOverride > 50)
  ) {
    console.error('--title takes a CFR title number (1-50)');
    process.exitCode = 2;
  } else if (titleOverride !== undefined && carriesOwnScope) {
    console.error(
      `--title cannot override the ${set} set: its entries carry their own title/part scope`,
    );
    process.exitCode = 2;
  } else {
    const indexPath = process.env['CFR_INDEX_PATH'];
    if (indexPath === undefined) {
      console.error(
        'set CFR_INDEX_PATH to the index you want evaluated (e.g. ~/.cfr-free/index.sqlite)',
      );
      process.exitCode = 2;
    } else {
      const store = Store.open(indexPath, { allowSchemaUpgrade: true });
      try {
        const options = titleOverride === undefined ? {} : { title: titleOverride };
        const report = evaluateSet(new CFRService(store, 7), set, options);
        if (titleOverride !== undefined) {
          // Saved outputs must say which scope produced their numbers,
          // and a scope other than the one the set was adjudicated for is
          // exploratory: a bare citation can collide across titles.
          if (titleOverride !== 38) {
            console.error(
              `note: ${set} expectations were adjudicated for Title 38; Title ${titleOverride} results are exploratory`,
            );
          }
          process.stdout.write(`  title override: ${titleOverride}\n`);
        }
        process.stdout.write(renderReport(report));
      } finally {
        store.close();
      }
    }
  }
}
