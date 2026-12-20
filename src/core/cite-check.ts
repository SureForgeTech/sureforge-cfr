import { ServiceError } from './errors.js';
import type { SectionRow, Store } from './store.js';
import { datedSourceUrlFor, sourceUrlFor } from './urls.js';

/** Maximum input size accepted for offline citation verification. */
export const MAX_CITE_CHECK_CHARS = 200_000;
/** Maximum unique citations checked per call. */
export const MAX_CITE_CHECK_ITEMS = 100;

const SECTION_ITEM = String.raw`\d{1,4}\.\d{1,4}[a-z]{0,3}(?:-\d{1,4}(?!\.\d))?`;
const ITEM_RE = new RegExp(`^${SECTION_ITEM}$`, 'i');
const INLINE_CFR_RE = new RegExp(
  String.raw`\b(\d{1,2})\s+C\.?F\.?R\.?\s*(?:§§?\s*)?(${SECTION_ITEM}(?:\s*,\s*${SECTION_ITEM})*)`,
  'gi',
);
const SECTION_SIGN_RE = new RegExp(
  String.raw`§§?\s*(${SECTION_ITEM}(?:\s*,\s*${SECTION_ITEM})*)`,
  'gi',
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
}

interface ExtractedItem {
  readonly raw: string;
  readonly title: number | null;
  readonly citation: string;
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
 * Extract explicit (`N CFR X.Y`) and bare (`§ X.Y`) CFR citations from text,
 * deduplicated in first-seen order without double-counting `N CFR § X.Y`.
 */
export function extractAllCitations(text: string): {
  readonly items: ExtractedItem[];
  readonly truncated: boolean;
} {
  const { spans, matches: titled } = collectTitledCitations(text);
  const bare = collectBareCitations(text, spans);
  const combined = [...titled, ...bare].sort((a, b) => a.pos - b.pos);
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
  return { items, truncated };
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
  const { items, truncated } = extractAllCitations(text);
  const citations = items.map((item) => {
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
  };
}
