import { describe, expect, it } from 'vitest';
import {
  agencyClauseNumber,
  EXTENDED_GRAMMAR,
  normalizeCitation,
  normalizeTitledCitation,
  upstreamCitation,
} from '../src/core/citations.js';

describe('normalizeCitation', () => {
  it('accepts bare section numbers', () => {
    expect(normalizeCitation('4.125')).toEqual({ kind: 'section', citation: '4.125' });
  });

  it('strips § prefixes', () => {
    expect(normalizeCitation('§ 4.125')).toEqual({ kind: 'section', citation: '4.125' });
  });

  it('strips full 38 CFR citations', () => {
    expect(normalizeCitation('38 CFR 4.125')).toEqual({ kind: 'section', citation: '4.125' });
    expect(normalizeCitation('38 CFR. 17.15')).toEqual({ kind: 'section', citation: '17.15' });
    expect(normalizeCitation('cfr 3.1000')).toEqual({ kind: 'section', citation: '3.1000' });
  });

  it('accepts the dotted legal form the product emits (P1-03)', () => {
    // `displayCitation` hands the user `38 C.F.R. \u00a7 4.130`; that string
    // must parse back to the same section.
    expect(normalizeCitation('38 C.F.R. \u00a7 4.125')).toEqual({
      kind: 'section',
      citation: '4.125',
    });
    expect(normalizeCitation('38 C.F.R.\u00a7 4.125')).toEqual({
      kind: 'section',
      citation: '4.125',
    });
    expect(normalizeCitation('38  c.f.r.  \u00a7  4.125')).toEqual({
      kind: 'section',
      citation: '4.125',
    });
    expect(normalizeCitation('38 C.F.R. \u00a7 4.125.')).toEqual({
      kind: 'section',
      citation: '4.125',
    });
    expect(normalizeCitation('C.F.R. \u00a7 4.125')).toEqual({
      kind: 'section',
      citation: '4.125',
    });
    expect(normalizeCitation('38 C.F.R. \u00a7 4.124A')).toEqual({
      kind: 'section',
      citation: '4.124a',
    });
  });

  it('still rejects a wrong title and junk in the dotted form (P1-03)', () => {
    expect(normalizeCitation('42 C.F.R. \u00a7 4.125')).toBeNull();
    expect(normalizeCitation('38 C.F.R. \u00a7 <script>alert(1)</script>')).toBeNull();
    expect(normalizeCitation('38 C.F.R. \u00a7 4.125"; DROP TABLE')).toBeNull();
    expect(normalizeCitation('38 C.F.R. \u00a7 ')).toBeNull();
  });

  it('lowercases letter suffixes', () => {
    expect(normalizeCitation('4.124A')).toEqual({ kind: 'section', citation: '4.124a' });
  });

  it('drops trailing periods', () => {
    expect(normalizeCitation('4.125.')).toEqual({ kind: 'section', citation: '4.125' });
  });

  it('preserves appendix names', () => {
    expect(normalizeCitation('Appendix A to Part 4')).toEqual({
      kind: 'appendix',
      citation: 'Appendix A to Part 4',
    });
    expect(normalizeCitation('  appendix   b to part 4 ')).toEqual({
      kind: 'appendix',
      citation: 'appendix b to part 4',
    });
  });

  it('collapses internal whitespace', () => {
    expect(normalizeCitation('  38   CFR  4.125 ')).toEqual({ kind: 'section', citation: '4.125' });
  });

  it.each(['', '   ', 'random prose', '999.99999', '4.', 'CFR', '§'])('rejects %j', (input) => {
    expect(normalizeCitation(input)).toBeNull();
  });

  it('rejects over-long input', () => {
    expect(normalizeCitation('4.'.padEnd(121, '9'))).toBeNull();
  });
});

describe('normalizeTitledCitation with FAR and DFARS section identifiers', () => {
  it.each(['52.212-5', '252.204-7012'])('preserves the suffix of %s', (citation) => {
    expect(normalizeTitledCitation('48 CFR § ' + citation)).toEqual({
      kind: 'section',
      citation,
      title: 48,
    });
  });

  it.each(['52.212-', '52.212-5-2', '52.212-extras'])(
    'rejects malformed section %s',
    (citation) => {
      expect(normalizeTitledCitation('48 CFR § ' + citation)).toBeNull();
    },
  );

  it('reads a section number with two hyphen groups in the extended grammar', () => {
    // eCFR's own Title 48 names 37 sections with two hyphen groups (read
    // from eCFR's structure on 2026-12-22), e.g. `215.404-71-1` and
    // `215.407-5-70`. Three groups name a RANGE of sections, not one
    // provision, and are refused above. The extended grammar is the dated
    // reads'; the default grammar is the search's, and a search that read
    // a wider citation would pin a section main does not.
    expect(normalizeTitledCitation('48 CFR § 215.404-71-1')).toBeNull();
    expect(normalizeTitledCitation('48 CFR § 215.404-71-1', EXTENDED_GRAMMAR)).toEqual({
      kind: 'section',
      citation: '215.404-71-1',
      title: 48,
    });
    expect(normalizeTitledCitation('48 CFR § 215.407-5-70', EXTENDED_GRAMMAR)).toEqual({
      kind: 'section',
      citation: '215.407-5-70',
      title: 48,
    });
  });

  it('reads a paragraph designator of two letters in the extended grammar', () => {
    // The CFR's own order runs `(a)`..`(z)` and then `(aa)`, `(bb)`,
    // `(cc)` (1 CFR 21.11), so `(aa)` is a paragraph like `(a)`. The
    // agency reader is the one that takes a paragraph off a clause number.
    expect(normalizeTitledCitation('DFARS 252.204-7012(aa)')).toBeNull();
    expect(normalizeTitledCitation('DFARS 252.204-7012(aa)', EXTENDED_GRAMMAR)).toEqual({
      kind: 'section',
      citation: '252.204-7012',
      title: 48,
    });
  });
});

describe('agencyClauseNumber', () => {
  it.each([
    ['FAR 52.204-21', '52.204-21'],
    ['DFARS 252.204-7012', '252.204-7012'],
    ['FAR clause 52.204-21', '52.204-21'],
    ['far 52.204-21', '52.204-21'],
    ['FAR 52.204-21(a)', '52.204-21'],
    ['FAR 52.204-21(aa)', '52.204-21'],
    ['FAR 52.204-21(1)', '52.204-21'],
    ['FAR 52.204-21,', '52.204-21'],
    ['FAR 52.204-21.', '52.204-21'],
    ['DFARS 215.404-71-1', '215.404-71-1'],
  ])('reads %s as %s', (query, number) => {
    expect(agencyClauseNumber(query)).toBe(number);
  });

  it.each([
    // A bare number, a titled form and an appendix name name no clause.
    '52.204-21',
    '48 CFR 52.204-21',
    '38 CFR 4.130',
    'Appendix A to Part 4',
    // Another agency's name is not a clause this tool reads.
    'GSAR 552.212-4',
    // Words around the name name no clause.
    'FAR 52.204-21 safeguarding',
    'see FAR 52.204-21 in the contract',
    // A word in parentheses is prose, not a paragraph.
    'FAR 52.204-21 (note)',
    'FAR 52.204-21 (is)',
    // A date is not a paragraph.
    'FAR 52.204-21 (NOV 2024)',
    // The name does not cover the part the number carries.
    'FAR 252.204-7012',
    'DFARS 52.204-21',
  ])('reads %s as no clause', (query) => {
    expect(agencyClauseNumber(query)).toBeNull();
  });
});

describe('upstreamCitation', () => {
  it('strips the part scope sync mints, so a URL is built from the upstream name', () => {
    expect(upstreamCitation('4.125 (part 4)')).toBe('4.125');
    expect(upstreamCitation('Alphabetical Index (part 73)')).toBe('Alphabetical Index');
    expect(upstreamCitation('SFAR No. 97 (part 91)')).toBe('SFAR No. 97');
  });

  it('leaves a citation that carries no scope alone', () => {
    expect(upstreamCitation('4.125')).toBe('4.125');
    expect(upstreamCitation('Appendix A to Part 4')).toBe('Appendix A to Part 4');
    expect(upstreamCitation('Supplement I to Part 226')).toBe('Supplement I to Part 226');
  });

  it('strips a scope on a non-numeric part, the way sync can mint it', () => {
    expect(upstreamCitation('1026.1 (part 8a)')).toBe('1026.1');
    expect(upstreamCitation('4.125 (part 81-199)')).toBe('4.125');
    expect(upstreamCitation('4.125 (part four)')).toBe('4.125');
  });

  it('does not mistake an unrelated parenthetical for a part scope', () => {
    expect(upstreamCitation('4.125 (a)')).toBe('4.125 (a)');
    expect(upstreamCitation('4.125 (part)')).toBe('4.125 (part)');
    expect(upstreamCitation('4.125 (see part 4)')).toBe('4.125 (see part 4)');
    expect(upstreamCitation('4.125 (part 4 of this title)')).toBe('4.125 (part 4 of this title)');
    // Only a TRAILING scope is removed, and only once.
    expect(upstreamCitation('4.125 (part 4) (part 5)')).toBe('4.125 (part 4)');
    expect(upstreamCitation('4.125 (part 4) trailing')).toBe('4.125 (part 4) trailing');
  });
});
