/**
 * The agency-supplement parser (issue #437): the forms contractors write.
 *
 * A supplement is a TABLE, not a rule: FAR is Title 48 chapter 1 (parts
 * 1-99), DFARS is chapter 2 (parts 200-299), and every other acquisition
 * regulation is refused BY NAME. The cited PART decides the chapter, so a
 * prefix that disagrees with the part it cites is REPORTED, never corrected.
 * A part is a SCOPE, not a provision, and the READ path is case-insensitive
 * (`far 52.204-21` resolves); the SCAN reads only capitals.
 */
import { describe, expect, it } from 'vitest';
import {
  agencyRefusal,
  normalizeTitledCitation,
  parseAgencyCitation,
  TITLE_48_SUPPLEMENTS,
  UNSUPPORTED_AGENCY_SUPPLEMENTS,
} from '../src/core/citations.js';

/** The refusal an agency citation that does not resolve carries. */
function refusal(input: string): { readonly reason: string; readonly message: string } {
  const result = parseAgencyCitation(input);
  if (result === null) throw new Error(`expected an agency citation: ${input}`);
  if (result.ok) throw new Error(`expected a refusal: ${input}`);
  return { reason: result.reason, message: result.message };
}

/** A section of Title 48, as the parser reads it. */
function section(citation: string): unknown {
  return { kind: 'section', citation, title: 48 };
}

describe('the agency-supplement parser', () => {
  it('reads the five forms contractors write', () => {
    expect(normalizeTitledCitation('FAR 52.204-21')).toEqual(section('52.204-21'));
    expect(normalizeTitledCitation('FAR clause 52.204-21')).toEqual(section('52.204-21'));
    expect(normalizeTitledCitation('DFARS 252.204-7012')).toEqual(section('252.204-7012'));
    expect(normalizeTitledCitation('DFARS clause 252.204-7021')).toEqual(section('252.204-7021'));
    expect(normalizeTitledCitation('FAR Part 15')).toEqual({
      kind: 'part',
      citation: '15',
      title: 48,
    });
  });

  it('normalizes the way the other parsers do: case, whitespace, § and a trailing period', () => {
    for (const written of [
      'far 52.204-21',
      'FAR   52.204-21',
      'FAR § 52.204-21',
      'FAR 52.204-21.',
      '  FAR Clause 52.204-21  ',
    ]) {
      expect(normalizeTitledCitation(written), written).toEqual(section('52.204-21'));
    }
  });

  it('accepts the paragraph and the date a clause carries', () => {
    // A contractor cites the paragraph it means, and the revision it read
    // at: both name the section they hang off.
    expect(normalizeTitledCitation('FAR 52.204-21(b)(1)')).toEqual(section('52.204-21'));
    expect(normalizeTitledCitation('FAR 52.212-5 (NOV 2024)')).toEqual(section('52.212-5'));
    expect(normalizeTitledCitation('FAR 52.212-5 (MAY 2024)')).toEqual(section('52.212-5'));
    // The part scope sync mints is NOT a paragraph designator.
    expect(parseAgencyCitation('48 CFR 4.1 (part 4)')).toBeNull();
    expect(parseAgencyCitation('4.125 (part 4)')).toBeNull();
  });

  it('reads a part as a part, in the canonical spelling the index holds', () => {
    expect(normalizeTitledCitation('DFARS Part 252')).toEqual({
      kind: 'part',
      citation: '252',
      title: 48,
    });
    // `FAR Part 015` names the same part as `FAR Part 15`.
    expect(normalizeTitledCitation('FAR Part 015')).toEqual({
      kind: 'part',
      citation: '15',
      title: 48,
    });
  });

  it('refuses a body that is not a part number, and says what a part number is', () => {
    for (const input of ['FAR Part 52.204-21', 'FAR Part 15.4', 'FAR Part abc']) {
      const refused = refusal(input);
      expect(refused.reason, input).toBe('not_a_part');
      expect(refused.message, input).toContain('is not a part number');
      expect(refused.message, input).toContain('a part is a whole number');
      // Never the leading digits of a section, read as a part.
      expect(refused.message, input).not.toContain('part 52');
    }
    expect(normalizeTitledCitation('FAR Part 52.204-21')).toBeNull();
  });

  it('reports a prefix that disagrees with the part it cites, in both directions', () => {
    const far = refusal('FAR 252.204-7012');
    expect(far.reason).toBe('chapter_mismatch');
    expect(far.message).toContain('FAR');
    expect(far.message).toContain('chapter 1');
    expect(far.message).toContain('chapter 2');
    expect(far.message).toContain('DFARS');

    const dfars = refusal('DFARS 52.204-21');
    expect(dfars.reason).toBe('chapter_mismatch');
    expect(dfars.message).toContain('DFARS');
    expect(dfars.message).toContain('chapter 2');
    expect(dfars.message).toContain('chapter 1');

    // A part form is held to the same rule.
    expect(refusal('FAR Part 252').reason).toBe('chapter_mismatch');
  });

  it('never corrects a mismatched prefix to the supplement the part lives in', () => {
    // The parser has no answer to give: the citation does not resolve, and
    // a parser that answered "52.204-21 in Title 48" for `FAR 252.204-7012`
    // would have silently read a different citation than the one written.
    expect(normalizeTitledCitation('FAR 252.204-7012')).toBeNull();
    expect(normalizeTitledCitation('DFARS 52.204-21')).toBeNull();
    expect(normalizeTitledCitation('FAR Part 252')).toBeNull();
  });

  it('answers a part no supported chapter holds with the one truthful wording', () => {
    // Part 150 is in no chapter of Title 48, part 300 is the Health and
    // Human Services chapter (a supplement this reader refuses by name), and
    // part 9999 is in no chapter at all: none of them is in a chapter this
    // reader resolves, and the message says exactly that.
    for (const part of [150, 300, 9999]) {
      const refused = refusal(`FAR ${part}.1`);
      expect(refused.reason, String(part)).toBe('chapter_mismatch');
      expect(refused.message, String(part)).toContain('neither supported chapter');
      expect(refused.message, String(part)).not.toContain('chapter 1 (FAR)');
    }
    // And no entry of the table claims a part in that gap.
    for (const entry of TITLE_48_SUPPLEMENTS) {
      expect(entry.firstPart <= 150 && 150 <= entry.lastPart, entry.name).toBe(false);
    }
  });

  it('refuses a supplement it does not support, naming the ones it does', () => {
    for (const name of ['GSAR', 'AGAR', 'AIDAR', 'NAR', 'DLAD', 'DLA', 'ADF']) {
      const refused = refusal(`${name} 52.212-5`);
      expect(refused.reason, name).toBe('unsupported_supplement');
      expect(refused.message, name).toContain('not a supported agency supplement');
      expect(refused.message, name).toContain('FAR');
      expect(refused.message, name).toContain('DFARS');
      expect(refused.message, name).not.toContain('unrecognized');
      expect(agencyRefusal(`${name} 52.212-5`), name).not.toBeNull();
    }
  });

  it('makes no claim about a name the table does not hold', () => {
    // `PART 3.2`, `NOTE 3.2` and `SEE 4.1` are contract prose, and a real
    // regulation this reader has not heard of is left alone exactly as prose
    // is.
    for (const input of [
      'PART 3.2',
      'NOTE 3.2',
      'SEE 4.1',
      'Section 4.1',
      'WIDAR 970.1',
      'NSF 2501.1',
    ]) {
      expect(parseAgencyCitation(input), input).toBeNull();
      expect(agencyRefusal(input), input).toBeNull();
      expect(normalizeTitledCitation(input), input).toBeNull();
    }
  });

  it('refuses a body that is neither a section nor a part', () => {
    expect(parseAgencyCitation('FAR Appendix A to Part 52')).toBeNull();
    expect(parseAgencyCitation('FAR 52.212-5-2')).toBeNull();
    // An over-long input is refused before it is read.
    expect(parseAgencyCitation(`FAR ${'9'.repeat(200)}`)).toBeNull();
    expect(parseAgencyCitation('')).toBeNull();
  });
});

describe('the table of acquisition regulations', () => {
  it('holds the chapters of Title 48 with their real part ranges', () => {
    const entry = (name: string) => {
      const found = TITLE_48_SUPPLEMENTS.find((candidate) => candidate.name === name);
      if (found === undefined) throw new Error(`no table entry: ${name}`);
      return found;
    };
    expect(entry('FAR')).toMatchObject({ title: 48, chapter: 1, firstPart: 1, lastPart: 99 });
    expect(entry('DFARS')).toMatchObject({ title: 48, chapter: 2, firstPart: 200, lastPart: 299 });
    expect(entry('AGAR')).toMatchObject({ title: 48, chapter: 4, firstPart: 400, lastPart: 499 });
    expect(entry('AIDAR')).toMatchObject({ title: 48, chapter: 7, firstPart: 700, lastPart: 799 });
    expect(entry('GSAR')).toMatchObject({ chapter: 5, firstPart: 500, lastPart: 599 });
    expect(entry('HHSAR')).toMatchObject({ chapter: 3, firstPart: 300, lastPart: 399 });
    expect(entry('DOSAR')).toMatchObject({ chapter: 6, firstPart: 600, lastPart: 699 });
    expect(entry('VAAR')).toMatchObject({ chapter: 8, firstPart: 800, lastPart: 899 });
    expect(entry('DEAR')).toMatchObject({ chapter: 9, firstPart: 900, lastPart: 999 });
    expect(entry('EPAAR')).toMatchObject({ chapter: 15, firstPart: 1500, lastPart: 1599 });
    expect(entry('FEHBAR')).toMatchObject({ chapter: 16, firstPart: 1600, lastPart: 1699 });
    expect(entry('NFS')).toMatchObject({ chapter: 18, firstPart: 1800, lastPart: 1899 });
    expect(entry('NSFAR')).toMatchObject({ chapter: 25, firstPart: 2500, lastPart: 2599 });
    expect(entry('HSAR')).toMatchObject({ chapter: 30, firstPart: 3000, lastPart: 3099 });
    // The three chapters whose text names no short title of its own.
    expect(entry('NAR')).toMatchObject({ title: 48, chapter: 52, firstPart: 5200, lastPart: 5299 });
    expect(entry('DLAD')).toMatchObject({
      title: 48,
      chapter: 54,
      firstPart: 5400,
      lastPart: 5499,
    });
    expect(entry('ADF')).toMatchObject({ title: 48, chapter: 57, firstPart: 5700, lastPart: 5799 });
    // The Defense Logistics chapter answers to the name the Federal Register
    // published it under as well.
    expect(entry('DLAD').alias).toBe('DLA');
  });

  it('covers every chapter of Title 48 that publishes an acquisition regulation', () => {
    // The table holds one entry per chapter that publishes one; the rest of
    // Title 48 is [Reserved] or publishes an agency's own rules.
    expect(TITLE_48_SUPPLEMENTS).toHaveLength(29);
    const chapters = TITLE_48_SUPPLEMENTS.map((entry) => entry.chapter);
    expect(new Set(chapters).size).toBe(chapters.length);
    expect([...chapters].sort((a, b) => a - b)).toEqual(chapters);
    for (const entry of TITLE_48_SUPPLEMENTS) {
      expect(entry.title, entry.name).toBe(48);
      expect(entry.firstPart, entry.name).toBeLessThan(entry.lastPart);
    }
  });

  it('resolves FAR and DFARS, and refuses the rest BY NAME', () => {
    expect(
      TITLE_48_SUPPLEMENTS.filter((entry) => entry.resolved).map((entry) => entry.name),
    ).toEqual(['FAR', 'DFARS']);
    for (const name of [
      'GSAR',
      'HHSAR',
      'DOSAR',
      'VAAR',
      'DEAR',
      'AGAR',
      'AIDAR',
      'NFS',
      'NSFAR',
      'NAR',
      'DLAD',
      'DLA',
      'ADF',
    ]) {
      expect(UNSUPPORTED_AGENCY_SUPPLEMENTS, name).toContain(name);
    }
    // No name may be a word a contract uses in front of a number: those are
    // prose, and a reader that refused them would fail every clean
    // document.
    for (const prose of ['PART', 'NOTE', 'SEE', 'SEC', 'ITEM', 'CLAUSE', 'SECTION', 'AS', 'ID']) {
      expect(UNSUPPORTED_AGENCY_SUPPLEMENTS).not.toContain(prose);
    }
  });
});
