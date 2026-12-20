import { uscUrlFor } from './urls.js';

/**
 * Statutory authority citations (issue #399): `5 U.S.C. 552`-shaped
 * references parsed out of authority-note texts — the section's own
 * SECAUTH block (already rendered into its stored text) and the
 * part/subpart notes captured at parse time and aggregated into
 * per-title meta at sync. Pure derivations only: no network, no schema
 * change, and indexes synced before this feature simply have no
 * part/subpart meta (section-scope derivation still works).
 */

export type StatutoryScope = 'section' | 'subpart' | 'part';

export interface StatutoryAuthority {
  readonly uscTitle: number;
  readonly uscSection: string;
  readonly scope: StatutoryScope;
  /** OLRC permalink for supported citations; null for unsupported forms. */
  readonly url: string | null;
}

export interface ParsedUscCitation {
  readonly uscTitle: number;
  readonly uscSection: string;
}

const isDigit = (c: string): boolean => c >= '0' && c <= '9';
const isSectionChar = (c: string): boolean =>
  isDigit(c) || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c === '-';

/** The 1-2 digit title immediately before a `U.S.C.` at `at`, or null. */
function readUscTitle(text: string, at: number): number | null {
  let cursor = at - 1;
  while (cursor >= 0 && text[cursor] === ' ') cursor -= 1;
  const titleEnd = cursor + 1;
  while (cursor >= 0 && isDigit(text[cursor] ?? '')) cursor -= 1;
  const titleText = text.slice(cursor + 1, titleEnd);
  if (titleText.length < 1 || titleText.length > 2) return null;
  return Number(titleText);
}

/**
 * The section list after a `U.S.C.` at `at` (optional `§`, then
 * digit-led tokens joined by commas). Returns the sections found and
 * the offset just past the list, or null when no section starts it.
 */
function readSectionList(text: string, at: number): { sections: string[]; end: number } | null {
  let pos = at + 'U.S.C.'.length;
  const skipSpaces = (): void => {
    while (text[pos] === ' ') pos += 1;
  };
  skipSpaces();
  if (text[pos] === '§') {
    pos += 1;
    skipSpaces();
  }
  if (!isDigit(text[pos] ?? '')) return null;
  const sections: string[] = [];
  for (;;) {
    const start = pos;
    while (pos < text.length && isSectionChar(text[pos] ?? '')) pos += 1;
    sections.push(text.slice(start, pos));
    const afterToken = pos;
    skipSpaces();
    if (text[pos] !== ',') return { sections, end: afterToken };
    pos += 1;
    skipSpaces();
    if (!isDigit(text[pos] ?? '')) return { sections, end: afterToken };
  }
}

/**
 * Every U.S. Code citation in `text`, lists expanded, in order, deduped.
 * A hand scanner (not one regex): find `U.S.C.`, read the 1-2 digit title
 * immediately before it and the section list after an optional `§`.
 * Forms the scanner cannot read whole (`U.S.C. App.`, unofficial
 * `U.S.C.A.`) simply do not match and stay source text.
 */
export function parseUscCitations(text: string): ParsedUscCitation[] {
  const out: ParsedUscCitation[] = [];
  const seen = new Set<string>();
  let from = 0;
  for (;;) {
    const at = text.indexOf('U.S.C.', from);
    if (at < 0) return out;
    from = at + 'U.S.C.'.length;
    const uscTitle = readUscTitle(text, at);
    if (uscTitle === null) continue;
    const list = readSectionList(text, at);
    if (list === null) continue;
    from = Math.max(from, list.end);
    for (const uscSection of list.sections) {
      const key = `${uscTitle}:${uscSection}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ uscTitle, uscSection });
    }
  }
}

/**
 * The authority segments of a rendered section text: blocks that carry
 * an `Authority:` marker (SECAUTH renders as its own block; the older
 * AUTH form renders the word as its heading). Body mentions of U.S.C.
 * outside such a block are ordinary references, not authority.
 */
export function authoritySegments(text: string): string[] {
  const segments: string[] = [];
  for (const block of text.split('\n\n')) {
    const at = block.indexOf('Authority:');
    if (at >= 0) segments.push(block.slice(at));
  }
  return segments;
}

/**
 * Derive a provision's statutory authority list: section-scope citations
 * from its own authority blocks, then subpart-, then part-scope notes
 * (most specific first). Duplicates keep their most specific scope, so
 * the same citation never links twice.
 */
export function statutoryAuthorityFor(input: {
  readonly sectionText: string;
  readonly subpartText: string | null;
  readonly partText: string | null;
}): StatutoryAuthority[] {
  const out: StatutoryAuthority[] = [];
  const seen = new Set<string>();
  const add = (text: string, scope: StatutoryScope): void => {
    for (const parsed of parseUscCitations(text)) {
      const key = `${parsed.uscTitle}:${parsed.uscSection}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ ...parsed, scope, url: uscUrlFor(parsed.uscTitle, parsed.uscSection) });
    }
  };
  for (const segment of authoritySegments(input.sectionText)) add(segment, 'section');
  if (input.subpartText !== null) add(input.subpartText, 'subpart');
  if (input.partText !== null) add(input.partText, 'part');
  return out;
}
