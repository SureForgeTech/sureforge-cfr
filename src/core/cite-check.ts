import { ServiceError } from './errors.js';
import type { SectionRow, Store } from './store.js';
import {
  agencyChapter,
  PART_ITEM_PATTERN,
  TITLE_48_SUPPLEMENTS,
  unsupportedRefusal,
} from './citations.js';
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
 * The agency-supplement forms: `FAR 52.204-21`, `DFARS clause 252.204-7012`,
 * `FAR Part 15`.
 *
 * ONE PATTERN, ONE PASS. The name and the body are CAPTURE GROUPS: a
 * separator that is not a literal space (a line break, a tab, a
 * non-breaking space) must not lose the citation, so nothing is sliced back
 * out of the matched text.
 *
 * THE NAMES ARE IN CAPITALS. In running text an agency's name is written in
 * capitals (`FAR`, `GSAR`), and a lower-case word in front of a number is
 * prose (`so far 4.5 percent`). The READ path stays case-insensitive.
 *
 * THE LIST GRAMMAR: items are separated by `,`, `and` or `, and`, and an
 * item may carry the date it was read at (`(MAY 2024)`) without ending the
 * list. A PLURAL `Parts` carries the whole list; a SINGULAR `Part` carries
 * one item, because a part is one number: `FAR part 15, 2024 edition` names
 * part 15 and nothing else.
 *
 * THE PATTERN IS FLAT AND BOUNDED: a fixed alternation, one optional
 * keyword, and a bounded list of items — so it cannot backtrack into a
 * pathological shape.
 *
 * THE NAME BOUNDARY: the name may not be preceded by a word character or a
 * hyphen, so `X-FAR 52.204-21` is not a FAR form. It is the same guard the
 * read path uses: a name is a supplement or it is not.
 */
/**
 * A word written in any case: `part` matches `Part`, `PART` and `part`.
 *
 * The caps rule is about the agency's NAME, not about the words around it.
 */
function anyCase(word: string): string {
  return [...word].map((letter) => `[${letter.toUpperCase()}${letter.toLowerCase()}]`).join('');
}

const AGENCY_NAMES = [...TITLE_48_SUPPLEMENTS.map((entry) => entry.name)]
  .sort((a, b) => b.length - a.length)
  .join('|');
/** A date a clause carries (`(MAY 2024)`). */
const DATE_PAREN = String.raw`\s*\(\s*[A-Za-z]{3,9}\.?\s+\d{4}\s*\)`;
/** The separator between two items of a list: `,`, `and` or `, and`. */
const LIST_SEP = String.raw`(?:\s*,\s*(?:and\s+)?|\s+and\s+)`;
const PART_KEYWORD = anyCase('part');
const PARTS_KEYWORD = `${PART_KEYWORD}[Ss]`;
const CLAUSE_KEYWORD = `${anyCase('clause')}[Ss]?`;
const SCANNED_SECTION_ITEM = String.raw`${SECTION_ITEM}(?:${DATE_PAREN})?`;
const SCANNED_SECTION_LIST = String.raw`${SCANNED_SECTION_ITEM}(?:${LIST_SEP}${SCANNED_SECTION_ITEM})*`;
const SCANNED_PART_LIST = String.raw`${PART_ITEM_PATTERN}(?:${LIST_SEP}${PART_ITEM_PATTERN})*`;
const AGENCY_RE = new RegExp(
  String.raw`(?<![\w-])(${AGENCY_NAMES})\s+(?:${CLAUSE_KEYWORD}\s+)?(?:§\s*)?` +
    String.raw`(?:(${PARTS_KEYWORD})\s+(${SCANNED_PART_LIST})|(${PART_KEYWORD})\s+(${PART_ITEM_PATTERN})|(${SCANNED_SECTION_LIST}))`,
  'g',
);

/** The section items of a matched body, in the order the text wrote them. */
const SCANNED_SECTION_ITEM_RE = new RegExp(String.raw`(${SECTION_ITEM})`, 'gi');
/** The part items of a matched body, in the order the text wrote them. */
const SCANNED_PART_ITEM_RE = new RegExp(String.raw`(${PART_ITEM_PATTERN})`, 'g');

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
 * cites, or a real supplement this reader does not resolve.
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
  /**
   * WHY the form was refused: `'mismatch'` when the prefix and the part it
   * cites disagree, `'unsupported'` when the name is a real supplement this
   * reader does not resolve. Absent on a warning that carries no kind.
   */
  readonly kind?: 'mismatch' | 'unsupported';
}

/**
 * A warning and WHERE the text wrote it.
 *
 * The position is what lets the report put its refusals in the order the
 * document wrote them, whichever producer found them.
 */
interface PositionedWarning {
  readonly pos: number;
  readonly warning: CitationWarning;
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

/** The items a matched body holds, in the order the text wrote them. */
function scannedItems(match: RegExpExecArray): {
  readonly kind: 'section' | 'part';
  readonly items: string[];
} {
  const plural = match[3];
  if (plural !== undefined) return { kind: 'part', items: partItems(plural) };
  const singular = match[5];
  if (singular !== undefined) return { kind: 'part', items: [singular] };
  return { kind: 'section', items: sectionItems(match[6] ?? '') };
}

/** The section items of a body, in the order the text wrote them. */
function sectionItems(body: string): string[] {
  const items: string[] = [];
  SCANNED_SECTION_ITEM_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SCANNED_SECTION_ITEM_RE.exec(body)) !== null) items.push(match[1] ?? '');
  return items;
}

/** The part items of a body, in the order the text wrote them. */
function partItems(body: string): string[] {
  const items: string[] = [];
  SCANNED_PART_ITEM_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SCANNED_PART_ITEM_RE.exec(body)) !== null) items.push(match[1] ?? '');
  return items;
}

/**
 * The agency-supplement forms in a text: `FAR 52.204-21`,
 * `DFARS clause 252.204-7012`, `FAR Part 15`.
 *
 * ONE PASS, THREE ANSWERS. A prefix that disagrees with the part it cites
 * is a REFUSAL — reported, never verified and never corrected. A name the
 * reader refuses by name is a refusal too. A name the reader does not know
 * is ordinary text.
 */
function collectAgencyCitations(text: string): {
  readonly spans: Array<{ start: number; end: number }>;
  readonly matches: PositionedItem[];
  readonly warnings: PositionedWarning[];
} {
  const spans: Array<{ start: number; end: number }> = [];
  const matches: PositionedItem[] = [];
  const warnings: PositionedWarning[] = [];
  AGENCY_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = AGENCY_RE.exec(text)) !== null) {
    const name = match[1] ?? '';
    const entry = TITLE_48_SUPPLEMENTS.find((candidate) => candidate.name === name);
    // The pattern is built from this table, so the name is one of its
    // entries; a name the reader does not know is ordinary text.
    if (entry === undefined) continue;
    spans.push({ start: match.index, end: match.index + match[0].length });
    const { kind, items } = scannedItems(match);
    if (!entry.resolved) {
      // A real acquisition regulation this reader does not resolve: a
      // REFUSAL by name, reported as the form the text wrote.
      const raw = match[0].trim();
      const refusal = unsupportedRefusal(entry, raw);
      warnings.push({
        pos: match.index,
        warning: { raw, message: refusal.message, kind: 'unsupported' },
      });
      continue;
    }
    for (const item of items) {
      // The CANONICAL spelling of the part (`part-number.ts`): the index
      // holds the part without leading zeros, so `FAR Part 015` names the
      // same part as `FAR Part 15`.
      const cite = kind === 'part' ? normalizePartNumber(item) : item.toLowerCase();
      const raw = kind === 'part' ? `${name} Part ${item}` : `${name} ${cite}`;
      // The rule is asked about the PART the item names: the chapter a
      // provision belongs to is decided by its part.
      const answer = agencyChapter(entry, Number.parseInt(cite, 10), raw);
      if (!answer.ok) {
        warnings.push({
          pos: match.index,
          warning: { raw, message: answer.message, kind: 'mismatch' },
        });
        continue;
      }
      matches.push({
        pos: match.index,
        item: {
          raw,
          title: answer.supplement.title,
          citation: cite,
          ...(kind === 'part' ? { kind: 'part' as const } : {}),
        },
      });
    }
  }
  return { spans, matches, warnings };
}

/**
 * The report's refusals: one warning per form, in the order the document
 * wrote them.
 *
 * A repeated citation warns ONCE — the document has one defect, not two.
 */
function mergeWarnings(warnings: readonly PositionedWarning[]): CitationWarning[] {
  const seen = new Set<string>();
  const merged: CitationWarning[] = [];
  for (const entry of [...warnings].sort((a, b) => a.pos - b.pos)) {
    if (seen.has(entry.warning.raw)) continue;
    seen.add(entry.warning.raw);
    merged.push(entry.warning);
  }
  return merged;
}

/** The extraction itself, with the refusals it found and WHERE. */
function extractCitations(text: string): {
  readonly items: ExtractedItem[];
  readonly truncated: boolean;
  readonly warnings: readonly PositionedWarning[];
} {
  const { spans, matches: titled } = collectTitledCitations(text);
  const agency = collectAgencyCitations(text);
  // The agency forms cover their own span: a `§` inside one is not a bare
  // citation of its own, exactly as a `§` inside a FAR form is not.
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

/**
 * Extract explicit (`N CFR X.Y`), bare (`§ X.Y`) and agency-supplement
 * (`FAR 52.204-21`) citations from text, deduplicated in first-seen order
 * without double-counting `N CFR § X.Y`.
 *
 * The refusals this extraction reports are the ones it RECOGNIZED: a
 * tabled supplement whose prefix disagrees with the part it cites, and a
 * real acquisition regulation this reader does not resolve.
 */
export function extractAllCitations(text: string): {
  readonly items: ExtractedItem[];
  readonly truncated: boolean;
  readonly warnings: ReadonlyArray<CitationWarning>;
} {
  const { items, truncated, warnings } = extractCitations(text);
  return { items, truncated, warnings: warnings.map((entry) => entry.warning) };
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
  const { items, truncated, warnings } = extractCitations(text);
  // A real acquisition regulation this reader does not resolve is a refusal
  // too, and it is reported beside the citations the scan did check: a
  // document that names a supplement this reader cannot resolve is a
  // document with a defect in it. The refusals are deduplicated by the form
  // the text wrote, so a repeated citation warns once.
  const refused = mergeWarnings(warnings);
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
