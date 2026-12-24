import { parseAgencyCitation } from './citations.js';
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

/** The agency name a contractor writes, in CAPS: `so far 4.5 percent` is prose. */
const AGENCY_NAME_RE = /(?:\((FAR|DFARS)\)|\b(FAR|DFARS))\s+/g;
const AGENCY_CLAUSE_RE = /(?:clauses?|provisions?)\s+/iy;
const AGENCY_SIGN_RE = /§§?\s*/y;
const AGENCY_PAREN_RE = /\s*\((?!(?:FAR|DFARS)\))[^()]*\)/y;
const AGENCY_NUMBER_RE = /\d{1,4}\.\d+[a-z]{0,3}/iy;
const AGENCY_NUMBER_TAIL_RE = /[-\u2011]\d+[a-z]{0,3}/iy;
const AGENCY_SEPARATOR_RE = /(?:,|;|&|\/|\band\b|\bor\b)/iy;
const AGENCY_BULLET_RE = /[-*•]\s*/y;
const AGENCY_GAP_RE = /\s*/y;
const SENTENCE_END_CHARS = '.,;:!?)]}"\'';

export type CitationStatus = 'verified' | 'missing' | 'unindexed_title' | 'ambiguous' | 'mismatch';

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
  readonly reason?: string;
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
  readonly mismatch?: string;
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

/** The bare (`§ X.Y`) citations, minus the covered ones; the spans are read with a pointer. */
function collectBareCitations(
  text: string,
  coveredSpans: ReadonlyArray<{ start: number; end: number }>,
): PositionedItem[] {
  const matches: PositionedItem[] = [];
  let spanIndex = 0;
  SECTION_SIGN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SECTION_SIGN_RE.exec(text)) !== null) {
    const start = match.index;
    while ((coveredSpans[spanIndex]?.end ?? Infinity) <= start) spanIndex += 1;
    const span = coveredSpans[spanIndex];
    if (span !== undefined && start >= span.start && start < span.end) continue;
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

interface AgencyNum {
  readonly number: string;
  readonly numberEnd: number;
  readonly followed: boolean;
  readonly soft: boolean;
}

function skipParens(text: string, at: number): number {
  let pos = at;
  for (;;) {
    AGENCY_PAREN_RE.lastIndex = pos;
    const paren = AGENCY_PAREN_RE.exec(text);
    if (paren === null) return pos;
    pos = paren.index + paren[0].length;
  }
}

function gapAt(text: string, at: number): string {
  AGENCY_GAP_RE.lastIndex = at;
  return AGENCY_GAP_RE.exec(text)?.[0] ?? '';
}

function agencyItemStart(text: string, at: number, allowSeparator: boolean): number {
  let pos = at;
  for (;;) {
    pos = skipParens(text, pos + gapAt(text, pos).length);
    pos += gapAt(text, pos).length;
    AGENCY_BULLET_RE.lastIndex = pos;
    pos += AGENCY_BULLET_RE.exec(text)?.[0].length ?? 0;
    AGENCY_SEPARATOR_RE.lastIndex = pos;
    const separator = AGENCY_SEPARATOR_RE.exec(text);
    // A separator straight after the name means the name owns no number.
    if (separator === null || (!allowSeparator && pos === at)) return pos;
    pos = separator.index + separator[0].length;
  }
}

function readAgencyItem(text: string, at: number, first: boolean, soft: boolean): AgencyNum | null {
  const start = agencyItemStart(text, at, !first);
  AGENCY_NUMBER_RE.lastIndex = start;
  const numberMatch = AGENCY_NUMBER_RE.exec(text);
  if (numberMatch === null) return null;
  let number = numberMatch[0];
  let pos = numberMatch.index + number.length;
  for (;;) {
    AGENCY_NUMBER_TAIL_RE.lastIndex = pos;
    const tail = AGENCY_NUMBER_TAIL_RE.exec(text);
    if (tail === null) break;
    number += tail[0].replace(/\u2011/g, '-');
    pos = tail.index + tail[0].length;
  }
  if (/^(?:[a-z0-9]|\.\d)/i.test(text.slice(pos, pos + 2))) return null;
  const strong = /-|\.\d{3}/.test(number);
  // The number ends BEFORE its parentheticals: a bare `§ X.Y` inside one is its own citation.
  const parensEnd = skipParens(text, pos);
  const gap = gapAt(text, parensEnd);
  const after = parensEnd + gap.length;
  AGENCY_SEPARATOR_RE.lastIndex = after;
  const separator = AGENCY_SEPARATOR_RE.exec(text);
  const followed = separator !== null;
  const accepted =
    followed ||
    strong ||
    gap.includes('\n') ||
    after >= text.length ||
    SENTENCE_END_CHARS.includes(text.charAt(after));
  if (first && !accepted) return null;
  if (soft && !strong) return null;
  return { number, numberEnd: pos, followed, soft: !followed && gap.includes('\n') };
}

function agencyItem(name: string, number: string): ExtractedItem | null {
  const parsed = parseAgencyCitation(`${name} ${number}`);
  if (parsed === null) return null;
  const raw = `${name} ${number}`;
  if (parsed.kind === 'section') return { raw, title: parsed.title, citation: parsed.citation };
  if (parsed.kind === 'mismatch') {
    return { raw, title: null, citation: number.toLowerCase(), mismatch: parsed.message };
  }
  return { raw, title: parsed.title, citation: parsed.body };
}

function collectAgencyCitations(text: string): {
  readonly spans: Array<{ start: number; end: number }>;
  readonly matches: PositionedItem[];
} {
  const spans: Array<{ start: number; end: number }> = [];
  const matches: PositionedItem[] = [];
  AGENCY_NAME_RE.lastIndex = 0;
  let nameMatch: RegExpExecArray | null;
  while ((nameMatch = AGENCY_NAME_RE.exec(text)) !== null) {
    const name = nameMatch[1] ?? nameMatch[2] ?? '';
    let pos = nameMatch.index + nameMatch[0].length;
    AGENCY_CLAUSE_RE.lastIndex = pos;
    const clause = AGENCY_CLAUSE_RE.exec(text);
    if (clause !== null) pos = clause.index + clause[0].length;
    AGENCY_SIGN_RE.lastIndex = pos;
    const sign = AGENCY_SIGN_RE.exec(text);
    if (sign !== null) pos = sign.index + sign[0].length;
    let end = -1;
    let soft = false;
    for (;;) {
      const item = readAgencyItem(text, pos, end < 0, soft);
      if (item === null) break;
      soft = item.soft;
      const parsed = agencyItem(name, item.number);
      if (parsed !== null) matches.push({ pos: item.numberEnd - item.number.length, item: parsed });
      if (end < 0) end = item.numberEnd;
      if (!item.followed && !item.soft) break;
      pos = skipParens(text, item.numberEnd);
    }
    if (end >= 0) spans.push({ start: sign?.index ?? end - 1, end });
  }
  return { spans, matches };
}

/**
 * Extract explicit (`N CFR X.Y`), bare (`§ X.Y`) and named (FAR/DFARS)
 * citations from text, deduplicated in first-seen order.
 */
export function extractAllCitations(text: string): {
  readonly items: ExtractedItem[];
  readonly truncated: boolean;
} {
  const titled = collectTitledCitations(text);
  const agency = collectAgencyCitations(text);
  const covered = [...titled.spans, ...agency.spans].sort((a, b) => a.start - b.start);
  const bare = collectBareCitations(text, covered);
  const combined = [...titled.matches, ...agency.matches, ...bare].sort((a, b) => a.pos - b.pos);
  const seen = new Set<string>();
  const items: ExtractedItem[] = [];
  let truncated = false;
  for (const { item } of combined) {
    const scope = item.mismatch === undefined ? (item.title ?? 'any') : item.raw.toLowerCase();
    const key = `${scope}:${item.citation}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (items.length >= MAX_CITE_CHECK_ITEMS) {
      truncated = true;
      break;
    }
    items.push(item);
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
  const citations = items.map((item): VerifiedCitation => {
    // A name whose part disagrees with it is REPORTED, never looked up.
    if (item.mismatch !== undefined) {
      return {
        raw: item.raw,
        title: null,
        citation: item.citation,
        status: 'mismatch',
        reason: item.mismatch,
        heading: null,
        issueDate: null,
        sourceUrl: null,
        sourceUrlAtIndexDate: null,
      };
    }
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
