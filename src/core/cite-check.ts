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
const AGENCY_NAME_RE = /(?:\((FAR|DFARS)\)|\b(FAR|DFARS))(?:\s+|:)/g;
const AGENCY_CLAUSE_RE = /(?:clauses?|provisions?)\s+/iy;
const AGENCY_SIGN_RE = /§§?\s*/y;
const AGENCY_PAREN_RE = /\s*\((?!(?:FAR|DFARS)\))[^()]*\)/y;
const AGENCY_NUMBER_RE = /\d{1,4}\.\d+[a-z]{0,3}/iy;
const AGENCY_NUMBER_TAIL_RE = /[-\u2010\u2011\u2013]\d+[a-z]{0,3}/iy;
/** A dash followed by a section number: a range's second half. */
const AGENCY_RANGE_RE = /([-\u2010\u2011\u2013])(\d{1,4})\.\d/y;
const AGENCY_SEPARATOR_RE = /(?:,|;|&|\/|\band\b|\bor\b)/iy;
const AGENCY_BULLET_RE = /[-*•]\s*/y;
const AGENCY_GAP_RE = /\s*/y;
const SENTENCE_END_CHARS = '.,;:!?)]}"\'';
/** How far a list reaches past the title of its last item. */
const CONTINUATION_WINDOW = 200;
/** The enumerator a layout may carry before its first number: `1.`, `2)`, `a.`. */
const AGENCY_LAYOUT_ENUMERATOR = String.raw`(?:\d{1,2}|[a-z])[.)]\s+`;
/** The enumerator a list item may carry: `(a)`, or `1.` with a space after it. */
const AGENCY_ENUMERATOR = String.raw`(?:\([a-z0-9]{1,2}\)\s*|${AGENCY_LAYOUT_ENUMERATOR})`;
/** Where a list may pick up its next number: a line start, or a list separator. */
const AGENCY_ANCHOR_RE = new RegExp(
  String.raw`\n\s*(?:[-*•|]\s*|${AGENCY_ENUMERATOR})*|(?:,|;|&|\/|\band\b|\bor\b)\s*(?:${AGENCY_ENUMERATOR})?`,
  'gi',
);
/** The names that end a list before its next number; a name is read in capitals. */
const AGENCY_STOPPER_RE = /\b(?:FAR|DFARS)\b|§§?\s*\d/;
/** A CFR citation, or the regulation spelled out, ends a list too; both are read in any case. */
const AGENCY_CFR_STOP_RE = /\b\d{1,2}\s+C\.?F\.?R\.?|\bFederal Acquisition Regulation\b/i;
/** A parenthetical's content, blanked out: it neither ends nor extends a list; a name is blanked only when a number follows it, and a note may hold nested parentheses. */
const AGENCY_PAREN_BLANK_RE =
  /\((?!(?:FAR|DFARS)\b(?![^()]*\d))(?:[^()]{3,}\([^()]{1,40}\)[^()]{0,40}\([^()]{1,40}\)[^()]{0,40}\([^()]{1,40}\)[^()]{0,40}|[^()]{3,}\([^()]{1,40}\)[^()]{0,40}\([^()]{1,40}\)[^()]{0,40}|[^()]{3,}\([^()]{1,40}\)[^()]{0,40}|[^()]{3,})\)/g;
/** The words a heading line may hold: they name a list, they are not prose. */
const AGENCY_HEADING_WORD_RE = /^(?:clauses?|provisions?|and|or|far|dfars|required)$/;
/** The name that starts a list of its own: the layout must not reach across it. */
const AGENCY_SHORT_NAME_RE = /\b(?:FAR|DFARS)\b/y;
const AGENCY_LAYOUT_ENUM_RE = new RegExp(AGENCY_LAYOUT_ENUMERATOR, 'iy');
/** The `)` an enumerator carries at the start of a line: it closes no group. */
const AGENCY_ENUM_CLOSE_RE = /(?<=\n)[ \t]*(?:\d{1,2}|[a-z])\)[ \t]*/g;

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
  /** The list is bounded to the parts of the name: it claims no number outside them. */
  readonly bounded?: boolean;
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

/** The number with its `-N` suffixes; a range stops it before the dash. */
function readAgencyNumber(text: string, base: string, at: number): { number: string; end: number } {
  const part = base.split('.')[0] ?? base;
  let number = base;
  let pos = at;
  for (;;) {
    AGENCY_RANGE_RE.lastIndex = pos;
    const range = AGENCY_RANGE_RE.exec(text);
    // A range's second half is not a suffix: the number stops before the dash.
    // Only a plain hyphen keeps the same-part rule; any other dash is a range.
    if (range !== null && (range[2] === part || (range[1] !== '-' && range[1] !== '\u2011'))) break;
    AGENCY_NUMBER_TAIL_RE.lastIndex = pos;
    const tail = AGENCY_NUMBER_TAIL_RE.exec(text);
    if (tail === null) break;
    number += tail[0].replace(/[-\u2010\u2011\u2013]/g, '-');
    pos = tail.index + tail[0].length;
  }
  return { number, end: pos };
}

function readAgencyItem(text: string, at: number, first: boolean, soft: boolean): AgencyNum | null {
  const start = agencyItemStart(text, at, !first);
  AGENCY_NUMBER_RE.lastIndex = start;
  const numberMatch = AGENCY_NUMBER_RE.exec(text);
  if (numberMatch === null) return null;
  const { number, end: pos } = readAgencyNumber(
    text,
    numberMatch[0],
    numberMatch.index + numberMatch[0].length,
  );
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

/** The depth of unclosed `(` before each character: the parens a name sits in. */
function parenDepths(text: string): Int32Array {
  const depths = new Int32Array(text.length + 1);
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    depths[index] = depth;
    if (text.charAt(index) === '(') depth += 1;
    else if (text.charAt(index) === ')') depth = Math.max(0, depth - 1);
  }
  depths[text.length] = depth;
  return depths;
}

/** The window with its parentheticals blanked, up to the `)` it does not open, and the enumerator close it blanks. */
function scanWindow(window: string, depthBefore: number): [string, number | undefined] {
  const blanked = window.replace(AGENCY_PAREN_BLANK_RE, (parens) => ' '.repeat(parens.length));
  // The `)` of an enumerator closes nothing: it must not end the window.
  const closers = blanked.replace(AGENCY_ENUM_CLOSE_RE, (e) => ' '.repeat(e.length));
  AGENCY_ENUM_CLOSE_RE.lastIndex = 0;
  const enumAt = depthBefore === 0 ? AGENCY_ENUM_CLOSE_RE.exec(window)?.index : undefined;
  let depth = depthBefore;
  for (const match of (depthBefore === 0 ? closers : blanked).matchAll(/\(|\)/g)) {
    if (match[0] === '(') depth += 1;
    else if (depth > depthBefore) depth -= 1;
    else return [blanked.slice(0, match.index), enumAt];
  }
  return [blanked, enumAt];
}

/** Whether a claim is one the plain list text lacks: a `)` or `|` in its anchor, the cell it reached, or a blanked enumerator close before it. */
function isNovelAnchor(text: string, at: number, anchorText: string, enumAt?: number): boolean {
  if (enumAt !== undefined && at >= enumAt) return true;
  const bare = anchorText.replace(/\([a-z0-9]{1,2}\)/g, '');
  if (bare.includes(')') || bare.includes('|')) return true;
  let pos = at - 1;
  while (pos >= 0 && (text.charAt(pos) === ' ' || text.charAt(pos) === '\t')) pos -= 1;
  if (text.charAt(pos) === '|') return true;
  if (text.charAt(pos) !== ')') return false;
  // The `)` of an enumerator `(a)` closes one: the plain text has that anchor.
  return !/\([a-z0-9]{1,2}\)$/.test(text.slice(Math.max(0, pos - 4), pos + 1));
}

/** The number an anchor reaches: the one in the text, or the one a table cell holds. */
function anchorNumber(text: string, scan: string, at: number, off: number): RegExpExecArray | null {
  // The number at the anchor is read from the full text: it may end past the window.
  AGENCY_NUMBER_RE.lastIndex = off + at;
  const direct = AGENCY_NUMBER_RE.exec(text);
  if (direct !== null) {
    // Its index is relative to the window the list reads.
    direct.index -= off;
    return direct;
  }
  const lineEnd = scan.indexOf('\n', at);
  const end = lineEnd < 0 ? scan.length : lineEnd;
  let bar = scan.indexOf('|', at);
  while (bar >= 0 && bar < end) {
    const cell = skipTableCell(scan, bar, end);
    AGENCY_NUMBER_RE.lastIndex = cell.end;
    const base = AGENCY_NUMBER_RE.exec(scan);
    if (base !== null) return base;
    bar = scan.indexOf('|', cell.end);
  }
  return null;
}

/** The next item of a list whose title ended it: the first hyphenated number it reaches. */
function readItem(text: string, name: string, lastEnd: number, depth: number): AgencyNum | null {
  if (lastEnd < 0) return null;
  const window = text.slice(lastEnd, lastEnd + CONTINUATION_WINDOW);
  const [scan, enumAt] = scanWindow(window, depth);
  const stops = [AGENCY_STOPPER_RE.exec(scan)?.index, AGENCY_CFR_STOP_RE.exec(scan)?.index];
  const stopper = Math.min(...stops.map((index) => index ?? Infinity));
  AGENCY_ANCHOR_RE.lastIndex = 0;
  let anchor: RegExpExecArray | null;
  while ((anchor = AGENCY_ANCHOR_RE.exec(scan)) !== null) {
    const at = anchor.index + anchor[0].length;
    const base = anchorNumber(text, scan, at, lastEnd);
    if (base === null) continue;
    const start = lastEnd + base.index;
    // A number with a suffix carries a dash after its base; one without has none.
    if (!/[-\u2010\u2011\u2013]/.test(text.charAt(start + base[0].length))) continue;
    const item = readAgencyItem(text, start, false, false);
    if (item === null) continue;
    const anchorNovel = isNovelAnchor(text, start, anchor[0], enumAt);
    // A number outside the name's parts ends the list; it is never reported.
    if (!inAgencyParts(name, item.number)) {
      // A novel anchor may hold a later number: the list goes on.
      if (!anchorNovel) return null;
      continue;
    }
    // Only a number that carries a hyphen suffix is picked up across words.
    let candidate = item;
    if (!candidate.number.includes('-')) {
      const bridged = readAgencyItem(text, item.numberEnd, false, false);
      if (bridged === null || !bridged.number.includes('-')) continue;
      candidate = bridged;
    }
    // The list ends at the next name or citation: the number must sit before it.
    if (stopper < base.index) return null;
    // Only the anchor that claimed it bounds the list: a skip does not.
    return { ...candidate, bounded: anchorNovel };
  }
  return null;
}

/** One token of the layout that hides a list's first number. */
type LayoutSkip = { readonly end: number; readonly lineStart: boolean };

/** The end of the heading line at `at`, or `at` itself: the words it holds name a list. */
function headingAt(text: string, at: number, limit: number): number {
  const window = text.slice(at, limit);
  const cut = window.indexOf('\n');
  if (cut < 0) return at;
  const line = window.slice(0, cut);
  if (/\d/.test(line)) return at;
  const colon = line.indexOf(':');
  const head = colon >= 0 ? line.slice(0, colon) : line;
  const words = head.toLowerCase().match(/[a-z]+/g) ?? [];
  if (words.length === 0 || !words.every((word) => AGENCY_HEADING_WORD_RE.test(word))) return at;
  const next = window.slice(cut + 1);
  return colon >= 0 || next.trimStart().startsWith('|') ? at + cut + 1 : at;
}

/** The table cell the layout passes over: the cell that opens with a number ends it. */
function skipTableCell(text: string, at: number, limit: number): LayoutSkip {
  const gap = gapAt(text, at + 1);
  const start = at + 1 + gap.length;
  AGENCY_NUMBER_RE.lastIndex = start;
  if (AGENCY_NUMBER_RE.test(text)) return { end: start, lineStart: false };
  const close = text.slice(start, limit).indexOf('|');
  return { end: close >= 0 ? start + close : limit, lineStart: gap.includes('\n') };
}

/** The token that hides a list's first number: a heading, a cell, a bullet or a note. */
function skipLayoutToken(text: string, at: number, lineStart: boolean, limit: number): LayoutSkip {
  const gap = gapAt(text, at);
  if (gap.length > 0) return { end: at + gap.length, lineStart: gap.includes('\n') };
  if (lineStart) {
    const head = headingAt(text, at, limit);
    if (head !== at) return { end: head, lineStart: true };
  }
  if (text.charAt(at) === '|') return skipTableCell(text, at, limit);
  AGENCY_BULLET_RE.lastIndex = at;
  const bullet = AGENCY_BULLET_RE.exec(text);
  if (bullet !== null) return { end: at + bullet[0].length, lineStart: false };
  const afterParens = skipParens(text, at);
  if (afterParens !== at) return { end: afterParens, lineStart: false };
  return { end: at, lineStart };
}

/** The place a list's first number may sit: past the words the layout puts in front. */
function skipLayoutPrefix(text: string, at: number, depths: Int32Array): number {
  const depth = depths[at] ?? 0;
  const limit = Math.min(text.length, at + CONTINUATION_WINDOW);
  let pos = at;
  let lineStart = true;
  for (;;) {
    if (pos >= limit) break;
    // The paren that encloses the name closes: the layout stops there.
    if (text.charAt(pos) === ')' && depths[pos] === depth) break;
    AGENCY_SHORT_NAME_RE.lastIndex = pos;
    if (AGENCY_SHORT_NAME_RE.test(text)) break;
    // An enumerator: `1. ` or `1) `.
    AGENCY_LAYOUT_ENUM_RE.lastIndex = pos;
    const enumerator = AGENCY_LAYOUT_ENUM_RE.exec(text);
    if (enumerator !== null) {
      // An enumerator close that ends the paren of the name stops the layout.
      const close = enumerator.index + enumerator[0].indexOf(')');
      const ends = close > enumerator.index && depth > 0 && depths[close] === depth;
      pos += ends ? close : enumerator[0].length;
      continue;
    }
    const skipped = skipLayoutToken(text, pos, lineStart, limit);
    if (skipped.end === pos) break;
    pos = skipped.end;
    lineStart = skipped.lineStart;
  }
  return pos;
}

/** Whether the number belongs to the parts the name claims. */
function inAgencyParts(name: string, number: string): boolean {
  const parsed = parseAgencyCitation(`${name} ${number}`);
  return parsed !== null && parsed.kind !== 'mismatch';
}

/** The first number of a list whose layout hides it: `FAR` then `1. 52.204-21`. */
function readLayoutFirst(
  text: string,
  name: string,
  at: number,
  heading: boolean,
  depths: Int32Array,
): AgencyNum | null {
  const pos = skipLayoutPrefix(text, at, depths);
  // A heading names its own list: its number must sit on a later line.
  if (heading && !text.slice(at, pos).includes('\n')) return null;
  const item = readAgencyItem(text, pos, true, false);
  if (item === null || !item.number.includes('-')) return null;
  // The number must sit within the window the layout may reach.
  if (item.numberEnd - item.number.length - at > CONTINUATION_WINDOW) return null;
  if (!inAgencyParts(name, item.number)) return null;
  return { ...item, bounded: true };
}

/** The items of the list one name owns, and where its first number ends. */
function collectAgencyList(
  text: string,
  name: string,
  pos: number,
  heading: boolean,
  depths: Int32Array,
  claimed: Set<number>,
  layout: boolean,
): [PositionedItem[], number] {
  const matches: PositionedItem[] = [];
  let end = -1;
  let lastEnd = -1;
  let soft = false;
  // A heading names its own list: only the layout may give it a number.
  let directOk = !heading;
  let bounded = false;
  for (;;) {
    const first = end < 0;
    // The next item is the direct read, the window, or a layout's first number.
    let item: AgencyNum | null = null;
    if (directOk) item = readAgencyItem(text, pos, first, soft);
    item = item ?? readItem(text, name, lastEnd, depths[Math.max(lastEnd, 0)] ?? 0);
    item = item ?? (first && layout ? readLayoutFirst(text, name, pos, heading, depths) : null);
    // Each number in the text belongs to one list only.
    if (item === null || claimed.has(item.numberEnd)) break;
    claimed.add(item.numberEnd);
    const parsed = agencyItem(name, item.number);
    if (parsed !== null) matches.push({ pos: item.numberEnd - item.number.length, item: parsed });
    if (end < 0) end = item.numberEnd;
    lastEnd = item.numberEnd;
    soft = item.soft;
    // A layout or a novel anchor bounds the list to the parts of the name.
    bounded = bounded || item.bounded === true;
    pos = skipParens(text, item.numberEnd);
    // A bounded list goes on by the window alone; a number follows the last one only after a separator or a line end.
    directOk = !bounded && (item.followed || item.soft);
  }
  return [matches, end];
}

/** Whether a name heads a list: it begins its line, or its line names one. */
function headsList(text: string, at: number): boolean {
  // The spaces before the name reach the start of its line, or of its cell.
  let pos = at;
  while (pos > 0 && (text.charAt(pos - 1) === ' ' || text.charAt(pos - 1) === '\t')) pos -= 1;
  if (pos > 0 && text.charAt(pos - 1) === '|') pos -= 1;
  if (pos === 0 || text.charAt(pos - 1) === '\n') return true;
  // Its line names a list: the line prefix and the line itself are bounded.
  const before = text.slice(Math.max(0, pos - 200), pos);
  const cut = before.lastIndexOf('\n');
  if (cut < 0 && before.length === 200) return false;
  const line = cut < 0 ? pos - before.length : pos - before.length + cut + 1;
  return headingAt(text, line, line + 200) !== line;
}

function collectAgencyCitations(text: string): {
  readonly spans: Array<{ start: number; end: number }>;
  readonly matches: PositionedItem[];
} {
  const spans: Array<{ start: number; end: number }> = [];
  const matches: PositionedItem[] = [];
  const depths = parenDepths(text);
  const claimed = new Set<number>();
  AGENCY_NAME_RE.lastIndex = 0;
  let nameMatch: RegExpExecArray | null;
  while ((nameMatch = AGENCY_NAME_RE.exec(text)) !== null) {
    const name = nameMatch[1] ?? nameMatch[2] ?? '';
    // A name followed by a colon heads a list: `FAR:` on its own line.
    const heading = nameMatch[0].endsWith(':');
    let pos = nameMatch.index + nameMatch[0].length;
    AGENCY_CLAUSE_RE.lastIndex = pos;
    const clause = AGENCY_CLAUSE_RE.exec(text);
    if (clause !== null) pos = clause.index + clause[0].length;
    AGENCY_SIGN_RE.lastIndex = pos;
    const sign = AGENCY_SIGN_RE.exec(text);
    if (sign !== null) pos = sign.index + sign[0].length;
    const layout = headsList(text, nameMatch.index);
    const [list, end] = collectAgencyList(text, name, pos, heading, depths, claimed, layout);
    if (end < 0) continue;
    for (const item of list) matches.push(item);
    // A name with a sign covers the sign alone: what follows it is its own.
    const start = sign === null ? end - 1 : sign.index;
    const stop = sign === null ? end : sign.index + sign[0].length;
    spans.push({ start, end: stop });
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
