import { servingTitle, type AppConfig } from '../config.js';
import { formatCodifiedTextNotice } from '../core/codified-text.js';
import { openDemoStore } from '../core/demo-data.js';
import { expandSemanticQuery } from '../core/semantic-expansion.js';
import { CFRService, type PresentedHit, type SearchResponse } from '../core/service.js';
import { Store } from '../core/store.js';
import { readsClaimsShorthand } from '../core/titles.js';
import type { Logger } from '../logger.js';
import { ensureIndex, createEcfrApi, withChosenTitles } from './ensure-index.js';

/**
 * The search parameters the CLI accepts, mirroring the HTTP query
 * parameters: `--page`, `--per-page`, `--part`, `--kind`, `--chapter`,
 * `--title`.
 */
export interface SearchOptions {
  readonly page?: number | undefined;
  readonly perPage?: number | undefined;
  readonly part?: string | undefined;
  readonly kind?: 'section' | 'appendix' | undefined;
  readonly chapter?: string | undefined;
  /**
   * The CFR title to search in: a title number, or `all` (every stored
   * title — search only). Absent means all stored titles.
   */
  readonly title?: number | 'all' | undefined;
  /** Search against the built-in demo index without requiring network or local sync. */
  readonly demo?: boolean | undefined;
  /** Expand clinical and conversational terms to official diagnostic codes. */
  readonly semantic?: boolean | undefined;
}

/**
 * `cfr-free search <query>` — ranked provisions from the local index, the
 * same search the MCP and HTTP surfaces run, so a CLI-only user can search.
 *
 * The page size is the reader's to choose: the ten results the command used
 * to print were a dead end for anyone who narrowed by the wrong wording,
 * because there was no route to the rest.
 */
export async function runSearchCommand(
  config: AppConfig,
  logger: Logger,
  query: string,
  options: SearchOptions = {},
): Promise<SearchResponse> {
  // Startup open (issue #383): adopt a supported older schema in place;
  // see runMcpCommand. Demo mode never touches the on-disk index.
  const store =
    options.demo === true
      ? openDemoStore()
      : Store.open(config.indexPath, { allowSchemaUpgrade: true });
  try {
    if (options.demo !== true) {
      await ensureIndex(store, config, logger);
    }
    let effectiveQuery = query;
    let semanticNotice: string | undefined;
    if (options.semantic && !readsClaimsShorthand(options.title ?? 'all')) {
      // The clinical map names Title 38 diagnostic codes: in another title
      // (or across all of them) its terms would rewrite the query into
      // veterans-benefits language the reader did not ask for.
      semanticNotice = 'clinical semantic mapping covers Title 38 only; this search ran without it';
    } else if (options.semantic) {
      const expansion = expandSemanticQuery(query);
      if (expansion.matches.length > 0) {
        effectiveQuery = expansion.expandedQuery;
        const mapped = expansion.matches
          .map((m) => `${m.canonicalName} (DC ${m.diagnosticCode} -> § ${m.citation})`)
          .join(', ');
        semanticNotice = `clinical semantic mapping: ${mapped}`;
      }
    }
    const service = new CFRService(store, config.maxAgeDays, createEcfrApi(), logger, {
      statusTitle: servingTitle(withChosenTitles(store, config).titles),
      demo: options.demo === true,
    });
    const result = service.search({ query: effectiveQuery, ...options });
    if (semanticNotice) {
      return {
        ...result,
        notice: result.notice ? `${semanticNotice} | ${result.notice}` : semanticNotice,
      };
    }
    return result;
  } finally {
    store.close();
  }
}

/**
 * One hit, rendered for a reader.
 *
 * The URL printed is the DATED one — the revision the indexed text actually
 * came from — not the current eCFR URL for the same citation. The two point
 * at different revisions, and a reader who pastes the current URL into a
 * memo has cited text they cannot show they read. This is the same
 * distinction the section read and the UI's copy block make, and it is what
 * the pilot protocol's F1 task asks the participant to state.
 *
 * A record with no exact official link (a part-scoped key) prints the
 * verification gap where the URL would be: the reader is told why rather
 * than handed a link that may resolve to a different provision.
 */
function formatHit(hit: PresentedHit, rank: number): string {
  let part = '';
  if (hit.part !== null && hit.part !== undefined) {
    part = ' — part ' + String(hit.part);
    if (hit.partTitle !== null && hit.partTitle !== undefined && String(hit.partTitle) !== '') {
      part = part + ': ' + String(hit.partTitle);
    }
  }
  // A part-scoped record carries no exact official link, so its line says
  // why instead of printing a URL that may resolve to a different
  // provision than the text being quoted.
  const verify = hit.sourceUrlAtIndexDate ?? hit.sourceUrlGap ?? '';
  const lines = [
    `${rank}. ${hit.citationDisplay} — ${hit.heading}${part}`,
    `   ${verify}`,
    `   ${hit.snippet}`,
  ];
  if (hit.codifiedTextNotice !== undefined) {
    lines.push(`   ${formatCodifiedTextNotice(hit.codifiedTextNotice)}`);
  }
  return lines.join('\n');
}

/** Render search results for stdout: the hits, then the grounding summary. */
export function formatSearchResults(result: SearchResponse): string {
  const lines: string[] = [];
  const pages = pageCount(result);
  // A page past the last one has no hits — but the corpus DOES have
  // candidates, and "no provisions match" would tell the reader the corpus
  // does not cover their question. That is the opposite of the truth.
  const pastTheEnd = result.total > 0 && result.hits.length === 0;
  if (pastTheEnd) {
    lines.push(
      `No provisions on page ${result.page} — the ${result.total} candidate(s) span ${pages} page(s).`,
    );
  } else if (result.hits.length === 0) {
    lines.push(`No provisions match "${result.query}".`);
  } else {
    result.hits.forEach((hit, index) => lines.push(formatHit(hit, index + 1)));
  }
  lines.push('');
  lines.push(
    `${result.total} candidate provision(s); index issue date ${result.indexIssueDate ?? 'unknown'}` +
      pageSummary(result, pages) +
      // The unmatched terms describe the hits on THIS page. On a page past
      // the last one there are none, and the terms would be reported as
      // unanswered by a corpus that answers them on another page.
      (!pastTheEnd && result.unmatchedTerms.length > 0
        ? `; terms not answered by these hits: ${result.unmatchedTerms.join(', ')}`
        : ''),
  );
  if (result.notice !== null) lines.push(`warning: ${result.notice}`);
  if (result.demo === true) {
    lines.push(
      'warning: demo material — curated excerpts, some complete provisions and some abbreviated; verify against the current eCFR',
    );
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Where the reader is, when the results span more than one page.
 *
 * The page count is said even for a page that does not exist, because
 * "page 99 of 8" is not a position — it tells the reader nothing about
 * where the results end.
 */
function pageSummary(result: SearchResponse, pages: number): string {
  if (pages <= 1) return '';
  if (result.page > pages) {
    return `; ${pages} page(s) in all, and page ${result.page} is past the last one`;
  }
  return `; page ${result.page} of ${pages}`;
}

/** How many pages the results span. */
function pageCount(result: SearchResponse): number {
  return Math.max(1, Math.ceil(result.total / result.perPage));
}

/**
 * Render search results as JSON, for a script to read.
 *
 * The payload is the `SearchResponse` verbatim — the same object the HTTP
 * API returns — so a script consumes it without having to parse the CLI's
 * prose. The prose is for a reader; a script should never have to.
 */
export function formatSearchResultsJson(result: SearchResponse): string {
  return `${JSON.stringify(result, null, 2)}\n`;
}
