/**
 * Cross-reference extraction: Title 38 sections cite each other heavily
 * (`see § 4.105`, `§§ 4.105, 4.106`, `38 CFR 4.130`). Claims reasoning
 * routinely ping-pongs across those links (rating criteria ↔ adjudication
 * rules ↔ definitions); surfacing the referenced citations on a section read
 * saves adjudicators manual grep work. Two flat patterns — identical
 * behavior to one nested pattern, and linear-time for ReDoS checkers.
 */

const REFERENCE_CAP = 50;
/**
 * Part 1-4 digits (Title 12 Part 1026), section 1-4 digits, optional letter
 * suffix (\u00a7 4.105a), optional hyphenated numeric suffix (48 CFR 52.219-9,
 * 26 CFR 1.162-1, DFARS 252.204-7012). Flat bounded quantifiers only: the
 * pattern stays linear-time for the ReDoS linter.
 */
const SECTION_ITEM = String.raw`\d{1,4}\.\d{1,4}[a-z]{0,3}(?:-\d{1,4}(?!\.\d))?`;
/** Section-shaped token; also the membership test for captured items. */
const ITEM_RE = new RegExp(`^${SECTION_ITEM}$`, 'i');
/** `§ 4.105` and comma lists `§§ 4.105, 4.106` (each item re-validated). */
const SECTION_SIGN_RE = new RegExp(
  String.raw`§§?\s*(${SECTION_ITEM}(?:\s*,\s*${SECTION_ITEM})*)`,
  'gi',
);
/**
 * Inline cites in ANY title (`32 CFR 70.1`, `38 C.F.R. § 4.130`): group 1 is
 * the named title, group 2 the section item. The title filter happens in
 * code (see extractReferences), not by interpolating the title into a
 * RegExp — a runtime-built pattern is what semgrep's
 * detect-non-literal-regexp flags, and a literal pattern keeps the whole
 * shape statically auditable.
 */
const INLINE_CFR_RE = new RegExp(
  String.raw`\b(\d{1,2})\s+C\.?F\.?R\.?\s*(?:§\s*)?(${SECTION_ITEM})`,
  'gi',
);

/**
 * Extract referenced section citations from regulatory text, scoped to the
 * citing section's title: §-form refs are title-local by construction, and
 * inline `N CFR` cites match only `title` (cross-title edges are out of
 * scope — edges are stamped with the citing row's title in the store).
 *
 * @returns Deduplicated, lowercased, sorted citations (≤ 50), each safe to
 * hand to a parameterized index lookup.
 */
export function extractReferences(text: string, title: number = 38): string[] {
  const found = new Set<string>();
  const capture = (list: string): void => {
    for (const item of list.split(',')) {
      const citation = item.trim();
      if (ITEM_RE.test(citation)) found.add(citation.toLowerCase());
      if (found.size >= REFERENCE_CAP) return;
    }
  };
  for (const pattern of [SECTION_SIGN_RE, INLINE_CFR_RE]) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      // The inline pattern captures every title; only the citing section's
      // own title counts (cross-title edges are out of scope). An
      // out-of-range title argument matches nothing rather than falling
      // back to a default the caller did not ask for.
      const namedTitle = pattern === INLINE_CFR_RE ? Number(match[1]) : title;
      if (namedTitle === title && match[pattern === INLINE_CFR_RE ? 2 : 1] !== undefined) {
        capture(match[pattern === INLINE_CFR_RE ? 2 : 1] as string);
      }
      if (found.size >= REFERENCE_CAP) break;
    }
  }
  return [...found].sort();
}

export interface CrossTitleReferenceRef {
  readonly title: number;
  readonly citation: string;
}

/**
 * Extract explicit cross-title citations (`N CFR X.Y`) from regulatory text
 * where `N` is a valid CFR title (1–50) different from `citingTitle`.
 *
 * Bare `§`-form references stay title-local and are never emitted here.
 * Reuses the same flat bounded `INLINE_CFR_RE` pattern as
 * {@link extractReferences} to remain linear-time and statically auditable.
 *
 * @returns Deduplicated, sorted `{ title, citation }` entries (≤ 50).
 */
export function extractCrossTitleReferences(
  text: string,
  citingTitle: number = 38,
): CrossTitleReferenceRef[] {
  const seen = new Map<string, CrossTitleReferenceRef>();
  INLINE_CFR_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_CFR_RE.exec(text)) !== null) {
    const namedTitle = Number(match[1]);
    const rawCitation = match[2];
    if (
      !Number.isInteger(namedTitle) ||
      namedTitle < 1 ||
      namedTitle > 50 ||
      namedTitle === citingTitle ||
      rawCitation === undefined
    ) {
      continue;
    }
    const citation = rawCitation.trim().toLowerCase();
    if (!ITEM_RE.test(citation)) continue;
    const key = `${namedTitle}:${citation}`;
    if (!seen.has(key)) {
      seen.set(key, { title: namedTitle, citation });
    }
    if (seen.size >= REFERENCE_CAP) break;
  }
  return [...seen.values()].sort(
    (left, right) => left.title - right.title || left.citation.localeCompare(right.citation),
  );
}
