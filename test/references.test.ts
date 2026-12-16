import { describe, expect, it } from 'vitest';
import { extractReferences } from '../src/core/references.js';

describe('extractReferences', () => {
  it('finds § references and comma lists alongside inline CFR cites', () => {
    const text =
      'See § 4.104 for the standard. §§ 4.105, 4.106 cover special cases. ' +
      'The criteria in 38 CFR 4.130 also apply.';
    expect(extractReferences(text)).toEqual(['4.104', '4.105', '4.106', '4.130']);
  });

  it('normalizes case, strips paragraph tails, and dedupes', () => {
    const text = '§ 4.125 and § 4.125(a) and 38 C.F.R. § 4.125.';
    expect(extractReferences(text)).toEqual(['4.125']);
  });

  it('ignores non-citation numbers and section-less prose', () => {
    const text = 'Since 1946, part 4 has grown. The 2024 revision and item 1.5 are unrelated.';
    expect(extractReferences(text)).toEqual([]);
  });

  it('returns empty for text without references', () => {
    expect(extractReferences('No citations at all here.')).toEqual([]);
    expect(extractReferences('')).toEqual([]);
  });

  it('caps the reference list', () => {
    const text = Array.from({ length: 80 }, (_, i) => `§ 4.${100 + i}`).join(', and ');
    expect(extractReferences(text)).toHaveLength(50);
  });
  it('finds four-digit-part section references', () => {
    expect(extractReferences('See \u00a7 1026.17 for scope.')).toEqual(['1026.17']);
  });

  it('keeps hyphenated suffixes whole instead of truncating at the hyphen', () => {
    expect(extractReferences('See \u00a7 252.204-7012.')).toEqual(['252.204-7012']);
    expect(extractReferences('See \u00a7 1.162-1.')).toEqual(['1.162-1']);
  });

  it('matches inline CFR cites for the citing section own title only', () => {
    expect(extractReferences('see 32 CFR 70.1', 32)).toEqual(['70.1']);
    expect(extractReferences('see 48 CFR 52.219-9', 48)).toEqual(['52.219-9']);
    expect(extractReferences('see 26 CFR 1.162-1', 26)).toEqual(['1.162-1']);
    expect(extractReferences('see 38 CFR 4.130', 38)).toEqual(['4.130']);
    // Cross-title inline cites are not extracted: edges are title-scoped.
    expect(extractReferences('see 32 CFR 70.1')).toEqual([]);
    expect(extractReferences('see 38 CFR 4.130', 32)).toEqual([]);
  });
  it('does not read a section range as a hyphenated suffix', () => {
    // `§§ 3.1700-3.1705` is a RANGE: the hyphen suffix must not swallow it
    // into an invalid citation that steals the first section's inbound edge.
    expect(extractReferences('See §§ 3.1700-3.1705.')).toEqual(['3.1700']);
    // A genuine FAR/DFARS suffix is still kept whole, sentence period included.
    expect(extractReferences('See § 52.219-9.')).toEqual(['52.219-9']);
    expect(extractReferences('See § 252.204-7012, and § 1.162-1.')).toEqual([
      '1.162-1',
      '252.204-7012',
    ]);
  });
});
