import { fetchFullTitleXml } from './archive.js';
import { assertIssueDate } from './diff.js';
import {
  agencyReadProblem,
  EXTENDED_GRAMMAR,
  lookupKeys,
  normalizeCitation,
  normalizeTitledCitation,
  findProvision,
} from './citations.js';
import { ServiceError } from './errors.js';
import { resolveDuplicateCitations } from './sync.js';
import { DEFAULT_TITLE } from './titles.js';
import { datedSourceUrlFor, sourceUrlFor } from './urls.js';
import { fetchSectionRendererFallback } from './renderer.js';
import { parseTitleXml, type RawSection } from './xml.js';
import type { EcfrApi } from './ecfr.js';
import type { Logger } from '../logger.js';

/**
 * A provision AS IT STOOD at a requested date — the point-in-time read.
 *
 * eCFR's versioner serves the revision in force on a requested date, so a
 * date that is not itself an issue date resolves to the revision that was
 * in force then. The upstream does NOT report which issue date it served,
 * so this read NAMES THE REQUESTED DATE and never a "served revision" it
 * cannot verify.
 *
 * Archive floor: on the serving title the versioner answers 404 for dates
 * before 2017 (`full/2016-06-01/…` -> 404, `full/2017-01-01/…` -> 200,
 * measured 2026-10-20). eCFR's archive coverage is not uniform across
 * titles, so that floor is this tool's, not a claim about every title.
 * A miss is surfaced as a usage error (`invalid_input`), not as an upstream
 * failure — `archive.ts` owns that translation for every date-keyed read.
 */

export interface HistoricalSection {
  /** The date the caller asked for — NOT a claim about the issue date served. */
  readonly requestedDate: string;
  /** The CFR title the provision was read from (explicit, titled citation, or 38). */
  readonly title: number;
  /** The citation as the corpus spells it. */
  readonly citation: string;
  readonly kind: 'section' | 'appendix';
  readonly heading: string;
  readonly chapter: string | null;
  readonly part: string | null;
  readonly subpart: string | null;
  readonly path: string;
  readonly text: string;
  readonly markdown: string;
  /** The provision on ecfr.gov today (for navigation). */
  readonly sourceUrl: string;
  /** The SAME provision at the requested date — the revision this text came from. */
  readonly sourceUrlAtRequestedDate: string;
}

export interface HistoricalDeps {
  readonly ecfr: EcfrApi;
  readonly logger: Logger;
}

/** Permalink to the CURRENT text, and to the same provision at a date. */
function urlsFor(
  kind: 'section' | 'appendix',
  citation: string,
  requestedDate: string,
  title: number,
): { sourceUrl: string; sourceUrlAtRequestedDate: string } {
  return {
    sourceUrl: sourceUrlFor(citation, kind, title),
    sourceUrlAtRequestedDate: datedSourceUrlFor(citation, kind, requestedDate, title),
  };
}

async function loadHistoricalProvision(
  deps: HistoricalDeps,
  date: string,
  effectiveTitle: number,
  parsed: NonNullable<ReturnType<typeof normalizeCitation>>,
  keys: readonly string[],
): Promise<RawSection> {
  let xml: string | undefined;
  try {
    xml = await fetchFullTitleXml(deps.ecfr, date, effectiveTitle);
  } catch (error) {
    if (parsed.kind !== 'section') throw error;
    // The exact published identifier first: the CFR publishes provisions
    // whose own identifier ends in a parenthesis (Title 48 § 312.202(d)),
    // and the renderer serves them under that identifier. The fallback is
    // logged by the helper that performs it.
    for (const key of keys) {
      const rendered = await fetchSectionRendererFallback(
        deps.ecfr,
        date,
        effectiveTitle,
        key,
        error,
        deps.logger,
      );
      if (rendered !== null) return rendered;
    }
    throw new ServiceError(
      `${keys[0] ?? parsed.citation} is not in Title ${effectiveTitle} as of ${date} (eCFR serves the revision in force on that date)`,
      'not_found',
    );
  }
  // Same citation-key rule as sync (review finding F6).
  const sections = resolveDuplicateCitations(parseTitleXml(xml), {
    title: effectiveTitle,
  }).sections;
  if (sections.length === 0) {
    throw new ServiceError(
      `parsed zero provisions from the ${date} document — eCFR XML format may have changed (see docs/SPEC.md §3)`,
      'not_found',
    );
  }
  // The exact published identifier first: eCFR publishes § 312.202(d) as a
  // section of its own, so a read of that identifier must find THAT row.
  for (const key of keys) {
    const provision = findProvision(sections, parsed.kind, key);
    if (provision !== undefined) return provision;
  }
  throw new ServiceError(
    `${keys[0] ?? parsed.citation} is not in Title ${effectiveTitle} as of ${date} (eCFR serves the revision in force on that date)`,
    'not_found',
  );
}

/**
 * Read one provision as it stood at a requested date.
 *
 * @throws {ServiceError} `invalid_input` for a malformed date or citation
 *   (before any fetch), and for a date that predates eCFR's archive;
 *   `not_found` when the provision does not exist at that date.
 */
export async function historicalSection(
  deps: HistoricalDeps,
  requestedDate: string,
  rawCitation: string,
  title?: number,
): Promise<HistoricalSection> {
  // Validation first: a bad date or citation must not cost a 2-3 MB fetch.
  const date = assertIssueDate(requestedDate, 'requested date');
  if (title !== undefined && (!Number.isInteger(title) || title < 1 || title > 50)) {
    throw new ServiceError(
      `invalid title ${String(title)}: expected a CFR title number (1-50)`,
      'invalid_input',
    );
  }
  const titled = normalizeTitledCitation(rawCitation, EXTENDED_GRAMMAR);
  if (titled !== null && title !== undefined && titled.title !== title) {
    throw new ServiceError(
      `citation names Title ${titled.title} but title=${title} was requested — pass one title`,
      'invalid_input',
    );
  }
  const parsed = titled ?? normalizeCitation(rawCitation, EXTENDED_GRAMMAR);
  if (parsed === null) {
    throw new ServiceError(
      agencyReadProblem(rawCitation) ??
        `not a citation: ${rawCitation} (e.g. "4.130" or "38 CFR 4.130")`,
      'invalid_input',
    );
  }
  const effectiveTitle = title ?? titled?.title ?? DEFAULT_TITLE;
  // The exact published identifier comes first: the CFR publishes
  // provisions whose own identifier ends in a parenthesis (Title 48
  // § 312.202(d)), and that identifier names the provision.
  const keys = lookupKeys(rawCitation, parsed.citation, EXTENDED_GRAMMAR);

  deps.logger.info('fetching historical title XML', { requestedDate: date });
  const provision = await loadHistoricalProvision(deps, date, effectiveTitle, parsed, keys);

  const { sourceUrl, sourceUrlAtRequestedDate } = urlsFor(
    provision.kind,
    provision.citation,
    date,
    effectiveTitle,
  );
  return {
    requestedDate: date,
    title: effectiveTitle,
    citation: provision.citation,
    kind: provision.kind,
    heading: provision.heading,
    chapter: provision.chapter,
    part: provision.part,
    subpart: provision.subpart,
    path: provision.path,
    text: provision.text,
    markdown: provision.markdown,
    sourceUrl,
    sourceUrlAtRequestedDate,
  };
}
