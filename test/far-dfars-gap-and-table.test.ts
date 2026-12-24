/**
 * The gap and the refusal table (issue #437, round 6).
 *
 * Two facts the reader must not blur:
 *
 *  - the RULE (which SIDE of Title 48 a cited part is on) and the HIERARCHY
 *    (which chapter HOLDS a part number) are different facts. eCFR numbers
 *    Title 48 chapter 1 with parts 1-99 and chapter 2 with parts 200-299,
 *    and parts 100-199 hold no parts at all (live eCFR title-48 hierarchy,
 *    read 2026-12-23, current as of 2026-12-22). A part in the gap is
 *    FAR-side by the rule and in NO chapter by the hierarchy, so a message
 *    that named a chapter for it would be false — and the reader must say
 *    so in the direction that is a mismatch, while the direction that is a
 *    lookup stays a lookup;
 *  - the refusal table lists the acquisition regulations this reader
 *    refuses BY NAME, extended by evidence and not exhaustive. A name the
 *    reader does not know is not claimed about: it falls through to the
 *    ordinary behaviour.
 *
 * Every fixture is made up: no real clause text, no real company.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { parseAgencyCitation, UNSUPPORTED_AGENCY_SUPPLEMENTS } from '../src/core/citations.js';
import { verifyCitationsInStore } from '../src/core/cite-check.js';
import { ServiceError } from '../src/core/errors.js';
import { CFRService } from '../src/core/service.js';
import { makeSection, openTempStore } from './helpers.js';

/**
 * The Title 48 slice the suite reads: one FAR clause and one DFARS clause.
 */
const temp = openTempStore({
  issueDate: '2026-04-01',
  sections: [
    makeSection({
      title: 48,
      citation: '52.204-21',
      chapter: 'I',
      part: '52',
      subpart: null,
      path: '/title:48/chapter:I/part:52',
      heading: 'Basic safeguarding of covered contract information and cyber incident reporting.',
      text: 'A contractor shall provide the information the FAR clause names.',
    }),
    makeSection({
      title: 48,
      citation: '252.204-7012',
      chapter: 'II',
      part: '252',
      subpart: null,
      path: '/title:48/chapter:II/part:252',
      heading: 'Safeguarding covered defense information and cyber incident reporting.',
      text: 'A DFARS clause about covered defense information.',
    }),
  ],
});

const service = new CFRService(temp.store, 7);

afterAll(() => {
  temp.cleanup();
});

describe('a part in the gap is in no chapter (NEW-A)', () => {
  it('does not name a chapter for it in the DFARS direction', () => {
    const parsed = parseAgencyCitation('DFARS 150.1');
    if (parsed === null || parsed.ok) throw new Error('expected a refusal');
    expect(parsed.reason).toBe('chapter_mismatch');
    // Parts 100-199 hold no parts at all: naming chapter 1 would be false.
    expect(parsed.message).not.toContain('chapter 1 (FAR)');
    expect(parsed.message).not.toContain('(FAR)');
    // The message says the gap, truthfully.
    expect(parsed.message).toContain('no chapter of Title 48');
    expect(parsed.message).toContain('100-199');
    expect(parsed.message).toContain('chapter 2');
  });

  it('still names the chapter for a part that lives in one', () => {
    const parsed = parseAgencyCitation('DFARS 52.204-21');
    if (parsed === null || parsed.ok) throw new Error('expected a refusal');
    expect(parsed.message).toContain('chapter 1 (FAR)');
    expect(parsed.message).toContain('chapter 2');
  });

  it('leaves the FAR direction a lookup, not a mismatch', () => {
    // With a FAR prefix the gap part is FAR-side by the rule: the reader
    // looks it up and reports it missing, which is the honest answer.
    const parsed = parseAgencyCitation('FAR 150.1');
    if (parsed === null || !parsed.ok) throw new Error('expected a resolved FAR citation');
    let thrown: unknown;
    try {
      service.getSection('FAR 150.1');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ServiceError);
    const message = (thrown as ServiceError).message;
    expect(message).not.toContain('does not resolve');
    expect(message).toContain('no indexed content for citation');
  });
});

describe('the refusal table names the acquisitions regulations it holds (NEW-B)', () => {
  it('holds DEAR and HSAR', () => {
    expect(UNSUPPORTED_AGENCY_SUPPLEMENTS).toContain('DEAR');
    expect(UNSUPPORTED_AGENCY_SUPPLEMENTS).toContain('HSAR');
  });

  it('refuses them by name, in any case', () => {
    for (const name of ['DEAR', 'HSAR']) {
      for (const written of [`${name} 970.1`, `${name.toLowerCase()} 970.1`]) {
        const parsed = parseAgencyCitation(written);
        // The union is discriminated on `ok`: narrow before reading the
        // refusal fields.
        if (parsed === null || parsed.ok) throw new Error(`expected a refusal: ${written}`);
        expect(parsed.reason, written).toBe('unsupported_supplement');
        expect(parsed.message, written).toContain('not a supported agency supplement');
      }
    }
  });

  it('reports them in the scan', () => {
    for (const name of ['DEAR', 'HSAR']) {
      const report = verifyCitationsInStore(temp.store, `Comply with ${name} 970.1.`);
      expect(report.citations, name).toEqual([]);
      expect(report.warnings, name).toHaveLength(1);
      expect(report.warnings?.[0]?.raw, name).toBe(`${name} 970.1`);
      expect(report.warnings?.[0]?.kind, name).toBe('unsupported');
    }
  });

  it('leaves a name it does not know alone', () => {
    // The table is extended by evidence and is not exhaustive: a name the
    // reader does not know is not claimed about — no refusal, no citation,
    // no notice. A real regulation the reader has not heard of is left
    // alone exactly as prose is.
    for (const name of ['WIDAR', 'FOOBAR']) {
      expect(UNSUPPORTED_AGENCY_SUPPLEMENTS, name).not.toContain(name);
      expect(parseAgencyCitation(`${name} 970.1`), name).toBeNull();
      const report = verifyCitationsInStore(temp.store, `Comply with ${name} 970.1.`);
      expect(report.citations, name).toEqual([]);
      expect(report.warnings, name).toBeUndefined();
    }
  });
});
