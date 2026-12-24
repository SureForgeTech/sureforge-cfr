import { ServiceError } from './errors.js';
import type { SectionRow, Store } from './store.js';
import { agencyChapter } from './citations.js';
import { normalizePartNumber } from './part-number.js';
import { DEFAULT_TITLE } from './titles.js';
import {
  datedPartSourceUrlFor,
  datedSourceUrlFor,
  partSourceUrlFor,
  sourceUrlFor,
} from './urls.js';

/** Maximum input size accepted for offline citation verification. */
export const MAX_CITE_CHECK_CHARS = 200_000;
/** Maximum unique citations checked per call. */
export const MAX_CITE_CHECK_ITEMS = 100;

const SECTION_ITEM = String.raw`\d{1,4}\.\d{1,4}[a-zA-Z]{0,3}(?:-\d{1,4}(?!\.\d))?`;
const ITEM_RE = new RegExp(`^${SECTION_ITEM}$`, 'i');
const INLINE_CFR_RE = new RegExp(
  String.raw`\b(\d{1,2})\s+C\.?F\.?R\.?\s*(?:§§?\s*)?(${SECTION_ITEM}(?:\s*,\s*${SECTION_ITEM})*)`,
  'gi',
);
const SECTION_SIGN_RE = new RegExp(
  String.raw`§§?\s*(${SECTION_ITEM}(?:\s*,\s*${SECTION_ITEM})*)`,
  'gi',
);

/**
 * The agency-supplement forms: `FAR 52.204-21`, `DFARS clause 252.204-7012`.
 *
 * WHY A SEPARATE PATTERN. The prefix of an agency form is a NAME (`FAR`),
 * not a title number, so the `N CFR` pattern cannot see it at all — and the
 * scan's own rules are what make a contractor's sentence readable: the
 * prefix may be written once for a list (`FAR 52.204-21, 52.212-5`), a
 * `clause` keyword may sit between the prefix and the number, and a `§`
 * may follow the prefix.
 *
 * The pattern is FLAT and bounded: a fixed alternation, one optional
 * keyword, and a bounded list of items — so it cannot backtrack into a
 * pathological shape.
 */
const AGENCY_SECTION_RE = new RegExp(
  String.raw`\b(?:DFARS|FAR)\s+(?:clauses?\s+)?(?:§\s*)?${SECTION_ITEM}(?:\s*,\s*${SECTION_ITEM})*`,
  'gi',
);

/**
 * The part forms: `FAR Part 15`, `DFARS Parts 252, 253`.
 *
 * The `part` keyword is REQUIRED here: a bare `FAR 15` is not a part form,
 * and reading one as a part would turn a stray number into a citation.
 */
const AGENCY_PART_RE = new RegExp(
  String.raw`\b(?:DFARS|FAR)\s+parts?\s+\d{1,4}(?:\s*,\s*\d{1,4})*`,
  'gi',
);

/**
 * The agency forms whose NAME this reader does not support.
 *
 * WHY A SEPARATE PATTERN. The tabled names (FAR, DFARS) have their own
 * patterns, and a name outside the table has none: the read path refuses
 * such a name BY NAME (`GSAR 52.212-5` is not a supported agency
 * supplement), and the scan must refuse it the same way instead of
 * dropping it silently.
 *
 * WHY THE NAME MUST LOOK LIKE A NAME. A supplement's name is an ACRONYM:
 * capitals, at least two characters and at most six. An ordinary word in
 * front of a section number ("Note 3.2 shall apply") is prose, not a
 * supplement, and reporting it would make every contract fail its own
 * scan. `CFR` is excluded because `N CFR X.Y` is the OTHER citation shape,
 * not a supplement. The patterns are case-SENSITIVE for that reason: the
 * `i` flag would make the acronym class accept ordinary words too.
 */
const AGENCY_ACRONYM = String.raw`[A-Z][A-Z0-9]{1,5}`;
const UNSUPPORTED_AGENCY_SECTION_RE = new RegExp(
  String.raw`\b(?!FAR\b|DFARS\b|CFR\b)${AGENCY_ACRONYM}\s+(?:[Cc]lauses?\s+)?(?:§\s*)?${SECTION_ITEM}(?:\s*,\s*${SECTION_ITEM})*`,
  'g',
);
const UNSUPPORTED_AGENCY_PART_RE = new RegExp(
  String.raw`\b(?!FAR\b|DFARS\b|CFR\b)${AGENCY_ACRONYM}\s+[Pp]arts?\s+\d{1,4}(?:\s*,\s*\d{1,4})*`,
  'g',
);

export type CitationStatus = 'verified' | 'missing' | 'unindexed_title' | 'ambiguous';

export interface VerifiedCitation {
  readonly raw: string;
  readonly title: number | null;
  readonly citation: string;
  readonly status: CitationStatus;
  readonly heading: string | null;
  readonly issueDate: string | null;
  readonly sourceUrl: string | null;
  readonly sourceUrlAtIndexDate: string | null;
  readonly candidates?: ReadonlyArray<string>;
}

/**
 * A form the scan REFUSED — a prefix that disagrees with the part it
 * cites.
 *
 * A refusal is not a citation and not a status: `FAR 252.204-7012` names a
 * part that lives in DFARS' chapter, so it is neither verified nor
 * missing — it is WRONG, and it is reported as such. Silently correcting
 * it to the DFARS form would answer a question nobody asked.
 */
export interface CitationWarning {
  /** The form as the text wrote it. */
  readonly raw: string;
  /** Why the form does not resolve. */
  readonly message: string;
}

export interface CitationVerificationReport {
  readonly summary: {
    readonly total: number;
    readonly verified: number;
    readonly missing: number;
    readonly unindexedTitle: number;
    readonly ambiguous: number;
    readonly truncated: boolean;
  };
  readonly citations: ReadonlyArray<VerifiedCitation>;
  /**
   * The forms the scan refused.
   *
   * Present ONLY when there is one: a report with no refusal carries no
   * `warnings` key at all, so a caller can tell "nothing was refused" from
   * "nothing was checked" without reading an empty list.
   */
  readonly warnings?: ReadonlyArray<CitationWarning>;
}

interface ExtractedItem {
  readonly raw: string;
  readonly title: number | null;
  readonly citation: string;
  /**
   * `'part'` when the item names a PART rather than a provision; absent
   * for every section item, so the item shape a caller already reads is
   * unchanged.
   */
  readonly kind?: 'part';
}

interface PositionedItem {
  readonly pos: number;
  readonly item: ExtractedItem;
}

function collectTitledCitations(text: string): {
  readonly spans: Array<{ start: number; end: number }>;
  readonly matches: PositionedItem[];
} {
  const spans: Array<{ start: number; end: number }> = [];
  const matches: PositionedItem[] = [];
  INLINE_CFR_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_CFR_RE.exec(text)) !== null) {
    spans.push({ start: match.index, end: match.index + match[0].length });
    const titleNum = Number(match[1]);
    const list = match[2];
    if (!Number.isInteger(titleNum) || titleNum < 1 || titleNum > 50) continue;
    if (list === undefined) continue;
    for (const part of list.split(',')) {
      const cite = part.trim().toLowerCase();
      if (!ITEM_RE.test(cite)) continue;
      matches.push({
        pos: match.index,
        item: { raw: `${titleNum} CFR ${cite}`, title: titleNum, citation: cite },
      });
    }
  }
  return { spans, matches };
}

function collectBareCitations(
  text: string,
  coveredSpans: ReadonlyArray<{ start: number; end: number }>,
): PositionedItem[] {
  const matches: PositionedItem[] = [];
  SECTION_SIGN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SECTION_SIGN_RE.exec(text)) !== null) {
    const start = match.index;
    if (coveredSpans.some((span) => start >= span.start && start < span.end)) continue;
    const list = match[1];
    if (list === undefined) continue;
    for (const part of list.split(',')) {
      const cite = part.trim().toLowerCase();
      if (!ITEM_RE.test(cite)) continue;
      matches.push({ pos: start, item: { raw: `§ ${cite}`, title: null, citation: cite } });
    }
  }
  return matches;
}

/**
 * The agency-supplement forms in a text: `FAR 52.204-21`,
 * `DFARS clause 252.204-7012`, `FAR Part 15`.
 *
 * WHY THE SUPPLEMENT LAYER DECIDES. The chapter a provision belongs to is
 * decided by its part, so a prefix that disagrees with the part it cites is
 * a REFUSAL — reported, never verified and never corrected to the
 * supplement the part actually lives in. The reader of the text is told
 * what disagrees, because the document under review is the thing that has
 * to change.
 *
 * Only the tabled supplements are scanned: a name this reader does not
 * support is not a citation it can verify, and reporting it as one would
 * be a guess. The refusal for such a name belongs to the READ path, where
 * the reader typed it.
 */
function collectAgencyCitations(text: string): {
  readonly spans: Array<{ start: number; end: number }>;
  readonly matches: PositionedItem[];
  readonly warnings: CitationWarning[];
} {
  const spans: Array<{ start: number; end: number }> = [];
  const matches: PositionedItem[] = [];
  const warnings: CitationWarning[] = [];
  AGENCY_SECTION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = AGENCY_SECTION_RE.exec(text)) !== null) {
    const matched = match[0];
    spans.push({ start: match.index, end: match.index + matched.length });
    // The name is the word before the first space and the items are what
    // follows it: the pattern puts the name first, and a name has no space
    // in it.
    const prefix = matched.slice(0, matched.indexOf(' ')).toUpperCase();
    const list = matched
      .slice(prefix.length + 1)
      .replace(/^clauses?\s+/i, '')
      .replace(/^§\s*/, '')
      .trim();
    for (const part of list.split(',')) {
      const cite = part.trim().toLowerCase();
      // The pattern already matched the item's shape, so the rule is asked
      // about the PART it names: the chapter a provision belongs to is
      // decided by its part.
      const answer = agencyChapter(prefix, Number.parseInt(cite, 10), `${prefix} ${cite}`);
      if (!answer.ok) {
        warnings.push({ raw: `${prefix} ${cite}`, message: answer.message });
        continue;
      }
      matches.push({
        pos: match.index,
        item: {
          raw: `${prefix} ${cite}`,
          title: answer.supplement.title,
          citation: cite,
        },
      });
    }
  }
  AGENCY_PART_RE.lastIndex = 0;
  while ((match = AGENCY_PART_RE.exec(text)) !== null) {
    const matched = match[0];
    spans.push({ start: match.index, end: match.index + matched.length });
    const prefix = matched.slice(0, matched.indexOf(' ')).toUpperCase();
    const list = matched
      .slice(prefix.length + 1)
      .replace(/^parts?\s+/i, '')
      .trim();
    for (const part of list.split(',')) {
      const written = part.trim();
      // The CANONICAL spelling of the part (one account: `part-number.ts`):
      // the index holds the part without leading zeros, so `FAR Part 015`
      // names the same part as `FAR Part 15` — the raw form still says how
      // the text wrote it, and the citation says which part it is.
      const number = normalizePartNumber(written);
      const answer = agencyChapter(
        prefix,
        Number.parseInt(number, 10),
        `${prefix} Part ${written}`,
      );
      if (!answer.ok) {
        warnings.push({ raw: `${prefix} Part ${written}`, message: answer.message });
        continue;
      }
      matches.push({
        pos: match.index,
        item: {
          raw: `${prefix} Part ${written}`,
          title: answer.supplement.title,
          citation: number,
          kind: 'part',
        },
      });
    }
  }
  return { spans, matches, warnings };
}

/**
 * The forms in the text that name a supplement this reader does not support.
 *
 * They are REFUSALS, not citations: the scan reports them in `warnings[]`
 * with the read path's own message (one account of the fact — the table and
 * the refusal text live in `citations.ts`), and never counts one as a
 * citation.
 *
 * WHY THE SCAN AND NOT THE EXTRACTION. The extraction reports the forms it
 * RECOGNIZES: a tabled supplement whose prefix disagrees with the part it
 * cites. A name outside the table is not a form this reader recognizes at
 * all, so it is the reader of the document — the scan — that refuses it.
 */
function collectUnsupportedAgencies(text: string): CitationWarning[] {
  const warnings: CitationWarning[] = [];
  const seen = new Set<string>();
  const refuse = (matched: string, part: number): void => {
    const raw = matched.trim();
    if (seen.has(raw)) return;
    seen.add(raw);
    // The name is the word before the first space: the pattern puts the
    // name first, and a name has no space in it.
    const prefix = raw.slice(0, raw.indexOf(' ')).toUpperCase();
    const answer = agencyChapter(prefix, part, raw);
    // The TABLE decides: a name it holds is not a refusal at all.
    if (answer.ok) return;
    warnings.push({ raw, message: answer.message });
  };
  UNSUPPORTED_AGENCY_SECTION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = UNSUPPORTED_AGENCY_SECTION_RE.exec(text)) !== null) {
    const matched = match[0];
    const prefix = matched.slice(0, matched.indexOf(' ')).toUpperCase();
    const body = matched
      .slice(prefix.length + 1)
      .replace(/^clauses?\s+/i, '')
      .replace(/^§\s*/, '')
      .trim();
    const first = body.split(',')[0]?.trim() ?? '';
    refuse(matched, Number.parseInt(first, 10));
  }
  UNSUPPORTED_AGENCY_PART_RE.lastIndex = 0;
  while ((match = UNSUPPORTED_AGENCY_PART_RE.exec(text)) !== null) {
    const matched = match[0];
    const prefix = matched.slice(0, matched.indexOf(' ')).toUpperCase();
    const body = matched
      .slice(prefix.length + 1)
      .replace(/^parts?\s+/i, '')
      .trim();
    const first = body.split(',')[0]?.trim() ?? '';
    refuse(matched, Number.parseInt(first, 10));
  }
  return warnings;
}

/**
 * Extract explicit (`N CFR X.Y`), bare (`§ X.Y`) and agency-supplement
 * (`FAR 52.204-21`) citations from text, deduplicated in first-seen order
 * without double-counting `N CFR § X.Y`.
 *
 * The refusals — a prefix that disagrees with the part it cites — are
 * reported alongside the citations: they are not citations, and they are
 * not missing provisions either.
 */
export function extractAllCitations(text: string): {
  readonly items: ExtractedItem[];
  readonly truncated: boolean;
  readonly warnings: ReadonlyArray<CitationWarning>;
} {
  const { spans, matches: titled } = collectTitledCitations(text);
  const agency = collectAgencyCitations(text);
  const bare = collectBareCitations(text, [...spans, ...agency.spans]);
  const combined = [...titled, ...agency.matches, ...bare].sort((a, b) => a.pos - b.pos);
  const seen = new Set<string>();
  const items: ExtractedItem[] = [];
  let truncated = false;
  for (const entry of combined) {
    const key = `${entry.item.title ?? 'any'}:${entry.item.citation}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (items.length >= MAX_CITE_CHECK_ITEMS) {
      truncated = true;
      break;
    }
    items.push(entry.item);
  }
  return { items, truncated, warnings: agency.warnings };
}

function verifiedEntry(raw: string, row: SectionRow): VerifiedCitation {
  return {
    raw,
    title: row.title,
    citation: row.citation,
    status: 'verified',
    heading: row.heading,
    issueDate: row.issueDate,
    sourceUrl: sourceUrlFor(row.citation, row.kind, row.title),
    sourceUrlAtIndexDate: datedSourceUrlFor(row.citation, row.kind, row.issueDate, row.title),
  };
}

function verifyTitledItem(
  store: Store,
  indexedTitles: ReadonlySet<number>,
  item: ExtractedItem,
  targetTitle: number,
): VerifiedCitation {
  const row = store.getSection(item.citation, 'section', targetTitle);
  if (row !== null) return verifiedEntry(item.raw, row);

  const siblings = store
    .partScopedSiblings(item.citation)
    .filter((sibling) => sibling.title === targetTitle);
  if (siblings.length > 0) {
    return {
      raw: item.raw,
      title: targetTitle,
      citation: item.citation,
      status: 'ambiguous',
      heading: null,
      issueDate: null,
      sourceUrl: sourceUrlFor(item.citation, 'section', targetTitle),
      sourceUrlAtIndexDate: null,
      candidates: siblings.map((s) => `${s.title} CFR ${s.citation}`),
    };
  }
  return {
    raw: item.raw,
    title: targetTitle,
    citation: item.citation,
    status: indexedTitles.has(targetTitle) ? 'missing' : 'unindexed_title',
    heading: null,
    issueDate: null,
    sourceUrl: sourceUrlFor(item.citation, 'section', targetTitle),
    sourceUrlAtIndexDate: null,
  };
}

function verifyBareItem(store: Store, item: ExtractedItem): VerifiedCitation {
  const rows = store.sectionsForCitation(item.citation, 'section');
  const sole = rows[0];
  if (rows.length === 1 && sole !== undefined) return verifiedEntry(item.raw, sole);
  if (rows.length > 1) {
    return {
      raw: item.raw,
      title: null,
      citation: item.citation,
      status: 'ambiguous',
      heading: null,
      issueDate: null,
      sourceUrl: null,
      sourceUrlAtIndexDate: null,
      candidates: rows.map((r) => `${r.title} CFR ${r.citation}`),
    };
  }
  const siblings = store.partScopedSiblings(item.citation);
  if (siblings.length > 0) {
    return {
      raw: item.raw,
      title: null,
      citation: item.citation,
      status: 'ambiguous',
      heading: null,
      issueDate: null,
      sourceUrl: null,
      sourceUrlAtIndexDate: null,
      candidates: siblings.map((s) => `${s.title} CFR ${s.citation}`),
    };
  }
  return {
    raw: item.raw,
    title: null,
    citation: item.citation,
    status: 'missing',
    heading: null,
    issueDate: null,
    sourceUrl: null,
    sourceUrlAtIndexDate: null,
  };
}

/**
 * The issue date the index holds for the title a part belongs to.
 *
 * A part belongs to a supplement's title — Title 48 — whose issue date
 * lives under the per-title key `title.<N>.issue_date` (the service reads
 * the same key, beside Title 38's legacy unprefixed one).
 */
function titleIssueDate(store: Store, title: number): string | null {
  return store.getMeta(`title.${title}.issue_date`);
}

/**
 * Verify a citation that names a PART.
 *
 * A part is verified against the index's PARTS — the store's part list —
 * because a part has no row of its own: the index stores provisions, and
 * the part is the scope they sit in.
 *
 * The permalink is the part's own page (`/current/title-48/part-15`), never
 * a section-shaped URL: a `section-` URL for a part would answer 404, or
 * worse, name a different provision than the one being discussed. The
 * heading is null because the part list carries COUNTS, not titles — the
 * structure tree holds the titles, and a null heading says "not known here"
 * rather than inventing one.
 */
function verifyPartItem(
  store: Store,
  indexedTitles: ReadonlySet<number>,
  item: ExtractedItem,
): VerifiedCitation {
  const title = item.title ?? DEFAULT_TITLE;
  const held = store.listParts(title).find((entry) => entry.part === item.citation);
  const issueDate = titleIssueDate(store, title);
  if (held !== undefined) {
    return {
      raw: item.raw,
      title,
      citation: item.citation,
      status: 'verified',
      heading: null,
      issueDate,
      sourceUrl: partSourceUrlFor(item.citation, title),
      sourceUrlAtIndexDate:
        issueDate === null ? null : datedPartSourceUrlFor(item.citation, issueDate, title),
    };
  }
  return {
    raw: item.raw,
    title,
    citation: item.citation,
    status: indexedTitles.has(title) ? 'missing' : 'unindexed_title',
    heading: null,
    issueDate: null,
    sourceUrl: null,
    sourceUrlAtIndexDate: null,
  };
}

/** Verify every CFR citation found in `text` against the local offline store. */
export function verifyCitationsInStore(
  store: Store,
  text: string,
  defaultTitle?: number,
): CitationVerificationReport {
  if (text.length > MAX_CITE_CHECK_CHARS) {
    throw new ServiceError(
      `input text exceeds maximum length of ${MAX_CITE_CHECK_CHARS} characters`,
      'invalid_input',
    );
  }
  if (
    defaultTitle !== undefined &&
    (!Number.isInteger(defaultTitle) || defaultTitle < 1 || defaultTitle > 50)
  ) {
    throw new ServiceError('default title must be an integer between 1 and 50', 'invalid_input');
  }

  const indexedTitles = new Set(store.indexedTitles());
  const { items, truncated, warnings } = extractAllCitations(text);
  // A name outside the table is a refusal too, and it is reported beside
  // the citations the scan did check: a document that names a supplement
  // this reader cannot resolve is a document with a defect in it.
  const refused = [...warnings, ...collectUnsupportedAgencies(text)];
  const citations = items.map((item) => {
    if (item.kind === 'part') return verifyPartItem(store, indexedTitles, item);
    const targetTitle = item.title ?? defaultTitle ?? null;
    return targetTitle !== null
      ? verifyTitledItem(store, indexedTitles, item, targetTitle)
      : verifyBareItem(store, item);
  });

  const count = (status: CitationStatus): number =>
    citations.filter((entry) => entry.status === status).length;

  return {
    summary: {
      total: citations.length,
      verified: count('verified'),
      missing: count('missing'),
      unindexedTitle: count('unindexed_title'),
      ambiguous: count('ambiguous'),
      truncated,
    },
    citations,
    // The refusals are not citations, so they are not counted as ones —
    // they are reported beside them.
    ...(refused.length > 0 ? { warnings: refused } : {}),
  };
}
