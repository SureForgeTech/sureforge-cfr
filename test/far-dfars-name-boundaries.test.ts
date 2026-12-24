/**
 * The boundary of a supplement NAME (issue #437, round 5).
 *
 * A supplement's name is a NAME: `FAR`, `DFARS`, `GSAR`. A word in front of
 * a number that merely CONTAINS one (`X-FAR 52.204-21`) is not a
 * supplement, and the reader must not claim that it is — on the read path
 * (where a claim would be a false "unrecognized citation" about a document
 * the reader never refused) or in the scan (where it would put a defect in
 * a clean document). The two sides carry the same guard, so they cannot
 * disagree about what a name is.
 *
 * The suite also pins the table's membership (`NFS`) and the chapter facts
 * the reader's messages rest on: eCFR numbers Title 48 chapter 1 with parts
 * 1-99 and chapter 2 with parts 200-299 (live eCFR title-48 hierarchy, read
 * 2026-12-23, current as of 2026-12-22), so a mismatch message names the
 * CHAPTERS and not a part range.
 *
 * Every fixture is made up: no real clause text, no real company.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import {
  agencyRefusal,
  parseAgencyCitation,
  UNSUPPORTED_AGENCY_SUPPLEMENTS,
} from '../src/core/citations.js';
import { verifyCitationsInStore } from '../src/core/cite-check.js';
import { ServiceError } from '../src/core/errors.js';
import { CFRService } from '../src/core/service.js';
import { makeSection, openTempStore } from './helpers.js';

/**
 * The Title 48 slice the suite reads: one FAR clause, one DFARS clause and
 * a part-15 provision.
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
    makeSection({
      title: 48,
      citation: '15.101',
      chapter: 'I',
      part: '15',
      subpart: null,
      path: '/title:48/chapter:I/part:15',
      heading: 'Solicitation, award and execution.',
      text: 'A provision of FAR part 15 about solicitation and award.',
    }),
  ],
});

const service = new CFRService(temp.store, 7);

afterAll(() => {
  temp.cleanup();
});

describe('a name preceded by a word character or a hyphen is not a supplement', () => {
  it('reads no supplement on the read path', () => {
    for (const citation of ['X-FAR 52.204-21', 'G-DFARS 252.204-7012']) {
      let thrown: unknown;
      try {
        service.getSection(citation);
      } catch (error) {
        thrown = error;
      }
      expect(thrown, citation).toBeInstanceOf(ServiceError);
      const message = (thrown as ServiceError).message;
      // The pre-existing answer for a citation this reader does not hold —
      // and NOT a claim that the word names an agency supplement.
      expect(message, citation).not.toContain('agency supplement');
      expect(message, citation).not.toContain('does not resolve');
      expect(message, citation).toContain('unrecognized citation');
      // And the parser says the same thing.
      expect(parseAgencyCitation(citation), citation).toBeNull();
      expect(agencyRefusal(citation), citation).toBeNull();
    }
  });

  it('finds no citation and no refusal in the scan', () => {
    for (const form of ['X-FAR 52.204-21', 'G-DFARS 252.204-7012']) {
      const report = verifyCitationsInStore(temp.store, `Comply with ${form} of this order.`);
      expect(report.citations, form).toEqual([]);
      expect(report.warnings, form).toBeUndefined();
      expect(report.summary.total, form).toBe(0);
    }
  });

  it('exits 0 on a document that carries such a form', async () => {
    let stdout = '';
    const code = await main(
      ['cite-check', '--text', 'Comply with X-FAR 52.204-21 and G-DFARS 252.204-7012.'],
      {
        env: { CFR_INDEX_PATH: temp.indexPath, CFR_AUTO_SYNC: '0' },
        out: (chunk) => {
          stdout += chunk;
        },
        err: () => {},
      },
    );
    expect(code).toBe(0);
    expect(stdout).not.toContain('[MISMATCH]');
    expect(stdout).not.toContain('[UNSUPPORTED]');
    expect(stdout).toContain('Checked 0 citation(s)');
  });

  it('still reads every form that names a supplement', () => {
    // The guard is about the NAME's left boundary, not the form: every
    // form the reader accepted before still resolves.
    expect(parseAgencyCitation('FAR 52.204-21')?.ok).toBe(true);
    expect(parseAgencyCitation('far clause 52.204-21')?.ok).toBe(true);
    expect(parseAgencyCitation('DFARS 252.204-7012')?.ok).toBe(true);
    expect(parseAgencyCitation('48 CFR 52.204-21')).toBeNull();
    expect(parseAgencyCitation('48 C.F.R. § 52.204-21')).toBeNull();

    const report = verifyCitationsInStore(
      temp.store,
      'Offerors shall comply with FAR 52.204-21 and DFARS 252.204-7012 (MAY 2024).',
    );
    expect(report.citations.map((entry) => entry.citation)).toEqual(['52.204-21', '252.204-7012']);
    expect(report.warnings).toBeUndefined();

    const titled = verifyCitationsInStore(temp.store, 'See 48 CFR 52.204-21.');
    expect(titled.citations[0]).toMatchObject({
      raw: '48 CFR 52.204-21',
      title: 48,
      citation: '52.204-21',
      status: 'verified',
    });
    const legal = verifyCitationsInStore(temp.store, 'See 48 C.F.R. § 52.204-21.');
    expect(legal.citations[0]).toMatchObject({
      raw: '48 CFR 52.204-21',
      title: 48,
      citation: '52.204-21',
      status: 'verified',
    });
  });
});

describe('the refusal table holds NFS', () => {
  it('names NASA\u2019s acquisition supplement', () => {
    expect(UNSUPPORTED_AGENCY_SUPPLEMENTS).toContain('NFS');
  });

  it('refuses it by name, in any case', () => {
    for (const written of ['NFS 1802.101', 'nfs 1802.101']) {
      const parsed = parseAgencyCitation(written);
      // The union is discriminated on `ok`: narrow before reading the
      // refusal fields.
      if (parsed === null || parsed.ok) throw new Error(`expected a refusal: ${written}`);
      expect(parsed.reason, written).toBe('unsupported_supplement');
      expect(parsed.message, written).toContain('not a supported agency supplement');
    }
  });

  it('reports it in the scan, as an unsupported form', () => {
    const report = verifyCitationsInStore(temp.store, 'Comply with NFS 1802.101.');
    expect(report.citations).toEqual([]);
    expect(report.warnings).toHaveLength(1);
    expect(report.warnings?.[0]?.raw).toBe('NFS 1802.101');
    expect(report.warnings?.[0]?.kind).toBe('unsupported');
  });
});

describe('the mismatch message names chapters, not a part range', () => {
  it('states the two chapters and nothing about a range', () => {
    const parsed = parseAgencyCitation('FAR 252.204-7012');
    if (parsed === null || parsed.ok) throw new Error('expected a refusal');
    expect(parsed.message).toContain('chapter 1');
    expect(parsed.message).toContain('chapter 2');
    expect(parsed.message).toContain('DFARS');
    // eCFR numbers chapter 1 with parts 1-99, so a "1-199" range would be
    // a false claim in a public message.
    expect(parsed.message).not.toContain('1-199');
    expect(parsed.message).not.toContain('parts 1-');
  });

  it('answers a part in the gap with a missing lookup, not a mismatch', () => {
    // Parts 100-199 hold no parts in Title 48, so a citation there is
    // FAR-side by the rule and therefore a MISSING lookup.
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
