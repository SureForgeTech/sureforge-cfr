import { z } from 'zod';
import { ServiceError } from './errors.js';
import {
  agencyProblem,
  agencyReadProblem,
  normalizeCitation,
  normalizeTitledCitation,
  parseAgencyCitation,
  parseAgencyPart,
  upstreamCitation,
} from './citations.js';
import { datedSourceUrlFor, sourceUrlFor } from './urls.js';
import {
  codifiedTextNoticeFor,
  loadCodifiedTextNotices,
  type CodifiedTextNotice,
  type CodifiedTextRule,
} from './codified-text.js';
import { extractCrossTitleReferences, extractReferences } from './references.js';
import { verifyCitationsInStore, type CitationVerificationReport } from './cite-check.js';
import { statutoryAuthorityFor, type StatutoryAuthority } from './statutory.js';
import { normalizePartNumber, PART_NUMBER_PATTERN } from './part-number.js';
import { syncChangesSchema, type SyncChanges } from './changes.js';
import { diffIssues, type IssueDiff } from './diff.js';
import { historicalSection, type HistoricalSection } from './historical.js';
import { redlineSection, type SectionRedline } from './redline.js';
import type { EcfrApi } from './ecfr.js';
import type { Logger } from '../logger.js';
import {
  browse as browseStructure,
  parseStructure,
  type BrowseResult,
  type StructureNode,
} from './structure.js';
import {
  contentTerms,
  hitWords,
  queryTerms,
  termResponded,
  type MatchMode,
  type QueryTerm,
  visibleMatches,
} from './query.js';
import { servingTitle } from '../config.js';
import { ACTIVE_TITLES } from './titles.js';
import {
  DEFAULT_TITLE,
  Store,
  type SearchHit,
  type SearchOutcome,
  type SearchQuery,
  type SectionRow,
  type TitleScope,
} from './store.js';

/**
 * Application facade shared by the MCP server and the HTTP API. All input
 * validation happens here so both surfaces behave identically.
 */

/**
 * The query length the index accepts. Exported so the CLI can refuse a
 * query the service would reject BEFORE it opens the index: a rejected
 * query must not cost a 2-3 MB sync (a rejected input is the user's
 * mistake, and it must not be billed to the network).
 */
export const SEARCH_QUERY_MIN_LENGTH = 3;
export const SEARCH_QUERY_MAX_LENGTH = 200;

/**
 * The title a read is scoped to: one title number, or the literal `all`.
 *
 * The wire forms differ — an MCP client sends a number, an HTTP client a
 * query string, a CLI user a flag — so the SERVICE owns the parse: every
 * surface hands the raw value over and this schema decides what it means.
 * A canonical decimal STRING is accepted (that is what a query string carries), and
 * `all` is accepted only where the surface allows it (a search); a section
 * read refuses it afterwards, with a message that says why.
 */
const titleScopeSchema = z.preprocess(
  (value) => (typeof value === 'string' && /^(?:0|[1-9]\d*)$/.test(value) ? Number(value) : value),
  z.union([z.literal('all'), z.number().int().min(1).max(50)]),
);

const searchInputSchema = z.object({
  query: z.string().trim().min(SEARCH_QUERY_MIN_LENGTH).max(SEARCH_QUERY_MAX_LENGTH),
  page: z.number().int().min(1).max(10_000).default(1),
  perPage: z.number().int().min(1).max(20).default(10),
  part: z
    .string()
    .regex(PART_NUMBER_PATTERN)
    // The canonical spelling: "04" names part 4. Without it the filter
    // matches no row, and the search answers "no hits" for a part that
    // holds hits.
    .transform(normalizePartNumber)
    .optional(),
  kind: z.enum(['section', 'appendix']).optional(),
  chapter: z
    .string()
    .min(1)
    .max(8)
    .regex(/^[IVXLCDM]+$/)
    .optional(),
  title: titleScopeSchema.optional(),
});

/** The title a read names, parsed on its own (a section read takes no query). */
const titleInputSchema = z.object({ title: titleScopeSchema.optional() });

export interface SearchInput {
  readonly query: string;
  readonly page?: number | undefined;
  readonly perPage?: number | undefined;
  readonly part?: string | undefined;
  readonly kind?: 'section' | 'appendix' | undefined;
  readonly chapter?: string | undefined;
  /**
   * The CFR title the search runs in: a title number, or the literal `all`
   * (every stored title — a search-only scope). Absent means all, the
   * wire-compatible default.
   */
  readonly title?: number | string | undefined;
}

/** A search hit dressed for human/legal consumption. */
export interface PresentedHit extends SearchHit {
  /** True when this hit's title was last synced beyond the freshness limit. */
  readonly indexStale: boolean;
  /**
   * The CFR title this hit belongs to — inherited from the store's row, so
   * a hit in a cross-title search says which authority it came from.
   */
  readonly title: number;
  /** Paste-ready legal citation, e.g. `38 C.F.R. § 4.130`. */
  readonly citationDisplay: string;
  /** Permalink to the provision on ecfr.gov, or null when no exact official link exists. */
  readonly sourceUrl: string | null;
  /**
   * The same provision at the index's issue date — the URL that proves which
   * revision the text was read at. `sourceUrl` is the CURRENT text.
   *
   * Null when no exact official link exists: see {@link sourceUrlGap}.
   */
  readonly sourceUrlAtIndexDate: string | null;
  /**
   * Why no exact official verification link exists, or null when one does.
   *
   * A part-scoped key (`4.125 (part 4)`) is an index artifact: the upstream
   * citation it was minted from names more than one provision in its title,
   * so no single eCFR page can be claimed for THIS record. Handing a link
   * anyway would offer a reader a page that may resolve to a different
   * provision than the text being quoted — so the response says so instead.
   */
  readonly sourceUrlGap: string | null;
  /** True when this row was pinned because the query *is* this citation. */
  readonly direct: boolean;
  /** True when the section matched the ranked search. For non-pin hits
   * this is always true (they came from the search). For pin hits
   * (`direct: true`) it reports whether the pin also appeared in the
   * ranked results. */
  readonly inResults: boolean;
  /** Part title from the index's structure tree, without the "Part N—" prefix;
   * null when the hit has no part, the part has no title, or the map is empty. */
  readonly partTitle: string | null;
  /** Present when an agency deviation may replace this text; see `codified-text.ts`. */
  readonly codifiedTextNotice?: CodifiedTextNotice;
}

export interface SearchResponse {
  readonly query: string;
  readonly page: number;
  readonly perPage: number;
  /**
   * Size of the CANDIDATE SET — every provision matching at least one query
   * term, plus the pinned citation when the candidate set did not already
   * hold it. The increment is identical on every page.
   */
  readonly total: number;
  /**
   * The tier the candidate set came from. The OR tier is the only candidate
   * tier, so this reports `or`; the field stays for wire compatibility.
   */
  readonly matchMode: MatchMode;
  readonly hits: readonly PresentedHit[];
  /** Indexed issue date for one title; null when the returned hits have no common date. */
  readonly indexIssueDate: string | null;
  /** True when the named index, or any returned hit's title, is stale. */
  readonly indexStale: boolean;
  /** Stale-index warning and out-of-scope citation guidance, when applicable. */
  readonly notice: string | null;
  /**
   * True when the text behind this response is DEMO material (`serve --demo`):
   * curated excerpts, some complete provisions and some abbreviated. Always
   * present — false on a live index — so a client never has to treat an
   * absent field as the signal.
   */
  readonly demo: boolean;
  /**
   * The query's content terms that the returned hits answered.
   *
   * A term counts as answered when a hit's text carries the term's words,
   * or every word of one of the corpus phrases the term stands for — the
   * same reading the search itself used.
   */
  readonly matchedTerms: readonly string[];
  /**
   * The query's content terms that NO returned hit answered.
   *
   * This says what the RESULTS did not speak to — never what Title 38
   * covers. A term can be unmatched because the governing provision sits
   * outside the returned window, because it uses other words, or because
   * the corpus does not discuss it at all.
   */
  readonly unmatchedTerms: readonly string[];
}

/**
 * Split the query's content terms into those the returned hits answered and
 * those they did not.
 *
 * The test is the same one the per-hit `matches` uses, so the response can
 * never claim a term was missing that the search actually looked for.
 */
function grounding(
  terms: readonly QueryTerm[],
  hits: readonly PresentedHit[],
): { matchedTerms: string[]; unmatchedTerms: string[] } {
  const words = hits.map((hit) => hitWords(hit));
  const matchedTerms: string[] = [];
  const unmatchedTerms: string[] = [];
  for (const term of contentTerms(terms)) {
    const answered = words.some((hit) => termResponded(term, hit));
    (answered ? matchedTerms : unmatchedTerms).push(term.term);
  }
  return { matchedTerms, unmatchedTerms };
}

const citationInputSchema = z.string().trim().min(1).max(120);

const browseInputSchema = z.object({
  // Optional subtitle/subchapter levels above chapter (Titles 12/15/29/32/
  // 40/45/48/49 carry them; Title 38 does not). Omitted levels stop there.
  subtitle: z.string().trim().min(1).max(20).optional(),
  subchapter: z.string().trim().min(1).max(20).optional(),
  chapter: z.string().trim().min(1).max(20).optional(),
  // The structure tree keys parts by their canonical spelling, so a legal
  // zero-padded filter ("04") would match no node and answer "no such
  // part" for the part it names. Same rule as search and compare.
  part: z.string().trim().min(1).max(20).transform(normalizePartNumber).optional(),
  subpart: z.string().trim().min(1).max(20).optional(),
  // A subject group's identifier is the eCFR's own node id (e.g.
  // "ECFRd158704dcab040e") — 18 chars in the 2026-10-16 corpus.
  subjgrp: z.string().trim().min(1).max(40).optional(),
  // The title whose stored structure tree is navigated (default Title 38,
  // wire-compatible). Single-title only: `all` is a search-only scope.
  title: z.number().int().min(1).max(50).optional(),
});

export interface BrowseInput {
  readonly subtitle?: string | undefined;
  readonly subchapter?: string | undefined;
  readonly chapter?: string | undefined;
  readonly part?: string | undefined;
  readonly subpart?: string | undefined;
  readonly subjgrp?: string | undefined;
  readonly title?: number | undefined;
}

export interface CrossTitleReference {
  readonly title: number;
  readonly citation: string;
  readonly available: boolean;
  readonly candidates?: ReadonlyArray<string>;
  readonly ecfrUrl: string;
}

export const MAX_BATCH_CITATIONS = 20;

export type BatchSectionItem =
  | {
      readonly query: string;
      readonly ok: true;
      readonly section: SectionDetail;
    }
  | {
      readonly query: string;
      readonly ok: false;
      readonly error: {
        readonly code: string;
        readonly message: string;
      };
    };

export interface BatchSectionsResponse {
  readonly requested: number;
  readonly found: number;
  readonly missing: number;
  readonly results: ReadonlyArray<BatchSectionItem>;
}

export interface SectionDetail {
  /**
   * The CFR title this provision belongs to.
   *
   * A read never blends two authorities: the title says which one this
   * text is (multi-title design, 2026-11-13).
   */
  readonly title: number;
  readonly citation: string;
  readonly kind: 'section' | 'appendix';
  readonly heading: string;
  readonly chapter: string | null;
  readonly part: string | null;
  readonly subpart: string | null;
  readonly path: string;
  readonly issueDate: string;
  readonly markdown: string;
  readonly text: string;
  /** Permalink to the CURRENT text, or null when no exact official link exists. */
  readonly sourceUrl: string | null;
  /**
   * The same provision at the revision THIS index was built from — the
   * eCFR point-in-time URL for the index's issue date. `sourceUrl` points
   * at the CURRENT text (for navigation and verification); this one points
   * at the text the index actually holds, so a reader (or an agent) can
   * open exactly the words that were quoted.
   *
   * Null when no exact official link exists: see {@link sourceUrlGap}.
   */
  readonly sourceUrlAtIndexDate: string | null;
  /**
   * Why no exact official verification link exists, or null when one does.
   *
   * Non-null only for a part-scoped record, whose storage key is an index
   * artifact rather than an upstream name (see {@link PresentedHit.sourceUrlGap}).
   */
  readonly sourceUrlGap: string | null;
  /**
   * U.S. Code citations from this provision's authority notes (its own
   * SECAUTH block, then inherited subpart/part notes captured at sync),
   * most specific scope first, deduped. `url` is the OLRC permalink for
   * supported forms and null for unsupported ones (kept as source text).
   * Empty when the index carries no authority notes for this provision.
   */
  readonly statutoryAuthority: ReadonlyArray<StatutoryAuthority>;
  /** Citations referenced from this text, with local-availability flags. */
  readonly references: ReadonlyArray<{ readonly citation: string; readonly available: boolean }>;
  /**
   * Explicit cross-title citations (`N CFR X.Y` where `N !== title`) found in
   * this text, with local availability in `title`, part-scoped disambiguation
   * candidates when multiple parts share the citation, and the official eCFR
   * URL. Bare `§` references stay title-local in {@link references}.
   */
  readonly crossReferences: ReadonlyArray<CrossTitleReference>;
  /**
   * Citations of indexed sections whose text references this one (reverse
   * direction of `references`, served from the materialized edge table).
   * Sorted lexicographically; empty array when nothing cites it.
   */
  readonly citedBy: ReadonlyArray<string>;
  /**
   * Structural Citation Support (SCS) diagnostics — the query-independent
   * vector (G, P, I) from docs/research/ranking-instrument-design-2026-11-01.md
   * §3.1: distinct citing sections overall (`total`), restricted to the same
   * part (`part`), and further to the same subject group (`subjectGroup`).
   * Diagnostic output only: search ranking and candidate sets never read it.
   */
  readonly citationSupport: {
    readonly subjectGroup: number;
    readonly part: number;
    readonly total: number;
  };
  /** True when the local index backing this read is older than CFR_MAX_AGE_DAYS. */
  readonly indexStale: boolean;
  /** Warning to surface when the index is stale; null otherwise. */
  readonly notice: string | null;
  /** Present when an agency deviation may replace this text; see `codified-text.ts`. */
  readonly codifiedTextNotice?: CodifiedTextNotice;
  /**
   * True when this provision's text is DEMO material (`serve --demo`):
   * curated excerpts, some complete provisions and some abbreviated.
   * Always present — false on a live index — so a client never has to
   * treat an absent field as the signal.
   */
  readonly demo: boolean;
}

export interface TitleIndexStatus {
  readonly title: number;
  readonly issueDate: string | null;
  readonly syncedAt: string | null;
  readonly sections: number;
  readonly appendices: number;
  readonly stale: boolean;
  readonly structureDrift: boolean | null;
  readonly corpusHash: string | null;
}

export interface IndexStatus {
  readonly summaryTitle: number;
  readonly missingTitles: number[];
  readonly issueDate: string | null;
  readonly syncedAt: string | null;
  readonly sections: number;
  readonly appendices: number;
  readonly stale: boolean;
  readonly maxAgeDays: number;
  readonly parserVersion: string | null;
  /** True when parsed counts differ from the structure tree; null when never recorded. */
  readonly structureDrift: boolean | null;
  /** What the most recent sync changed at the provision level; null before any sync. */
  readonly lastChanges: SyncChanges | null;
  /**
   * The corpus receipt (SPEC §4): sha256 over the whole corpus's
   * per-provision content hashes at rebuild time. Null on indexes built
   * before the receipt existed.
   */
  readonly corpusHash: string | null;
  /** Per-title freshness/count breakdown (additive; includes the default title). */
  readonly titles?: readonly TitleIndexStatus[];
}

/** Coarse readiness enum for MCP clients gating queries on one call. */
export interface HealthReport {
  readonly status: 'empty' | 'degraded' | 'stale' | 'ready';
  readonly issueDate: string | null;
  readonly syncedAt: string | null;
  readonly stale: boolean;
  /** Per-title readiness/freshness breakdown (additive). */
  readonly titles?: readonly {
    readonly title: number;
    readonly status: 'empty' | 'degraded' | 'stale' | 'ready';
    readonly issueDate: string | null;
    readonly syncedAt: string | null;
    readonly stale: boolean;
  }[];
}

/** One part present in the local index. */
export interface PartSummary {
  readonly part: string;
  readonly title: string | null;
  readonly sections: number;
  readonly appendices: number;
}

/** Strip a leading `Part <id>—` prefix from a structure label for display. */
function partTitle(identifier: string, label: string): string {
  const prefix = `Part ${identifier}`;
  if (label.startsWith(prefix)) {
    const rest = label.slice(prefix.length).replace(/^[—–\-:.\s]+/, '');
    if (rest.length > 0) return rest;
  }
  return label;
}

function collectPartTitles(node: StructureNode, into: Map<string, string>): void {
  if (node.type === 'part') into.set(node.identifier, partTitle(node.identifier, node.label));
  for (const child of node.children) collectPartTitles(child, into);
}

/**
 * Plain-language guidance for a rejected input, keyed by the field AND by
 * the rule that was broken.
 *
 * The validation library's own phrasing — "Too small: expected string to
 * have >=3 characters" — is developer-facing. The people reading this tool
 * are claims practitioners, so a rejected input says what to type instead.
 *
 * The rule matters as much as the field. `page` can be the wrong type
 * (`?page=1.5`) or out of range (`?page=0`), and a hint that always
 * states the range answers a question the request did not ask. Each entry
 * therefore names the rule it explains, and an input that breaks a rule
 * with no entry keeps the library's own wording.
 */
type Hints = Readonly<Record<string, Readonly<Record<string, string>>>>;

/**
 * The guidance for a title, shared by the search and the section read.
 *
 * The rule is one: a title is a CFR title NUMBER (1-50), or the literal
 * `all` — and `all` is a search-only scope, so a read that names it is
 * refused with its own message further down.
 */
const TITLE_HINTS: Readonly<Record<string, string>> = {
  invalid_union: 'the title must be a CFR title number (1-50) or `all`',
  too_small: 'the title number starts at 1',
  too_big: 'the title number may be at most 50',
};

const SEARCH_HINTS: Hints = {
  query: {
    too_small: `the query needs at least ${SEARCH_QUERY_MIN_LENGTH} characters`,
    too_big: `the query may be at most ${SEARCH_QUERY_MAX_LENGTH} characters`,
  },
  page: {
    invalid_type: 'the page number must be a whole number',
    too_small: 'the page number starts at 1',
    too_big: 'the page number may be at most 10000',
  },
  perPage: {
    invalid_type: 'the number of results per page must be a whole number',
    too_small: 'the number of results per page starts at 1',
    too_big: 'the number of results per page may be at most 20',
  },
  part: { invalid_format: 'the part must be a number such as 4' },
  kind: { invalid_value: 'the kind must be `section` or `appendix`' },
  chapter: {
    too_small: 'the chapter must be at least one character',
    too_big: 'the chapter may be at most 8 characters',
    invalid_format: 'the chapter must be a Roman numeral such as I, II or IV',
  },
  title: TITLE_HINTS,
};

/**
 * The same, for the fields `browse` accepts. Separate from the search
 * guidance because the two schemas differ: search's `chapter` must be a
 * Roman numeral of at most 8 characters, while browse's is the identifier
 * the hierarchy prints, capped only by length.
 */
const BROWSE_HINTS: Hints = {
  subtitle: {
    too_small: 'the subtitle must be at least one character',
    too_big: 'the subtitle may be at most 20 characters — the hierarchy prints it as A or B',
  },
  subchapter: {
    too_small: 'the subchapter must be at least one character',
    too_big: 'the subchapter may be at most 20 characters — the hierarchy prints it as I or II',
  },
  chapter: {
    too_small: 'the chapter must be at least one character',
    too_big: 'the chapter may be at most 20 characters — the hierarchy prints it as I or II',
  },
  part: {
    too_small: 'the part must be at least one character',
    too_big: 'the part may be at most 20 characters — the hierarchy prints it as 4',
  },
  subpart: {
    too_small: 'the subpart must be at least one character',
    too_big: 'the subpart may be at most 20 characters — the hierarchy prints it as B',
  },
  subjgrp: {
    too_small: 'the subject group must be at least one character',
    too_big:
      'the subject group may be at most 40 characters — it is the eCFR node id, such as ECFRd158704dcab040e',
  },
};

/**
 * Guidance for the citation a section read accepts. The schema caps its
 * length; whether it names a real provision is a separate check with its
 * own message.
 */
const CITATION_HINTS: Hints = {
  input: {
    too_small: 'the citation must be at least one character',
    too_big: 'the citation may be at most 120 characters',
  },
  title: TITLE_HINTS,
};

/**
 * Validate a search input against the schema the service uses.
 *
 * Exported so the CLI can refuse a bad flag BEFORE the index is opened: a
 * rejected flag is the reader's mistake, and it must not be billed to a
 * 2-3 MB sync — the same rule the query length follows.
 *
 * The errors are the service's plain-language ones, so the CLI and the API
 * cannot drift in what they say about a rejected search.
 */
export function validateSearchInput(input: SearchInput): z.infer<typeof searchInputSchema> {
  const parsed = searchInputSchema.safeParse(input);
  if (!parsed.success) toServiceError(parsed.error, SEARCH_HINTS);
  return parsed.data;
}

function toServiceError(error: unknown, hints: Hints): never {
  if (error instanceof z.ZodError) {
    const details = error.issues
      .map((issue) => {
        const field = issue.path.join('.') || 'input';
        // The hint must state the rule that was broken — a field can break
        // more than one — so the lookup is by rule as well as by field.
        return hints[field]?.[issue.code] ?? `${field}: ${issue.message}`;
      })
      .join('; ');
    throw new ServiceError(`invalid input: ${details}`, 'invalid_input');
  }
  throw error;
}

/**
 * Permalink to the SAME provision at a DATED revision on ecfr.gov — the
 * `/on/<date>/…` form, which keeps the date in the canonical path (the
 * `/current/` form drops it).
 *
 * Verified 2026-10-20 against the live site: both forms answer 302 to a
 * canonical path that PRESERVES the date, e.g.
 *   /on/2026-10-16/title-38/section-4.125
 *     -> /on/2026-10-16/title-38/chapter-I/part-4/subpart-B/subject-group-…/section-4.125
 * The appendix form needs the citation URL-ENCODED (the unencoded form
 * answers 404):
 *   /on/2026-10-16/title-38/appendix-Appendix%20A%20to%20Part%204
 *     -> /on/2026-10-16/title-38/chapter-I/part-4/appendix-Appendix%20A%20to%20Part%204
 *
 * The URL shapes themselves live in `src/core/urls.ts` (CR-16), shared with
 * the point-in-time read in `src/core/historical.ts`.
 */

/** Sections are numeric citations; everything else is an appendix name. */
function kindForCitation(citation: string): 'section' | 'appendix' {
  return /^\d/.test(citation) ? 'section' : 'appendix';
}

/**
 * Paste-ready display form for hits.
 *
 * Title 38 keeps its published form (`38 C.F.R. § 4.130`): that string is a
 * frozen contract — SPEC §6 and the tests that pin it. Every other title
 * uses the plain form (`32 CFR § 70.1`). The display form must NAME the
 * authority, because two authorities are never blended into one unlabeled
 * list (multi-title design, 2026-11-13). Title 38 appendices keep their
 * bare names. Other appendices carry their title prefix.
 */
function displayCitation(kind: 'section' | 'appendix', citation: string, title: number): string {
  if (kind === 'appendix') return `${title} CFR ${citation}`;
  if (title === DEFAULT_TITLE) return `38 C.F.R. § ${citation}`;
  return `${title} CFR § ${citation}`;
}

/**
 * The verification gap for a stored key, or null when an exact official
 * link can be established.
 *
 * A key is part-scoped only when sync minted it — that happens when ONE
 * citation named DIFFERENT texts in different parts of a title, so by
 * construction the upstream citation it was minted from is held by more
 * than one record in that title. No single eCFR page can therefore be
 * claimed for this record: `section-4.125` (if it resolved at all) would
 * name the citation, not WHICH part's text is being quoted.
 *
 * @param citation The stored key as the index holds it.
 * @param part The row's part column, when it has one.
 * @param title The row's title.
 * @returns The gap text, or null for a key that carries no part scope.
 */
function verificationGap(citation: string, title: number): string | null {
  const upstream = upstreamCitation(citation);
  if (upstream === citation) return null;
  return (
    `no exact official link: the index holds this record as "${citation}" because ` +
    `"${upstream}" names different texts in different parts of Title ${title}; ` +
    'the upstream locator alone cannot say which one is being quoted'
  );
}

/** Strip trailing paragraph designators: `3.350(a)(4)` → `3.350`. */
function stripParagraphSuffix(query: string): string {
  // Loop with a flat anchored pattern instead of one nested quantifier —
  // identical behavior, and linear-time for ReDoS checkers.
  let stripped = query.trim();
  for (;;) {
    const next = stripped.replace(/\s*\([a-z0-9]{1,4}\)$/i, '');
    if (next === stripped) return next;
    stripped = next;
  }
}

/**
 * A citation, with the CFR title it NAMES when it names one.
 *
 * `32 CFR § 70.1` names Title 32; `4.125` uses the request's scope.
 */
interface ResolvedCitation {
  readonly kind: 'section' | 'appendix';
  readonly citation: string;
  readonly title: number | undefined;
}

/**
 * The provision a citation names, and the authority it names with it.
 *
 * The title-named parser runs FIRST: a citation that names its title is
 * the form the product prints, and it settles the authority on its own.
 */
function parseCitation(input: string): ResolvedCitation | null {
  const titled = normalizeTitledCitation(input);
  if (titled !== null) return titled;
  const plain = normalizeCitation(input);
  return plain === null ? null : { ...plain, title: undefined };
}

/** The quotes a query may wrap a citation in. */
const QUOTE_CHARS = ['"', "'", '\u201C', '\u201D', '\u2018', '\u2019'];

/**
 * A query stripped of the wrapping a typist puts around a citation: the
 * spaces, the quotes around it, and a trailing comma, full stop or
 * semicolon.
 *
 * `FAR 52.204-25,`, `"52.204-25"` and `52.204-25.` name the same clause
 * `FAR 52.204-25` names — the punctuation around a citation says nothing
 * about the provision — so the whole-query reader sees ONE citation in each
 * of them.
 *
 * The words AROUND a citation are not touched. A query that carries one
 * among other words ("FAR 52.204-25 safeguarding") names no citation at
 * all: the words around a clause do not decide what the query is about, and
 * a number that is not a citation ("volume 4.5") is not one.
 */
function trimQueryWrapper(query: string): string {
  const trimmed = query
    .trim()
    .replace(/[,.;]+$/, '')
    .trim();
  if (trimmed.length < 2) return trimmed;
  const first = trimmed[0] ?? '';
  const last = trimmed[trimmed.length - 1] ?? '';
  if (!QUOTE_CHARS.includes(first) || !QUOTE_CHARS.includes(last)) return trimmed;
  return trimmed.slice(1, -1).trim();
}

/**
 * An appendix NAME in full: "Appendix A to Part 4", "Appendix F to Chapter 2".
 *
 * The appendix grammar accepts any name that begins with "appendix", so a
 * query that trails prose after one ("Appendix B of the manual") is not a
 * citation here: the query has to BE the citation, and the words around a
 * name are not part of it.
 */
const APPENDIX_NAME_RE = /^appendix\s+[a-z0-9]+$/i;

/** The same name with the part, chapter or subpart it hangs on. */
const APPENDIX_NAME_SCOPED_RE =
  /^appendix\s+[a-z0-9]+\s+to\s+(?:part|chapter|subpart)\s+[a-z0-9]+$/i;

/**
 * Is this citation the WHOLE query? A section number is exact already; an
 * appendix name must be a name in full.
 */
function isWholeCitation(citation: ResolvedCitation): boolean {
  if (citation.kind === 'section') return true;
  return (
    APPENDIX_NAME_RE.test(citation.citation) || APPENDIX_NAME_SCOPED_RE.test(citation.citation)
  );
}

/**
 * What a search query cites: a provision or a whole part, and a warning when the scope omits it.
 *
 * ONE citation: the query that IS a citation — the whole query, once the
 * wrapping around it is trimmed. A query that carries a citation among
 * other words ("FAR 52.204-25 safeguarding") names NO citation here: the
 * words around a clause do not decide what the query is about, and a
 * number that is not a citation ("volume 4.5") is not one. Such a query
 * answers with its words, exactly as it always has.
 */
function readCitedScope(query: string, scope: TitleScope) {
  // A title that does not exist is the whole answer, and the clause beside
  // it is a red herring: "99 CFR 1.1" is refused for its title, so no
  // clause is read out of it and no clause notice is added on top.
  const unreal = titlesCitedIn(query).some((title) => !isTitle(title));
  const parsed = unreal ? null : parseCitation(stripParagraphSuffix(trimQueryWrapper(query)));
  // The query must BE the citation and nothing else: a name that trails
  // prose ("Appendix B of the manual") names no citation.
  const citation = parsed !== null && isWholeCitation(parsed) ? parsed : null;
  const namedPart = parseAgencyPart(query);
  const citedTitle = citation?.title ?? namedPart?.title;
  const scopeNotice =
    scope !== 'all' && citedTitle !== undefined && citedTitle !== scope
      ? `The citation names Title ${citedTitle}, outside the Title ${scope} search scope. Pass title=${citedTitle} to search that title.`
      : null;
  return { citation, namedPart, citedTitle, scopeNotice };
}

/** The scope a look covered: the title it covered, and the titles that hold the citation elsewhere. */
interface CitationLook {
  /** The title the look covered; 'all' when it covered every title. */
  readonly title: TitleScope;
  /** Whether that scope holds the citation. */
  readonly held: boolean;
  /** The titles that hold the citation outside the scope the look covered. */
  readonly otherTitles: readonly number[];
}

/**
 * The scope a notice about a missing clause speaks of.
 *
 * A look that covered ONE title never makes a claim about the whole index:
 * "Title 48 in this index does not hold 4.130" is a claim about Title 48,
 * and "This index does not hold 4.130" is a claim about every title the
 * index holds — a claim the look never made. A part filter names the
 * part, because the results stand for that part.
 */
function lookSubject(look: CitationLook, part: string | undefined): string {
  if (look.title === 'all') {
    return part === undefined ? 'This index' : `Part ${part} in this index`;
  }
  return part === undefined
    ? `Title ${look.title} in this index`
    : `Part ${part} of Title ${look.title} in this index`;
}

/**
 * The clause a query names that this index does not hold.
 *
 * A query that IS a citation this index does not hold is UNANSWERED: the
 * clause was not found, and the keyword results that stand in for it are
 * not it. A citation the index holds but a filter excluded is NOT a miss —
 * the filter says why it is not here — and neither is a citation whose
 * title is outside the search scope: the scope notice says that.
 *
 * `look` is the answer to ONE question — does that scope hold that
 * citation — and it is asked with the same lookup a section read uses, so
 * a citation the index holds part-scoped (`4.125 (part 4)`) is held here
 * too. A result that IS the citation answers the query, and the notice
 * that says the scope does not hold it must never stand above such a
 * result.
 *
 * The notice speaks of the scope the look covered, and never of the whole
 * index when the look covered one title: see {@link lookSubject}. When
 * another title DOES hold the citation, the notice says so — the clause
 * is not missing from the index, it is missing from the scope that was
 * searched.
 *
 * @returns Whether the exact lookup failed, and the note every surface
 *   shows: the web page's status line, the command line's warning, the
 *   API's `notice` and MCP's search result.
 */
function missingClause(
  citation: ResolvedCitation | null,
  scopeNotice: string | null,
  look: CitationLook | null,
  part: string | undefined,
): { readonly missing: boolean; readonly note: string | null } {
  if (citation === null || look === null || scopeNotice !== null || look.held) {
    return { missing: false, note: null };
  }
  const notes = [
    `${lookSubject(look, part)} does not hold ${citation.citation}, so no exact clause was found; ` +
      'the results are keyword matches',
  ];
  if (look.otherTitles.length > 0) {
    const titles = look.otherTitles;
    const named = titles.length === 1 ? `Title ${titles[0]}` : `Titles ${titles.join(' and ')}`;
    const verb = titles.length === 1 ? 'holds' : 'hold';
    const elsewhere = `${named} in this index ${verb} ${citation.citation}`;
    // A citation that names its own title is that title's provision, so a
    // same-numbered provision in another title is a different authority:
    // the notice says where it is, and does not offer to search it.
    notes.push(
      citation.title === undefined && titles.length === 1
        ? `${elsewhere}; pass title=${titles[0]} to search that title`
        : elsewhere,
    );
  }
  return { missing: true, note: notes.join('. ') };
}

/**
 * The grounding split of a query; an agency name read as a title is never an unmatched word.
 *
 * A query that IS a citation the index does not hold is UNANSWERED: the
 * citation is named as the thing no hit answered, so the web caution, the
 * command line, the API and MCP all say the clause was not found instead of
 * answering with keyword noise. A number contributes no query terms (it is a
 * bare numeral), so without this the split was empty and every surface went
 * quiet.
 */
function groundQuery(
  query: string,
  scope: TitleScope,
  hits: readonly PresentedHit[],
  exact: { readonly citation: ResolvedCitation | null; readonly missing: boolean },
) {
  const read = grounding(queryTerms(query, scope), hits);
  const agency = parseAgencyCitation(stripParagraphSuffix(query));
  if (agency?.kind !== 'section') {
    if (!exact.missing || exact.citation === null) return read;
    // The citation may already be named as a term no hit answered — a quoted
    // query names it as a phrase — so it is said once, not twice.
    if (read.unmatchedTerms.includes(exact.citation.citation)) return read;
    return { ...read, unmatchedTerms: [...read.unmatchedTerms, exact.citation.citation] };
  }
  const { unmatchedTerms } = grounding(queryTerms(agency.citation, scope), hits);
  return {
    ...read,
    unmatchedTerms: exact.missing ? [agency.citation, ...unmatchedTerms] : unmatchedTerms,
  };
}

/** First sentence(s) of a section's text, capped at ~200 chars on a boundary. */
function excerpt(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= 200) return clean;
  const window = clean.slice(0, 200);
  const stop = Math.max(
    window.lastIndexOf('. '),
    window.lastIndexOf('? '),
    window.lastIndexOf('! '),
  );
  if (stop >= 100) return clean.slice(0, stop + 1);
  const word = window.lastIndexOf(' ');
  return `${window.slice(0, word > 0 ? word : 200)}…`;
}

/** A stored row in the shape of a search hit, for provisions the ranked search did not supply. */
function hitFromRow(row: SectionRow, score: number): SearchHit {
  const { title, citation, kind, heading, part, path, issueDate } = row;
  const snippet = excerpt(row.text);
  return { title, citation, kind, heading, part, path, snippet, issueDate, score, matches: [] };
}

/** What a miss, or a lone match, leaves open on an index that lacks titles, by choice or not. */
function absentTitlesNote(store: Store): string | undefined {
  const held = store.chosenTitles();
  const wanted = store.activeTitleCatalog() ?? (held === undefined ? [] : ACTIVE_TITLES);
  const absent = wanted.filter((title) => !store.holdsTitle(title));
  if (absent.length === 0) return undefined;
  const scope =
    held === undefined
      ? `does not hold CFR Title ${absent.join(', ')}. That was not checked`
      : `holds only CFR Title ${held.join(', ')}. No other title was checked`;
  return `this index ${scope}, and a citation without its title may also match one of them`;
}

const isTitle = (title: number): boolean => title >= 1 && title <= 50;

function noSuchTitle(titles: readonly number[]): string {
  return `CFR Title ${titles.join(', ')} does not exist (titles run from 1 to 50)`;
}

/** Says which of the `titles` a request names do not exist, or are not in the index at all. */
function unheldTitlesNote(store: Store, titles: readonly number[]): string | undefined {
  const named = [...new Set(titles)];
  const unreal = named.filter((title) => !isTitle(title));
  const unheld = named.filter((title) => isTitle(title) && !store.holdsTitle(title));
  const notes = unreal.length === 0 ? [] : [noSuchTitle(unreal)];
  if (unheld.length > 0) notes.push(`CFR Title ${unheld.join(', ')} is not in this index`);
  return notes.join('. ') || undefined;
}

/** Said when a dated read took its title from the index, because the request named none. */
export function inferredTitleNote(
  requested: number | undefined,
  citation: string,
  used: number,
): string | undefined {
  if (requested !== undefined || parseCitation(citation)?.title !== undefined) return undefined;
  return `The citation names no title. It was read as CFR Title ${used}, the only one in this index`;
}

/** `32 CFR 70.1` or `32 C.F.R. part 70` in text: the title and the start of its number. */
const CITED_TITLE = /(?<![\w.–—-])(\d{1,2}) ?C\.? ?F\.? ?R\.? ?(?:§§?|parts?|sections?|) ?\d/gi;

/**
 * The titles named by full citations inside a longer query, as in "what does 32 CFR 70.1 say".
 * A number that continues another one, as in `52.232-32 CFR`, is not a title.
 */
function titlesCitedIn(query: string): number[] {
  const cited = query.replace(/\s+/g, ' ').matchAll(CITED_TITLE);
  return [...cited].map((match) => Number(match[1]));
}

/** What the titles held leave open for a search: hits may only mention a cited number. */
function searchCoverageNote(
  store: Store,
  search: { readonly query: string; readonly scope: TitleScope; readonly total: number },
  citedTitle: number | undefined,
  citation: ResolvedCitation | null,
): string | undefined {
  const { query, scope, total } = search;
  const exact = citedTitle === undefined ? [] : [citedTitle];
  const named = citation === null && citedTitle === undefined ? titlesCitedIn(query) : exact;
  if (scope !== 'all') return unheldTitlesNote(store, [...named, scope]);
  if (named.length > 0) return unheldTitlesNote(store, named);
  return total === 0 || citation !== null ? absentTitlesNote(store) : undefined;
}

/** A citation report, with a note when the titles held limit what it proves. */
export type CitationCheck = CitationVerificationReport & { readonly indexNotice?: string };

/** Verify every citation in `text`; see {@link absentTitlesNote} for the bare ones. */
export function checkCitations(store: Store, text: string, defaultTitle?: number): CitationCheck {
  return store.readSnapshot(() => {
    const report = verifyCitationsInStore(store, text, defaultTitle);
    const bare = report.citations.some(({ raw }) => raw.trimStart().startsWith('§'));
    const note = bare && defaultTitle === undefined ? absentTitlesNote(store) : undefined;
    return note === undefined ? report : { ...report, indexNotice: note };
  });
}

/** Stale-index warning shared by search and section reads. */
function noticeFor(
  status: Pick<IndexStatus, 'issueDate' | 'syncedAt' | 'stale' | 'maxAgeDays'>,
  title: number,
): string | null {
  if (!status.stale) return null;
  return (
    `local index is stale (issue date ${status.issueDate ?? 'unknown'}, ` +
    `synced ${status.syncedAt ?? 'never'}, limit ${status.maxAgeDays} days) — ` +
    'verify against the current eCFR before relying on this text; for the version ' +
    'in force on a past date (e.g. the date of claim) use the eCFR point-in-time ' +
    `URL /on/<YYYY-MM-DD>/title-${title}/section-<citation>`
  );
}

/**
 * Read-only operations over the local index.
 *
 * The index holds every enabled CFR title's rows. Search defaults to all
 * stored titles; a section read resolves the named/inferred title or a
 * unique match, and single-title operations name the title or require a
 * unique indexed title (multi-title design, 2026-11-13).
 */
export class CFRService {
  private readonly store: Store;
  private readonly maxAgeDays: number;
  /** The authority the freshness/status surface describes. */
  private readonly statusTitle: number;
  private readonly expectedTitles: (() => readonly number[]) | undefined;
  private readonly codifiedTextNotices: readonly CodifiedTextRule[];
  /**
   * True when this service serves the curated demo store (`serve --demo`).
   * Public because the HTTP layer serves the demo browser shell from it —
   * one source of truth for every surface that labels demo material.
   */
  readonly demo: boolean;
  /**
   * Optional point-in-time stack (batch-7 D2 diff, batch-8 E1 redline):
   * injected by `serve`/`mcp`, absent in plain index readers and tests — the
   * facades below fail closed without it.
   */
  private readonly ecfr: EcfrApi | undefined;
  private readonly logger: Logger | undefined;
  /**
   * Memoised part-number → display-title maps, one per title: a title's
   * structure tree names ITS parts, and a Title 32 part 70 is not Title
   * 38's part 70.
   */
  private partTitles: Map<string, Map<string, string>> = new Map();

  constructor(
    store: Store,
    maxAgeDays: number,
    ecfr?: EcfrApi,
    logger?: Logger,
    options: {
      readonly statusTitle?: number;
      readonly demo?: boolean;
      /** The titles the index should hold, asked at each use: another process may change them. */
      readonly expectedTitles?: () => readonly number[];
      /** Default: the checked-in `codified-text-notices.json`. */
      readonly codifiedTextNotices?: readonly CodifiedTextRule[];
    } = {},
  ) {
    this.store = store;
    this.maxAgeDays = maxAgeDays;
    this.ecfr = ecfr;
    this.logger = logger;
    // The freshness/status surface describes ONE authority: Title 38 when
    // it is enabled, else the first configured title. A CFR_TITLES list
    // without 38 is supported (config.titleSyncOrder), and reporting the
    // un-indexed Title 38 there made a healthy store look empty (review
    // finding F3).
    this.statusTitle = options.statusTitle ?? DEFAULT_TITLE;
    this.expectedTitles = options.expectedTitles;
    this.codifiedTextNotices = options.codifiedTextNotices ?? loadCodifiedTextNotices();
    // `serve --demo` (and `search --demo`) serve the curated demo store;
    // every response that returns text then carries `demo: true` so a
    // client can tell demo material from indexed source text.
    this.demo = options.demo === true;
  }

  search(input: SearchInput): SearchResponse {
    return this.store.readSnapshot(() => this.searchIndexed(input));
  }

  private searchIndexed(input: SearchInput): SearchResponse {
    const { query, page, perPage, part, kind, chapter, title } = validateSearchInput(input);
    const scope: TitleScope = title ?? 'all';
    const now = Date.now();
    const { citation, namedPart, citedTitle, scopeNotice } = readCitedScope(query, scope);
    const listing = this.listPart({ query, page, perPage, part, kind, chapter }, scope, namedPart);
    const listed = listing !== undefined;
    const outcome =
      listing ?? this.store.search({ query, page, perPage, part, kind, chapter, title: scope });
    const direct =
      citation === null || scopeNotice !== null
        ? { pins: [] }
        : this.directHits(query, citation, { part, kind, chapter }, scope, now);
    const pins = direct.pins;

    let hits = outcome.hits.map((hit) => this.presentHit(hit, false, now));
    let total = outcome.total;
    if (pins.length > 0) {
      // The pin-adjusted total must be identical on every page: the union of
      // all pages is what `total` describes, and each pin is part of that
      // union whether FTS found it or not.
      total += pins.filter((pin) => !pin.inResults).length;
      // Later pages drop their natural copy of the pinned provisions: they
      // were already shown on page 1, so keeping them would duplicate the
      // hit across the pagination sequence. A pin is identified by its
      // (title, citation) PAIR: the same citation in two titles is two
      // provisions, and dropping one of them would hide a title's copy.
      const pinned = new Set(pins.map((pin) => `${pin.title}:${pin.citation}`));
      hits = hits.filter((hit) => !pinned.has(`${hit.title}:${hit.citation}`));
      if (page === 1) hits = [...pins, ...hits];
    }

    // A query that IS a citation this index does not hold is UNANSWERED:
    // the clause was not found, and the keyword results that stand in for it
    // are not it. A citation the index holds but a filter excluded is not a
    // miss — the filter says why it is not here. And a result that IS the
    // citation answers the query, so the notice that says the scope does
    // NOT hold it must never stand above such a result.
    const look = citation === null ? null : this.lookForCitation(citation, scope);
    const exact = missingClause(citation, scopeNotice, look, part);

    const freshness = this.searchFreshness(scope, hits, now);
    const coverage = searchCoverageNote(this.store, { query, scope, total }, citedTitle, citation);
    const unlisted =
      namedPart === null || listed || scopeNotice !== null
        ? null
        : `Title 48 part ${namedPart.part} has nothing to list in this index, or with the filters given, so this is an ordinary keyword search`;
    const groundingTerms = listed
      ? grounding([], hits)
      : groundQuery(query, scope, hits, { citation, missing: exact.missing });
    return {
      query,
      page,
      perPage,
      total,
      matchMode: outcome.matchMode,
      hits,
      ...freshness,
      notice:
        [agencyProblem(query), exact.note, unlisted, freshness.notice, coverage, scopeNotice]
          .filter(Boolean)
          .join('. ') || null,
      demo: this.demo,
      matchedTerms: groundingTerms.matchedTerms,
      unmatchedTerms: groundingTerms.unmatchedTerms,
    };
  }

  /**
   * Pin the exact provision(s) when the query itself is a citation —
   * adjudicators paste `38 CFR 4.130(a)` constantly, and keyword noise above
   * the exact section would be a correctness failure.
   *
   * A titled citation pins only its own title's copy and only if that title
   * is in scope. An untitled citation pins every copy in scope.
   *
   * Computed on every page so the pin-adjusted `total` stays consistent
   * across the pagination sequence; only page 1 prepends the hits
   * themselves. Honors the part/kind/chapter filters; `total` only counts a
   * pin when FTS did not already return it.
   */
  private directHits(
    query: string,
    normalized: ResolvedCitation,
    filters: {
      readonly part: string | undefined;
      readonly kind: 'section' | 'appendix' | undefined;
      readonly chapter: string | undefined;
    },
    scope: TitleScope,
    now: number,
  ): {
    readonly pins: (PresentedHit & { readonly inResults: boolean })[];
  } {
    const pinScope = normalized.title ?? scope;
    const rows =
      pinScope === 'all'
        ? this.store.sectionsForCitation(normalized.citation, normalized.kind)
        : [this.store.getSection(normalized.citation, normalized.kind, pinScope)].filter(
            (row): row is SectionRow => row !== null,
          );
    const pins: (PresentedHit & { readonly inResults: boolean })[] = [];
    for (const row of rows) {
      if (filters.part !== undefined && row.part !== filters.part) continue;
      if (filters.kind !== undefined && row.kind !== filters.kind) continue;
      if (filters.chapter !== undefined && row.chapter !== filters.chapter) continue;
      // The membership check MUST use the tier the candidate set came from —
      // the OR tier, the only candidate tier. Asking about the AND tier would
      // report a pinned citation as "not in the results" when the candidate
      // set holds it, and the pin would then be counted twice in `total`.
      const inResults = this.store.hasSearchMatch('or', query, row.citation, row.title, scope);
      // Fabricated bm25, strictly better than any real score, so array order
      // and score order agree; `direct: true` is the reliable client signal.
      const plain = hitFromRow(row, -1_000_000);
      const matches = visibleMatches(queryTerms(query, scope), plain);
      const hit = this.presentHit({ ...plain, matches }, true, now, inResults);
      pins.push({ ...hit, inResults });
    }
    return { pins };
  }

  /**
   * One page of the part a query like `FAR Part 15` names. `undefined` leaves
   * it to the ordinary search: the caller's own scope or part filter says
   * otherwise, or the part holds nothing (`FAR Part 91` is an aviation rule).
   */
  private listPart(
    query: SearchQuery,
    scope: TitleScope,
    named: { readonly title: number; readonly part: string } | null,
  ): SearchOutcome | undefined {
    if (named === null || (scope !== 'all' && scope !== named.title)) return undefined;
    if (query.part !== undefined && query.part !== named.part) return undefined;
    const { rows, total } = this.store.listProvisions({ ...query, ...named });
    if (total === 0) return undefined;
    const hits = rows.map((row) => hitFromRow(row, 0));
    return { hits, total, page: query.page, perPage: query.perPage, matchMode: 'or' };
  }

  /** Attach display citation, source URL, direct flag, and inResults to a raw hit. */
  private presentHit(hit: SearchHit, direct: boolean, now: number, inResults = true): PresentedHit {
    // The row's own kind: part-scoped and free-form citations defeat any
    // lexical re-guess (review finding F2).
    const kind = hit.kind;
    const partTitleValue =
      hit.part === null || hit.part === undefined
        ? null
        : (this.partTitleMap(hit.title).get(hit.part) ?? null);
    // A part-scoped key carries no exact official link: say so rather than
    // handing over a URL that may resolve to a different provision.
    const gap = verificationGap(hit.citation, hit.title);
    return {
      ...hit,
      indexStale: this.indexFreshness(hit.title, now).stale,
      citationDisplay: displayCitation(kind, hit.citation, hit.title),
      sourceUrl: gap === null ? sourceUrlFor(hit.citation, kind, hit.title) : null,
      sourceUrlAtIndexDate:
        gap === null ? datedSourceUrlFor(hit.citation, kind, hit.issueDate, hit.title) : null,
      sourceUrlGap: gap,
      direct,
      inResults,
      partTitle: partTitleValue,
      ...codifiedTextNoticeFor(this.codifiedTextNotices, hit.title, hit.path),
    };
  }

  /**
   * Actionable not-found guidance: a section-shaped citation that missed the
   * index may be reserved, removed, or simply outside the title it was
   * looked for in — so say that, link the provision on eCFR, and surface
   * indexed sections that mention it (neighbors like `4.151a` frequently
   * explain the gap).
   *
   * A miss whose upstream name is held PART-SCOPED names those records as
   * candidates instead: the scope is what tells them apart, and only the
   * caller can choose — silently returning one of them would be returning a
   * different provision than the one asked for.
   *
   */
  private notFoundMessage(citation: string, title: number | undefined): string {
    const mentions = this.store
      .search({ query: `"${citation}"`, page: 1, perPage: 5, title: title ?? 'all' })
      .hits.filter((hit) => hit.citation.toLowerCase() !== citation.toLowerCase())
      .map((hit) => displayCitation(hit.kind, hit.citation, hit.title));
    const parts = [`no indexed content for citation ${citation}`];
    if (title !== undefined) {
      parts[0] += ` in Title ${title}`;
      parts.push(`verify it on eCFR: ${sourceUrlFor(citation, kindForCitation(citation), title)}`);
    }
    const candidates = this.partScopedCandidates(citation, title);
    if (candidates !== '') parts.push(candidates);
    const coverage = this.coverageNote(title);
    if (coverage !== undefined) parts.push(coverage);
    if (mentions.length > 0) parts.push(`Indexed sections that mention it: ${mentions.join(', ')}`);
    return parts.join('. ');
  }

  /** What the titles held leave open for a read of `title`, or of a citation without one. */
  private coverageNote(title: number | undefined): string | undefined {
    return title === undefined
      ? absentTitlesNote(this.store)
      : unheldTitlesNote(this.store, [title]);
  }

  private uniqueSection(citation: string, rows: readonly SectionRow[]): SectionRow | undefined {
    if (rows.length > 1) {
      const choices = rows.map((row) => displayCitation(row.kind, row.citation, row.title));
      throw new ServiceError(
        `ambiguous citation ${citation}; specify a CFR title: ${choices.join(', ')}`,
        'invalid_input',
      );
    }
    return rows[0];
  }

  /**
   * The LOOK a search makes for a citation: the title it covers, whether
   * that title holds the citation, and which other titles hold it.
   *
   * The look is the title the citation names, or the title the search runs
   * in, or every title when it names none — the same scope the search PIN
   * uses, so the notice and the pin agree on which authority was asked
   * for. A look that covered one title never makes an index-wide claim.
   *
   * A bare `4.125` is not a stored key when the index holds `4.125 (part
   * 4)` and `4.125 (part 5)`: the scope is what tells the two apart. A
   * section read answers such a citation with the part-scoped candidates
   * ({@link partScopedCandidates}), so the SAME lookup answers here: a
   * citation the index holds part-scoped is HELD, and the search must not
   * say the scope does not hold it.
   *
   * @param citation The citation the query names.
   * @param scope The title the search runs in.
   */
  private lookForCitation(citation: ResolvedCitation, scope: TitleScope): CitationLook {
    const title = citation.title ?? scope;
    const holding = new Set<number>();
    for (const row of this.store.sectionsForCitation(citation.citation, citation.kind)) {
      holding.add(row.title);
    }
    for (const row of this.store.partScopedSiblings(citation.citation)) {
      holding.add(row.title);
    }
    const held = title === 'all' ? holding.size > 0 : holding.has(title);
    const otherTitles =
      title === 'all' ? [] : [...holding].filter((held) => held !== title).sort((a, b) => a - b);
    return { title, held, otherTitles };
  }

  /**
   * The part-scoped records a bare upstream citation names, formatted for a
   * miss message.
   *
   * A bare `4.125` is not a stored key when the index holds `4.125 (part 4)`
   * and `4.125 (part 5)` — the scope is what tells the two apart — so the
   * miss lists them rather than resolving to one of them. Siblings in ANOTHER
   * title are named with the `title=N` the caller needs, whether or not a
   * title was asked for: a real name the index holds elsewhere must read as
   * a scoped miss (404 with guidance), never as "not a citation at all"
   * (400) — which is how every other cross-title name already reads.
   *
   * @param citation The bare (un-scoped) citation the read asked for.
   * @param title The title the read named, when it named one.
   * @returns The candidate sentence, or '' when the index holds no
   *   part-scoped record under this citation.
   */
  private partScopedCandidates(citation: string, title: number | undefined): string {
    const scope = title;
    const siblings = this.store.partScopedSiblings(citation);
    const inScope = siblings.filter((row) => row.title === scope);
    const messages: string[] = [];
    if (inScope.length > 0) {
      const names = inScope.map((row) => row.citation).join(', ');
      messages.push(`${citation} is stored part-scoped as ${names} — read one of those`);
    }
    for (const row of siblings) {
      if (row.title === scope) continue;
      messages.push(`Title ${row.title} holds ${row.citation}; pass title=${row.title}`);
    }
    return messages.join('. ');
  }

  /**
   * The title a read names, parsed by the same rule the search uses.
   *
   * `undefined` means the read named no title (see {@link resolveSection}).
   */
  private parseTitle(value: number | string | undefined): TitleScope | undefined {
    const parsed = titleInputSchema.safeParse({ title: value });
    if (!parsed.success) toServiceError(parsed.error, CITATION_HINTS);
    return parsed.data.title;
  }

  /**
   * The provision a citation names, resolved against the titles the store
   * holds.
   *
   * A read names one provision. An untitled citation must resolve uniquely.
   *
   * `all` is refused: a read answers with ONE provision, and "every
   * stored title" would be a search scope, not an answer.
   */
  private resolveSection(
    citation: string,
    kind: 'section' | 'appendix',
    title: TitleScope | undefined,
  ): SectionRow {
    if (title === 'all') {
      throw new ServiceError(
        'a section read names ONE title — `all` is a search-only scope; ' +
          'pass the title you want (e.g. `title=32`)',
        'invalid_input',
      );
    }
    const row =
      title === undefined
        ? this.uniqueSection(citation, this.store.sectionsForCitation(citation, kind))
        : this.store.getSection(citation, kind, title);
    if (row !== null && row !== undefined) return row;
    throw new ServiceError(this.notFoundMessage(citation, title), 'not_found');
  }

  /**
   * Fetch one section by citation (`4.125`, `§ 4.125`, `38 CFR 4.125`, …).
   *
   * The authority is settled by PRECEDENCE: the title the caller names
   * wins; a citation that names its own title (`32 CFR § 70.1`) settles it
   * next. An untitled citation must resolve uniquely in the local index.
   */
  getSection(citationInput: string, titleInput?: number | string | undefined): SectionDetail {
    return this.store.readSnapshot(() => this.readIndexedSection(citationInput, titleInput));
  }

  private readIndexedSection(
    citationInput: string,
    titleInput: number | string | undefined,
  ): SectionDetail {
    const parsed = citationInputSchema.safeParse(citationInput);
    if (!parsed.success) toServiceError(parsed.error, CITATION_HINTS);
    // An agency name (FAR, DFARS) stands for a title, so it is read BEFORE
    // the ordinary citation parse: a prefix that disagrees with its part is
    // reported here, not corrected.
    const agency = parseAgencyCitation(parsed.data);
    if (agency !== null && agency.kind === 'mismatch') {
      throw new ServiceError(agency.message, 'invalid_input');
    }
    const problem = agencyReadProblem(parsed.data);
    if (problem !== undefined) throw new ServiceError(problem, 'invalid_input');
    // A body the strict grammar does not model is read the way the `48 CFR` form is.
    if (agency !== null && agency.kind === 'loose') {
      return this.readLooseSection(`${agency.title} CFR ${agency.body}`, titleInput);
    }
    const normalized = agency ?? parseCitation(parsed.data);
    if (normalized === null) {
      // The strict grammar exists to keep search-pin heuristics honest. A
      // READ, though, should serve every stored provision: part-scoped
      // disambiguation keys and free-form appendix names (Supplement/SFAR/
      // Index shapes) are citations the store resolves exactly even though
      // the grammar does not model them (review finding F2, and the
      // pre-existing free-form appendix gap — only `Appendix…`-prefixed
      // names ever parsed). Fall back to an exact store lookup; the
      // not-found path keeps the contract's title=N guidance.
      return this.readLooseSection(parsed.data, titleInput);
    }
    const requested = this.parseTitle(titleInput);
    if (
      requested !== undefined &&
      requested !== 'all' &&
      normalized.title !== undefined &&
      requested !== normalized.title
    ) {
      throw new ServiceError(
        `the citation names Title ${normalized.title} but the read asked for Title ${requested} — ` +
          'name one title',
        'invalid_input',
      );
    }
    const scope = requested === undefined ? normalized.title : requested;
    const row = this.resolveSection(normalized.citation, normalized.kind, scope);
    return this.sectionDetail(row, scope === undefined);
  }

  /**
   * Read by exact stored citation, for shapes the strict grammar rejects.
   * Scope rules mirror the grammar path: a `title=N` argument or an
   * explicit `N CFR` prefix settles the authority. An untitled name must be unique.
   */
  private readLooseSection(raw: string, titleInput: number | string | undefined): SectionDetail {
    const titled = /^(\d{1,2})\s+c\.?f\.?r\.?\.?\s+(.+)$/i.exec(raw);
    const namedTitle = titled !== null ? Number(titled[1]) : undefined;
    if (namedTitle !== undefined && !isTitle(namedTitle)) {
      throw new ServiceError(noSuchTitle([namedTitle]), 'invalid_input');
    }
    // The product PRINTS `38 C.F.R. § 4.125 (part 4)`. A `§` that survived
    // the strict grammar must not become part of the key looked up here, or
    // the very citation the search hit displayed cannot be read back — the
    // round trip this path exists to serve.
    const name = (titled !== null ? (titled[2] ?? raw) : raw).replace(/^§\s*/, '');
    const requested = this.parseTitle(titleInput);
    if (
      requested !== undefined &&
      requested !== 'all' &&
      namedTitle !== undefined &&
      requested !== namedTitle
    ) {
      throw new ServiceError(
        `the citation names Title ${namedTitle} but the read asked for Title ${requested} — ` +
          'name one title',
        'invalid_input',
      );
    }
    if (requested === 'all') {
      throw new ServiceError(
        'a section read names ONE title — `all` is a search-only scope; ' +
          'pass the title you want (e.g. `title=32`)',
        'invalid_input',
      );
    }
    const scope = requested === undefined ? namedTitle : requested;
    const all = this.store.rowsForCitation(name);
    const rows = all.filter((row) => scope === undefined || row.title === scope);
    const row = this.uniqueSection(name, rows);
    if (row !== undefined) return this.sectionDetail(row, scope === undefined);
    if (all.length === 0) {
      // Nothing anywhere carries this name, so it is not a citation this
      // index knows — UNLESS the index holds it part-scoped, in which case
      // the name IS real and the scope is what the caller is missing: name
      // the candidates rather than refuse. Garbage keeps invalid_input, so
      // a made-up name stays distinguishable from a scoped miss (frozen
      // expectations pin exactly this for "not a citation at all").
      if (this.partScopedCandidates(name, scope) === '') {
        const refusal = `unrecognized citation: ${JSON.stringify(raw)} (expected e.g. "4.125" or "38 CFR 4.125")`;
        const coverage = this.coverageNote(scope);
        throw new ServiceError([refusal, coverage].filter(Boolean).join('. '), 'invalid_input');
      }
      throw new ServiceError(this.notFoundMessage(name, scope), 'not_found');
    }
    throw new ServiceError(this.notFoundMessage(name, scope), 'not_found');
  }

  /** `untitled` says that the read named no title, so other titles matter. */
  private sectionDetail(row: SectionRow, untitled: boolean): SectionDetail {
    const status = this.indexFreshness(row.title);
    const held = untitled ? absentTitlesNote(this.store) : undefined;
    const gap = verificationGap(row.citation, row.title);
    return {
      title: row.title,
      citation: row.citation,
      kind: row.kind,
      heading: row.heading,
      chapter: row.chapter,
      part: row.part,
      subpart: row.subpart,
      path: row.path,
      issueDate: row.issueDate,
      markdown: row.markdown,
      text: row.text,
      sourceUrl: gap === null ? sourceUrlFor(row.citation, row.kind, row.title) : null,
      sourceUrlAtIndexDate:
        gap === null ? datedSourceUrlFor(row.citation, row.kind, row.issueDate, row.title) : null,
      sourceUrlGap: gap,
      statutoryAuthority: statutoryAuthorityFor({
        sectionText: row.text,
        subpartText:
          row.part !== null && row.subpart !== null
            ? this.store.getMeta(`title.${row.title}.subpart_authority.${row.part}.${row.subpart}`)
            : null,
        partText:
          row.part !== null
            ? this.store.getMeta(`title.${row.title}.part_authority.${row.part}`)
            : null,
      }),
      references: extractReferences(row.text, row.title).map((citation) => ({
        citation,
        // Check availability within the provision's title because cross-title edges are out of scope.
        available: this.store.hasSection(citation, row.title),
      })),
      crossReferences: extractCrossTitleReferences(row.text, row.title).map((ref) => {
        const ecfrUrl = sourceUrlFor(ref.citation, 'section', ref.title);
        if (this.store.hasSection(ref.citation, ref.title)) {
          return { title: ref.title, citation: ref.citation, available: true, ecfrUrl };
        }
        const candidates = this.store
          .partScopedSiblings(ref.citation)
          .filter((sibling) => sibling.title === ref.title)
          .map((sibling) => sibling.citation);
        if (candidates.length > 0) {
          return {
            title: ref.title,
            citation: ref.citation,
            available: false,
            candidates,
            ecfrUrl,
          };
        }
        return { title: ref.title, citation: ref.citation, available: false, ecfrUrl };
      }),
      // Reverse edges keyed by the section's canonical (lowercase) citation —
      // the exact form extractReferences() stored at rebuild time. The edges
      // are the SECTION's title's edges: a cross-title edge never exists.
      citedBy: this.store.citedBy(row.citation, row.title),
      // Citation support uses the same title-scoped edges as citedBy.
      citationSupport: this.store.citationSupport(row.citation, row.title),
      indexStale: status.stale,
      notice: [noticeFor(status, row.title), held].filter(Boolean).join('. ') || null,
      ...codifiedTextNoticeFor(this.codifiedTextNotices, row.title, row.path),
      demo: this.demo,
    };
  }

  /**
   * Fetch up to {@link MAX_BATCH_CITATIONS} sections in one offline round-trip.
   * Deduplicates citations preserving order and captures per-item lookup errors
   * without failing the entire batch.
   */
  getSectionsBatch(citations: readonly string[], title?: number | string): BatchSectionsResponse {
    const cleaned: string[] = [];
    const seen = new Set<string>();
    for (const raw of citations) {
      const trimmed = raw.trim();
      if (trimmed === '') continue;
      const key = trimmed.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      cleaned.push(trimmed);
    }
    if (cleaned.length === 0) {
      throw new ServiceError(
        'citations must contain at least one non-empty citation',
        'invalid_input',
      );
    }
    if (cleaned.length > MAX_BATCH_CITATIONS) {
      throw new ServiceError(
        `batch lookup supports at most ${MAX_BATCH_CITATIONS} citations per request`,
        'invalid_input',
      );
    }
    let validatedTitle: number | undefined;
    if (title !== undefined) {
      const parsedTitle = this.parseTitle(title);
      if (parsedTitle === 'all') {
        throw new ServiceError(
          "title must be a number between 1 and 50 (not 'all')",
          'invalid_input',
        );
      }
      validatedTitle = parsedTitle;
    }
    const results: BatchSectionItem[] = [];
    let found = 0;
    for (const query of cleaned) {
      try {
        const hasExplicitTitle = /^\s*\d{1,2}\s+c\.?f\.?r\.?\b/i.test(query);
        const section = this.getSection(query, hasExplicitTitle ? undefined : validatedTitle);
        results.push({ query, ok: true, section });
        found += 1;
      } catch (error) {
        if (error instanceof ServiceError) {
          results.push({ query, ok: false, error: { code: error.code, message: error.message } });
          continue;
        }
        throw error;
      }
    }
    return {
      requested: cleaned.length,
      found,
      missing: cleaned.length - found,
      results,
    };
  }

  /** Navigate the structure tree; empty query returns the chapters. */
  browse(input: BrowseInput = {}): BrowseResult {
    const parsed = browseInputSchema.safeParse(input);
    if (!parsed.success) toServiceError(parsed.error, BROWSE_HINTS);
    if (parsed.data.subpart !== undefined && parsed.data.part === undefined) {
      throw new ServiceError("subpart navigation requires 'part'", 'invalid_input');
    }
    // A subject group hangs off a part (directly) or off a subpart, so the
    // part is the one level it always needs.
    if (parsed.data.subjgrp !== undefined && parsed.data.part === undefined) {
      throw new ServiceError("subject-group navigation requires 'part'", 'invalid_input');
    }
    const title = this.singleIndexedTitle(parsed.data.title);
    const structureJson =
      this.store.getMeta(`title.${title}.structure_json`) ??
      (title === DEFAULT_TITLE ? this.store.getMeta('structure_json') : null);
    if (structureJson === null) {
      throw new ServiceError('index has no structure data — run `cfr-free update`', 'not_found');
    }
    let structure;
    try {
      structure = parseStructure(JSON.parse(structureJson));
    } catch {
      throw new ServiceError('stored structure is unreadable — run `cfr-free update`', 'not_found');
    }
    const result = browseStructure(structure, {
      subtitle: parsed.data.subtitle,
      subchapter: parsed.data.subchapter,
      chapter: parsed.data.chapter,
      part: parsed.data.part,
      subpart: parsed.data.subpart,
      subjgrp: parsed.data.subjgrp,
    });
    const part = parsed.data.part;
    if (part === undefined) return result;
    return {
      ...result,
      children: result.children.map((entry) => {
        if (entry.type !== 'section' && entry.type !== 'appendix') return entry;
        const scoped = `${entry.identifier} (part ${part})`;
        return this.store.hasSection(scoped, title) ? { ...entry, identifier: scoped } : entry;
      }),
    };
  }

  /** Resolve a single-title operation without silently preferring one authority. */
  singleIndexedTitle(title?: number, citation?: string): number {
    if (title !== undefined) return title;
    const named = citation === undefined ? undefined : parseCitation(citation)?.title;
    if (named !== undefined) return named;
    const [only, second] = this.store.storeSummary().titles;
    if (only !== undefined && second === undefined) return only;
    const problem = citation === undefined ? undefined : agencyReadProblem(citation);
    throw new ServiceError(problem ?? 'specify a CFR title for this operation', 'invalid_input');
  }

  /** Title choices for the browser without computing per-title freshness or counts. */
  indexedTitles(): number[] {
    return this.store.indexedTitles();
  }

  /**
   * Freshness report for the local index.
   *
   * Every number here describes the SERVING title (Title 38): the issue
   * date, the row counts and the structure-drift check are that title's
   * own. A multi-title store holds other authorities' rows too, and
   * counting them here would report a healthy index as drifted.
   */
  status(): IndexStatus {
    // One coherent revision: count and expectation meta must not straddle
    // a concurrent sync (store.ts names this hazard where storeSummary
    // documents it) or health reports spurious structure drift.
    return this.store.readSnapshot(() => {
      const indexed = this.store.storeSummary().titles;
      const expected = this.expectedTitles?.();
      const serving = expected === undefined ? this.statusTitle : servingTitle(expected);
      const title = indexed.includes(serving) ? serving : (indexed[0] ?? serving);
      const prefix = title === DEFAULT_TITLE ? '' : `title.${title}.`;
      const sections = this.store.countSections(title);
      const titles = indexed.map((title) => {
        const counts = this.store.countProvisions(title);
        const titleSections = counts.sections;
        const titleAppendices = counts.appendices;
        const freshness = this.indexFreshness(title);
        return {
          title,
          issueDate: freshness.issueDate,
          syncedAt: freshness.syncedAt,
          sections: titleSections,
          appendices: titleAppendices,
          stale: freshness.stale,
          structureDrift: this.structureDrift(titleSections + titleAppendices, title),
          corpusHash:
            this.store.getMeta(`title.${title}.corpus_hash`) ??
            (title === DEFAULT_TITLE ? this.store.getMeta('corpus_hash') : null),
        };
      });
      return {
        summaryTitle: title,
        missingTitles: expected?.filter((title) => !indexed.includes(title)) ?? [],
        ...this.indexFreshness(title),
        sections,
        appendices: Number(this.store.getMeta(prefix + 'appendices_count') ?? '0'),
        parserVersion: this.store.getMeta(prefix + 'parser_version'),
        structureDrift: this.structureDrift(sections, title),
        lastChanges: this.lastChanges(prefix),
        corpusHash: this.store.getMeta(prefix + 'corpus_hash'),
        titles,
      };
    });
  }

  private searchFreshness(
    scope: TitleScope,
    hits: readonly PresentedHit[],
    now: number,
  ): Pick<SearchResponse, 'indexIssueDate' | 'indexStale' | 'notice'> {
    if (scope !== 'all') {
      const status = this.indexFreshness(scope, now);
      return {
        indexIssueDate: status.issueDate,
        indexStale: status.stale,
        notice: noticeFor(status, scope),
      };
    }

    const hitDates = new Set(hits.map((hit) => hit.issueDate));
    const staleTitles = [...new Set(hits.filter((hit) => hit.indexStale).map((hit) => hit.title))];
    staleTitles.sort((a, b) => a - b);
    const indexStale = staleTitles.length > 0;
    return {
      indexIssueDate: hitDates.size === 1 ? (hits[0]?.issueDate ?? null) : null,
      indexStale,
      notice: indexStale
        ? 'local index is stale for returned CFR title(s): ' +
          staleTitles.join(', ') +
          '. Verify against the current eCFR before relying on this text. For a point-in-time view use ' +
          '/on/<YYYY-MM-DD>/title-<title>/section-<citation>'
        : null,
    };
  }

  private indexFreshness(
    title: number,
    now = Date.now(),
  ): Pick<IndexStatus, 'issueDate' | 'syncedAt' | 'stale' | 'maxAgeDays'> {
    // Title 38's legacy keys also support snapshots built before multi-title sync.
    const prefix = title === DEFAULT_TITLE ? '' : `title.${title}.`;
    const issueDate = this.store.getMeta(prefix + 'issue_date');
    const syncedAt = this.store.getMeta(prefix + 'synced_at');
    let stale = true;
    if (syncedAt !== null) {
      const ageMs = now - Date.parse(syncedAt);
      stale = !Number.isFinite(ageMs) || ageMs > this.maxAgeDays * 24 * 60 * 60 * 1000;
    }
    return { issueDate, syncedAt, stale, maxAgeDays: this.maxAgeDays };
  }

  /** Parsed sync-change record; corrupted meta degrades to null, never throws. */
  private lastChanges(prefix: string): SyncChanges | null {
    const raw = this.store.getMeta(prefix + 'last_changes');
    if (raw === null) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
    // A syntactically valid record is not necessarily a VALID one: the
    // schema is what makes the doc comment true (CR-20).
    const result = syncChangesSchema.safeParse(parsed);
    return result.success ? (result.data as SyncChanges) : null;
  }

  /**
   * One-call readiness verdict for MCP clients: `empty` (no index yet),
   * `degraded` (structure drift — live rows disagree with the structure
   * tree, so provisions may be missing), `stale` (aged past
   * CFR_MAX_AGE_DAYS), or `ready` (query away). Precedence is
   * empty → degraded → stale → ready: incomplete data is the less safe
   * failure, and the `stale` boolean below still reports age alongside.
   * Pass a `status` already read to get the verdict on that same reading.
   */
  health(status: IndexStatus = this.status()): HealthReport {
    const titles = status.titles ?? [];
    const incomplete = status.missingTitles.length > 0;
    const stale = status.stale || titles.some((item) => item.stale);
    const state: HealthReport['status'] =
      titles.length === 0
        ? 'empty'
        : incomplete ||
            status.structureDrift === true ||
            titles.some((item) => item.structureDrift === true)
          ? 'degraded'
          : stale
            ? 'stale'
            : 'ready';
    return {
      status: state,
      issueDate: status.issueDate,
      syncedAt: status.syncedAt,
      stale,
      titles: titles.map((t) => ({
        title: t.title,
        status:
          t.sections + t.appendices === 0
            ? 'empty'
            : t.structureDrift === true
              ? 'degraded'
              : t.stale
                ? 'stale'
                : 'ready',
        issueDate: t.issueDate,
        syncedAt: t.syncedAt,
        stale: t.stale,
      })),
    };
  }

  /**
   * Compare the live row total against the structure-tree expectations
   * recorded at sync time. Null when an old index predates the expectation
   * meta. Catches both parse drift (warned at sync) and vanished rows.
   */
  private structureDrift(sections: number, title: number = DEFAULT_TITLE): boolean | null {
    const expectedSectionsRaw =
      this.store.getMeta(`title.${title}.structure_expected_sections`) ??
      (title === DEFAULT_TITLE ? this.store.getMeta('structure_expected_sections') : null);
    const expectedAppendicesRaw =
      this.store.getMeta(`title.${title}.structure_expected_appendices`) ??
      (title === DEFAULT_TITLE ? this.store.getMeta('structure_expected_appendices') : null);
    if (expectedSectionsRaw === null || expectedAppendicesRaw === null) return null;
    const expectedSections = Number(expectedSectionsRaw);
    const expectedAppendices = Number(expectedAppendicesRaw);
    if (!Number.isFinite(expectedSections) || !Number.isFinite(expectedAppendices)) return true;
    return sections !== expectedSections + expectedAppendices;
  }

  /**
   * Build (once per title per search) and return the memoised part-number →
   * display-title map for ONE title.
   *
   * Each title carries its own structure tree (`title.<N>.structure_json`);
   * the legacy global key is Title 38's, so it is the fallback there. A
   * Title 32 hit must not be labeled with Title 38's part title: the two
   * titles' part numbers are different parts.
   *
   * An EMPTY map is memoised too: a missing or unreadable structure must
   * not be re-parsed on every search.
   */
  private partTitleMap(title: number): Map<string, string> {
    // Keyed on the recorded issue date: a sync that advances the title's
    // structure invalidates the entry naturally, so the memo survives
    // across searches (review finding F10 — it used to be cleared at the
    // top of every searchIndexed, re-parsing ~0.5 MB of JSON per request).
    const issueDate =
      this.store.getMeta(`title.${title}.issue_date`) ??
      (title === DEFAULT_TITLE ? this.store.getMeta('issue_date') : null);
    const key = `${title}@${issueDate ?? 'unknown'}`;
    const cached = this.partTitles.get(key);
    if (cached !== undefined) return cached;
    const titles = new Map<string, string>();
    try {
      const structureJson =
        this.store.getMeta(`title.${title}.structure_json`) ??
        (title === DEFAULT_TITLE ? this.store.getMeta('structure_json') : null);
      if (structureJson !== null) {
        collectPartTitles(parseStructure(JSON.parse(structureJson)), titles);
      }
    } catch {
      // Unreadable or missing structure: degrade silently to an empty map.
    }
    this.partTitles.set(key, titles);
    return titles;
  }

  /** Parts present in the index, joined with titles from the structure tree. */
  listParts(title?: number): PartSummary[] {
    title = this.singleIndexedTitle(title);
    const titles = this.partTitleMap(title);
    return this.store.listParts(title).map((row) => ({
      part: row.part,
      title: titles.get(row.part) ?? null,
      sections: row.sections,
      appendices: row.appendices,
    }));
  }

  /**
   * Point-in-time diff of two eCFR issue dates (`/api/v1/diff`): a thin
   * facade over `diffIssues` so the HTTP surface shares the core's exact
   * validation and error semantics. BOTH dates are required — no default-to
   * resolution happens here (the store's `issue_date` lookup is the CLI's
   * convenience, deliberately not threaded behind this facade). Nothing is
   * prefetched: each call fetches both dates' full-title XML from eCFR,
   * through the client's own per-process document memo (see `ecfr.ts` —
   * short-lived, in memory, shared by concurrent readers of the same date).
   *
   * Every `serve`/`mcp` entrypoint injects the client and logger together;
   * the guard fails closed for test-constructed services without the diff
   * stack, so the route answers a clean mapped error instead of a crash.
   *
   * @throws {ServiceError} (`unavailable`) when no eCFR client was
   *   injected — a deployment fault, not the reader's argument;
   *   (`invalid_input`) when a date is malformed/impossible or the two dates
   *   are identical; upstream fetch failures surface as `HttpError`, or as
   *   `SemaphoreOverflowError` when the upstream fetch queue is full (the
   *   HTTP layer maps that to `503 upstream_busy`).
   */
  /** Facade over `historicalSection`, mirroring `diffBetween`: resolves the single title and fails closed without an injected eCFR client. */
  async getSectionAt(atDate: string, citation: string, title?: number): Promise<HistoricalSection> {
    const { ecfr, logger } = this;
    if (ecfr === undefined || logger === undefined) {
      throw new ServiceError(
        'historical read unavailable — no eCFR client injected',
        'unavailable',
      );
    }
    return historicalSection(
      { ecfr, logger },
      atDate,
      citation,
      this.singleIndexedTitle(title, citation),
    );
  }

  async diffBetween(fromDate: string, toDate: string, title?: number): Promise<IssueDiff> {
    const { ecfr, logger } = this;
    if (ecfr === undefined || logger === undefined) {
      throw new ServiceError('diff unavailable — no eCFR client injected', 'unavailable');
    }
    return diffIssues({ ecfr, logger }, fromDate, toDate, this.singleIndexedTitle(title));
  }

  /**
   * Facade over `redlineSection` (batch-8 E1), mirroring `diffBetween`: the
   * guard fails closed without the injected client and logger, delegating to
   * the core otherwise. BOTH dates are required on the wire (no default-to
   * resolution); the core owns every validation (malformed/impossible/identical
   * dates, non-citation) and the `not_found` tripwire for a citation missing
   * from BOTH dates. Nothing is prefetched: each call fetches both dates'
   * full-title XML from eCFR, through the client's own per-process document
   * memo (see `ecfr.ts` — short-lived, in memory, shared by concurrent
   * readers of the same date).
   *
   * Every `serve`/`mcp` entrypoint injects the client and logger together;
   * the guard fails closed for test-constructed services without the redline
   * stack, so both wire surfaces answer a clean mapped error instead of a
   * crash.
   *
   * @throws {ServiceError} (`unavailable`) when no eCFR client was
   *   injected — a deployment fault, not the reader's argument;
   *   (`invalid_input`) when a date is malformed/impossible, the two dates
   *   are identical, or the citation is not recognizable; (`not_found`) when
   *   the citation is missing from BOTH dates' parse results; upstream fetch
   *   failures surface as `HttpError`, or as `SemaphoreOverflowError` when
   *   the upstream fetch queue is full (the HTTP layer maps that to
   *   `503 upstream_busy`).
   */
  /** Verify every CFR citation found in `text` against the local offline index. */
  verifyCitations(text: string, defaultTitle?: number): CitationCheck {
    return checkCitations(this.store, text, defaultTitle);
  }

  async redlineBetween(
    fromDate: string,
    toDate: string,
    citation: string,
    title?: number,
  ): Promise<SectionRedline> {
    const { ecfr, logger } = this;
    if (ecfr === undefined || logger === undefined) {
      throw new ServiceError('redline unavailable — no eCFR client injected', 'unavailable');
    }
    const redline = await redlineSection(
      { ecfr, logger },
      fromDate,
      toDate,
      citation,
      this.singleIndexedTitle(title, citation),
    );
    const inferred = inferredTitleNote(title, citation, redline.title);
    return { ...redline, notice: [redline.notice, inferred].filter(Boolean).join('. ') };
  }
}
