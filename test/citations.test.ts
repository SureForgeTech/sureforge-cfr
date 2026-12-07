import { describe, expect, it } from 'vitest';
import { normalizeCitation, normalizeTitledCitation } from '../src/core/citations.js';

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
});
