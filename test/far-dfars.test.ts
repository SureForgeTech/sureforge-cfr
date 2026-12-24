/**
 * FAR and DFARS citations (issue #437): the forms contractors write.
 *
 * Contractors do not write `48 CFR 52.204-21`; they write `FAR
 * 52.204-21` and `DFARS 252.204-7012`, because that is how a solicitation
 * or a contract clause cites them. This suite pins the reader that accepts
 * those forms — the parser, the text scan, the read path and every surface
 * that carries a citation.
 *
 * The rules it pins:
 *
 *  - a supplement is a TABLE, not a rule: FAR is Title 48 chapter 1 (parts
 *    1-199) and DFARS is Title 48 chapter 2 (parts 200-299), and any other
 *    name is refused by name;
 *  - the cited PART decides the chapter, so a prefix that disagrees with
 *    the part it cites is REPORTED, never corrected and never resolved;
 *  - a part is a SCOPE, not a provision: the index stores sections, so a
 *    part read answers with the part it named.
 *
 * Every fixture is made up: no real clause text, no real company.
 */
import type { AddressInfo } from 'node:net';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import { formatCiteCheckReport } from '../src/commands/cite-check.js';
import {
  normalizeCitation,
  normalizeTitledCitation,
  parseAgencyCitation,
} from '../src/core/citations.js';
import { extractAllCitations, verifyCitationsInStore } from '../src/core/cite-check.js';
import type { EcfrApi } from '../src/core/ecfr.js';
import { ServiceError } from '../src/core/errors.js';
import { historicalSection } from '../src/core/historical.js';
import { redlineSection } from '../src/core/redline.js';
import { CFRService } from '../src/core/service.js';
import { buildMcpServer } from '../src/mcp/server.js';
import { createHttpServer } from '../src/titan/http-server.js';
import { createTestLogger, makeSection, openTempStore } from './helpers.js';

const ISSUE_DATE = '2026-04-01';

/**
 * The Title 48 slice the suite reads: one FAR clause, one DFARS clause,
 * one more of each, and a part-15 provision.
 */
const temp = openTempStore({
  issueDate: ISSUE_DATE,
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
      citation: '52.212-5',
      chapter: 'I',
      part: '52',
      subpart: null,
      path: '/title:48/chapter:I/part:52',
      heading: 'Evaluation of the cost of a bid or proposal.',
      text: 'The cost data of a FAR proposal is evaluated by the source selection.',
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
      citation: '252.204-7021',
      chapter: 'II',
      part: '252',
      subpart: null,
      path: '/title:48/chapter:II/part:252',
      heading: 'Basic safeguarding of covered defense information and cyber incident reporting.',
      text: 'Another DFARS clause about covered defense information.',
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

/**
 * The refusal an agency citation that does not resolve carries.
 *
 * The helper THROWS when the citation resolved: a test that asked for a
 * refusal must not read a refusal out of a result that carries none.
 */
function refusal(input: string): { readonly reason: string; readonly message: string } {
  const result = parseAgencyCitation(input);
  if (result === null) throw new Error(`expected an agency citation: ${input}`);
  if (result.ok) throw new Error(`expected a refusal: ${input}`);
  return { reason: result.reason, message: result.message };
}

describe('the agency-supplement parser', () => {
  it('reads the forms contractors write', () => {
    expect(normalizeTitledCitation('FAR 52.204-21')).toEqual({
      kind: 'section',
      citation: '52.204-21',
      title: 48,
    });
    expect(normalizeTitledCitation('FAR clause 52.204-21')).toEqual({
      kind: 'section',
      citation: '52.204-21',
      title: 48,
    });
    expect(normalizeTitledCitation('DFARS 252.204-7012')).toEqual({
      kind: 'section',
      citation: '252.204-7012',
      title: 48,
    });
    expect(normalizeTitledCitation('DFARS clause 252.204-7021')).toEqual({
      kind: 'section',
      citation: '252.204-7021',
      title: 48,
    });
  });

  it('reads a part as a part, not as a section', () => {
    expect(normalizeTitledCitation('FAR Part 15')).toEqual({
      kind: 'part',
      citation: '15',
      title: 48,
    });
    expect(normalizeTitledCitation('DFARS Part 252')).toEqual({
      kind: 'part',
      citation: '252',
      title: 48,
    });
  });

  it('normalizes the way the other parsers do: case, whitespace, § and a trailing period', () => {
    expect(normalizeTitledCitation('far 52.204-21')).toEqual({
      kind: 'section',
      citation: '52.204-21',
      title: 48,
    });
    expect(normalizeTitledCitation('FAR   52.204-21')).toEqual({
      kind: 'section',
      citation: '52.204-21',
      title: 48,
    });
    expect(normalizeTitledCitation('FAR § 52.204-21')).toEqual({
      kind: 'section',
      citation: '52.204-21',
      title: 48,
    });
    expect(normalizeTitledCitation('FAR 52.204-21.')).toEqual({
      kind: 'section',
      citation: '52.204-21',
      title: 48,
    });
    expect(normalizeTitledCitation('  FAR Clause 52.204-21  ')).toEqual({
      kind: 'section',
      citation: '52.204-21',
      title: 48,
    });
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

  it('reports a part outside every supported chapter', () => {
    // Part 9999 is in neither FAR's nor DFARS' chapter, so there is no
    // other chapter to point at — the refusal says so.
    const outside = refusal('FAR Part 9999');
    expect(outside.reason).toBe('chapter_mismatch');
    expect(outside.message).toContain('neither supported chapter');
  });

  it('refuses a supplement it does not support, naming the ones it does', () => {
    const gsr = refusal('GSAR 52.212-5');
    expect(gsr.reason).toBe('unsupported_supplement');
    expect(gsr.message).toContain('FAR');
    expect(gsr.message).toContain('DFARS');
    expect(gsr.message).not.toContain('unrecognized');
  });

  it('refuses a body that is neither a section nor a part', () => {
    expect(parseAgencyCitation('FAR Part abc')).toBeNull();
    expect(parseAgencyCitation('FAR Appendix A to Part 52')).toBeNull();
  });

  it('refuses an over-long input', () => {
    expect(parseAgencyCitation(`FAR ${'9'.repeat(200)}`)).toBeNull();
    expect(parseAgencyCitation('')).toBeNull();
  });

  it('leaves the free-form names the store resolves alone', () => {
    // These are stored free-form citations: the agency pattern needs a
    // PREFIX and a dotted section body, so it must not capture them.
    expect(parseAgencyCitation('Appendix A to Part 4')).toBeNull();
    expect(parseAgencyCitation('Supplement I to Part 226')).toBeNull();
    expect(parseAgencyCitation('SFAR No. 97')).toBeNull();
    expect(parseAgencyCitation('4.125 (part 4)')).toBeNull();
    expect(normalizeTitledCitation('Appendix A to Part 4')).toBeNull();
    expect(normalizeTitledCitation('SFAR No. 97')).toBeNull();
  });

  it('leaves the Title-38 parser exactly as it was', () => {
    expect(normalizeCitation('38 CFR 4.125')).toEqual({ kind: 'section', citation: '4.125' });
    expect(normalizeCitation('Appendix A to Part 4')).toEqual({
      kind: 'appendix',
      citation: 'Appendix A to Part 4',
    });
    // The Title-38 reader does not read a supplement's name: that is the
    // multi-title reader's counterpart.
    expect(normalizeCitation('FAR 52.204-21')).toBeNull();
  });
});

describe('the agency-supplement scan', () => {
  it("finds the forms in the issue's own sentence", () => {
    const { items, warnings } = extractAllCitations(
      'Offerors shall comply with FAR 52.204-21 and DFARS 252.204-7012 (MAY 2024).',
    );
    expect(warnings).toEqual([]);
    expect(items).toEqual([
      { raw: 'FAR 52.204-21', title: 48, citation: '52.204-21' },
      { raw: 'DFARS 252.204-7012', title: 48, citation: '252.204-7012' },
    ]);
  });

  it('finds a list whose prefix is written once', () => {
    const { items } = extractAllCitations('Comply with FAR 52.204-21, 52.212-5 and 15.101.');
    expect(items).toEqual([
      { raw: 'FAR 52.204-21', title: 48, citation: '52.204-21' },
      { raw: 'FAR 52.212-5', title: 48, citation: '52.212-5' },
    ]);
  });

  it('finds a list whose prefix is repeated', () => {
    const { items } = extractAllCitations('Comply with FAR 52.204-21, FAR 52.212-5.');
    expect(items).toEqual([
      { raw: 'FAR 52.204-21', title: 48, citation: '52.204-21' },
      { raw: 'FAR 52.212-5', title: 48, citation: '52.212-5' },
    ]);
  });

  it('finds the forms mixed with the other citation shapes', () => {
    const { items } = extractAllCitations(
      'See 38 CFR 4.130, § 4.125 and FAR 52.204-21 in the same sentence.',
    );
    expect(items.map((item) => item.citation)).toEqual(['4.130', '4.125', '52.204-21']);
    expect(
      items.every((item) => item.title === 48 || item.title === 38 || item.title === null),
    ).toBe(true);
  });

  it('counts a § after the prefix once, not twice', () => {
    // The bare `§ X.Y` scan must skip what the agency scan already took.
    const { items } = extractAllCitations('Comply with FAR § 52.204-21.');
    expect(items).toEqual([{ raw: 'FAR 52.204-21', title: 48, citation: '52.204-21' }]);
  });

  it('finds the part forms', () => {
    const { items } = extractAllCitations('Read FAR Part 15 and DFARS Part 252.');
    expect(items).toEqual([
      { raw: 'FAR Part 15', title: 48, citation: '15', kind: 'part' },
      { raw: 'DFARS Part 252', title: 48, citation: '252', kind: 'part' },
    ]);
    const plural = extractAllCitations('Read FAR Parts 15, 16.');
    expect(plural.items).toEqual([
      { raw: 'FAR Part 15', title: 48, citation: '15', kind: 'part' },
      { raw: 'FAR Part 16', title: 48, citation: '16', kind: 'part' },
    ]);
  });

  it('reports a mismatched form instead of verifying it', () => {
    const { items, warnings } = extractAllCitations('Comply with FAR 252.204-7012.');
    // Never verified, never corrected to the DFARS form.
    expect(items).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.raw).toBe('FAR 252.204-7012');
    expect(warnings[0]?.message).toContain('chapter 2');
  });

  it('reports a mismatched PART form instead of verifying it', () => {
    const { items, warnings } = extractAllCitations('Read FAR Part 252.');
    expect(items).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.raw).toBe('FAR Part 252');
    expect(warnings[0]?.message).toContain('chapter 2');
  });

  it('reports a part the index does not hold as missing', () => {
    const report = verifyCitationsInStore(temp.store, 'Read FAR Part 99.');
    expect(report.citations[0]).toMatchObject({
      raw: 'FAR Part 99',
      title: 48,
      citation: '99',
      status: 'missing',
      sourceUrl: null,
    });
  });

  it('reports a part in a title the index does not hold as unindexed', () => {
    // The default fixture store holds Title 38 only, so Title 48 is not an
    // indexed title here.
    const onlyTitle38 = openTempStore();
    try {
      const report = verifyCitationsInStore(onlyTitle38.store, 'Read FAR Part 15.');
      expect(report.citations[0]).toMatchObject({
        raw: 'FAR Part 15',
        title: 48,
        citation: '15',
        status: 'unindexed_title',
        sourceUrl: null,
      });
    } finally {
      onlyTitle38.cleanup();
    }
  });

  it('does not extract a supplement it does not support', () => {
    const { items, warnings } = extractAllCitations('Comply with GSAR 52.212-5.');
    expect(items).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('verifies the agency forms against the index', () => {
    const report = verifyCitationsInStore(
      temp.store,
      'Offerors shall comply with FAR 52.204-21 and DFARS 252.204-7012 (MAY 2024).',
    );
    expect(report.summary).toEqual({
      total: 2,
      verified: 2,
      missing: 0,
      unindexedTitle: 0,
      ambiguous: 0,
      truncated: false,
    });
    expect(report.citations[0]).toMatchObject({
      raw: 'FAR 52.204-21',
      title: 48,
      citation: '52.204-21',
      status: 'verified',
      sourceUrl: 'https://www.ecfr.gov/current/title-48/section-52.204-21',
    });
    expect(report.citations[1]).toMatchObject({
      raw: 'DFARS 252.204-7012',
      title: 48,
      citation: '252.204-7012',
      status: 'verified',
    });
    // A report with no refusal carries no `warnings` key at all.
    expect(report.warnings).toBeUndefined();
  });

  it('reports a mismatch as a warning, beside the citations it did check', () => {
    const report = verifyCitationsInStore(
      temp.store,
      'Comply with FAR 52.204-21 and FAR 252.204-7012.',
    );
    expect(report.summary.total).toBe(1);
    expect(report.citations[0]).toMatchObject({ raw: 'FAR 52.204-21', status: 'verified' });
    expect(report.warnings).toHaveLength(1);
    expect(report.warnings?.[0]?.raw).toBe('FAR 252.204-7012');
    expect(report.warnings?.[0]?.message).toContain('does not resolve');
  });

  it("verifies a part against the index's parts, with a part permalink", () => {
    const report = verifyCitationsInStore(temp.store, 'Read FAR Part 15.');
    expect(report.citations[0]).toMatchObject({
      raw: 'FAR Part 15',
      title: 48,
      citation: '15',
      status: 'verified',
      sourceUrl: 'https://www.ecfr.gov/current/title-48/part-15',
    });
    // Never a section-shaped URL for a part.
    expect(report.citations[0]?.sourceUrl).not.toContain('section-');
    expect(report.citations[0]?.sourceUrlAtIndexDate).toContain(
      `/on/${ISSUE_DATE}/title-48/part-15`,
    );
  });

  it('renders a refusal in the terminal report', () => {
    const report = verifyCitationsInStore(temp.store, 'Comply with FAR 252.204-7012.');
    const formatted = formatCiteCheckReport(report);
    expect(formatted).toContain('[MISMATCH] FAR 252.204-7012');
    expect(formatted).toContain('chapter 2');
  });
});

describe('the read path', () => {
  it('reads a FAR clause end to end', () => {
    const section = service.getSection('FAR 52.204-21');
    expect(section.title).toBe(48);
    expect(section.citation).toBe('52.204-21');
    expect(section.part).toBe('52');
    expect(section.text).toContain('FAR clause');
    expect(section.sourceUrl).toBe('https://www.ecfr.gov/current/title-48/section-52.204-21');
    expect(section.sourceUrlAtIndexDate).toContain(`/on/${ISSUE_DATE}/title-48/section-52.204-21`);
  });

  it('reads a DFARS clause end to end', () => {
    const section = service.getSection('DFARS clause 252.204-7012');
    expect(section.title).toBe(48);
    expect(section.citation).toBe('252.204-7012');
    expect(section.part).toBe('252');
  });

  it('reports a mismatched prefix instead of resolving it', () => {
    let thrown: unknown;
    try {
      service.getSection('FAR 252.204-7012');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ServiceError);
    expect((thrown as ServiceError).code).toBe('invalid_input');
    expect((thrown as ServiceError).message).toContain('chapter 2');
    expect((thrown as ServiceError).message).not.toContain('unrecognized citation');
  });

  it('refuses a supplement it does not support, by name', () => {
    let thrown: unknown;
    try {
      service.getSection('GSAR 52.212-5');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ServiceError);
    expect((thrown as ServiceError).code).toBe('invalid_input');
    expect((thrown as ServiceError).message).toContain('FAR');
    expect((thrown as ServiceError).message).toContain('DFARS');
  });

  it('answers a part read with the part it named, not with garbage', () => {
    let thrown: unknown;
    try {
      service.getSection('FAR Part 15');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ServiceError);
    const message = (thrown as ServiceError).message;
    expect(message).toContain('Title 48 part 15');
    expect(message).not.toContain('unrecognized citation');
  });

  it('says so when the index does not hold the part', () => {
    const onlyTitle38 = openTempStore();
    try {
      const reader = new CFRService(onlyTitle38.store, 7);
      let thrown: unknown;
      try {
        reader.getSection('FAR Part 15');
      } catch (error) {
        thrown = error;
      }
      expect((thrown as ServiceError).message).toContain('does not hold that part');
    } finally {
      onlyTitle38.cleanup();
    }
  });

  it('keeps the title-conflict rule for a supplement citation', () => {
    expect(() => service.getSection('FAR 52.204-21', 38)).toThrow(
      /names Title 48.*asked for Title 38/,
    );
  });

  it('scopes a part query to that part of that title', () => {
    const result = service.search({ query: 'FAR Part 15' });
    expect(result.total).toBe(1);
    expect(result.hits.map((hit) => `${hit.title}:${hit.citation}`)).toEqual(['48:15.101']);
    expect(result.hits[0]?.part).toBe('15');
  });

  it("lets an explicit scope win over the citation's own", () => {
    const result = service.search({ query: 'FAR Part 15', title: 38 });
    expect(result.hits).toEqual([]);
    expect(result.notice).toContain('The citation names Title 48');
  });

  it("runs a part query in the part's own title even when every title was asked for", () => {
    // A part number names a part of ONE title: searching every title for
    // "part 15" would blend Title 38's part 15 with Title 48's.
    const result = service.search({ query: 'FAR Part 15', title: 'all' });
    expect(result.hits.map((hit) => `${hit.title}:${hit.citation}`)).toEqual(['48:15.101']);
  });

  it('lets an explicit part win over the cited part, and says so', () => {
    const result = service.search({ query: 'FAR Part 15', part: '52' });
    expect(result.hits.map((hit) => hit.citation)).toEqual(['52.204-21', '52.212-5']);
    expect(result.notice).toContain('The citation names part 15');
  });

  it('says nothing when the explicit part IS the cited part', () => {
    const result = service.search({ query: 'FAR Part 15', part: '15' });
    expect(result.hits.map((hit) => hit.citation)).toEqual(['15.101']);
    expect(result.notice ?? '').not.toContain('The citation names part');
  });

  it('honours the kind filter inside a part', () => {
    const result = service.search({ query: 'FAR Part 15', kind: 'appendix' });
    expect(result.hits).toEqual([]);
    expect(result.total).toBe(0);
  });

  it('pins a FAR clause when the query is the citation', () => {
    const result = service.search({ query: 'FAR 52.204-21' });
    expect(result.hits[0]).toMatchObject({
      citation: '52.204-21',
      title: 48,
      direct: true,
    });
  });

  it('falls through to keyword search for a mismatched query instead of throwing', () => {
    const result = service.search({ query: 'FAR 252.204-7012' });
    expect(result.query).toBe('FAR 252.204-7012');
    expect(result.hits.every((hit) => hit.direct === false)).toBe(true);
  });
});

describe('the point-in-time and redline reads', () => {
  /** An eCFR stub that must never be reached: the part is refused first. */
  const unusedEcfr = {
    getFullTitleXml: async () => {
      throw new Error('the part must be refused before any fetch');
    },
  } as unknown as EcfrApi;

  it('refuses a part on the point-in-time read', async () => {
    const deps = { ecfr: unusedEcfr, logger: createTestLogger() };
    await expect(historicalSection(deps, '2024-03-10', 'FAR Part 15')).rejects.toThrow(
      /part 15 is not a provision/,
    );
  });

  it('refuses a part on the redline', async () => {
    const deps = { ecfr: unusedEcfr, logger: createTestLogger() };
    await expect(redlineSection(deps, '2024-03-10', '2024-06-10', 'FAR Part 15')).rejects.toThrow(
      /part 15 is not a provision/,
    );
  });
});

describe('the surfaces', () => {
  it('reads a FAR clause from the command line', async () => {
    let stdout = '';
    const code = await main(['get', 'FAR 52.204-21'], {
      env: { CFR_INDEX_PATH: temp.indexPath, CFR_AUTO_SYNC: '0' },
      out: (chunk) => {
        stdout += chunk;
      },
      err: () => {},
    });
    expect(code).toBe(0);
    expect(stdout).toContain('52.204-21');
    expect(stdout).toContain('48 CFR § 52.204-21');
  });

  it('scopes a part query from the command line', async () => {
    let stdout = '';
    const code = await main(['search', 'FAR Part 15', '--json'], {
      env: { CFR_INDEX_PATH: temp.indexPath, CFR_AUTO_SYNC: '0' },
      out: (chunk) => {
        stdout += chunk;
      },
      err: () => {},
    });
    expect(code).toBe(0);
    const payload = JSON.parse(stdout) as {
      hits: Array<{ title: number; citation: string; part: string | null }>;
    };
    expect(payload.hits.map((hit) => `${hit.title}:${hit.citation}`)).toEqual(['48:15.101']);
    expect(payload.hits[0]?.part).toBe('15');
  });

  it('scans a contractor sentence from the command line', async () => {
    let stdout = '';
    const code = await main(
      [
        'cite-check',
        '--text',
        'Offerors shall comply with FAR 52.204-21 and DFARS 252.204-7012 (MAY 2024).',
      ],
      {
        env: { CFR_INDEX_PATH: temp.indexPath, CFR_AUTO_SYNC: '0' },
        out: (chunk) => {
          stdout += chunk;
        },
        err: () => {},
      },
    );
    expect(code).toBe(0);
    expect(stdout).toContain('[OK] 48 CFR 52.204-21');
    expect(stdout).toContain('[OK] 48 CFR 252.204-7012');
  });

  it('fails the command line scan on a mismatched form', async () => {
    let stdout = '';
    const code = await main(['cite-check', '--text', 'Comply with FAR 252.204-7012.'], {
      env: { CFR_INDEX_PATH: temp.indexPath, CFR_AUTO_SYNC: '0' },
      out: (chunk) => {
        stdout += chunk;
      },
      err: () => {},
    });
    expect(code).toBe(1);
    expect(stdout).toContain('[MISMATCH] FAR 252.204-7012');
  });

  it('serves the section route the web page calls', async () => {
    const server = createHttpServer(new CFRService(temp.store, 7), createTestLogger());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${address.port}`;
    try {
      // The exact route the browser page fetches: the citation is
      // URL-encoded and nothing else.
      const section = await fetch(`${base}/api/v1/sections/${encodeURIComponent('FAR 52.204-21')}`);
      expect(section.status).toBe(200);
      const body = (await section.json()) as Record<string, unknown>;
      expect(body['title']).toBe(48);
      expect(body['citation']).toBe('52.204-21');

      const search = await fetch(`${base}/api/v1/search?q=${encodeURIComponent('FAR 52.204-21')}`);
      expect(search.status).toBe(200);
      const hits = ((await search.json()) as { hits: Array<Record<string, unknown>> }).hits;
      expect(hits[0]).toMatchObject({ citation: '52.204-21', title: 48, direct: true });

      const refused = await fetch(
        `${base}/api/v1/sections/${encodeURIComponent('FAR 252.204-7012')}`,
      );
      expect(refused.status).toBe(400);
      expect(((await refused.json()) as { message: string }).message).toContain('chapter 2');
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  });

  it('serves the MCP tools', async () => {
    const server = buildMcpServer(new CFRService(temp.store, 7), createTestLogger());
    const client = new Client({ name: 'far-dfars-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const read = (await client.callTool({
        name: 'get_section',
        arguments: { citation: 'FAR 52.204-21' },
      })) as { structuredContent?: Record<string, unknown>; isError?: boolean };
      expect(read.isError).toBeFalsy();
      expect(read.structuredContent?.['title']).toBe(48);
      expect(read.structuredContent?.['citation']).toBe('52.204-21');

      const batch = (await client.callTool({
        name: 'get_sections',
        arguments: { citations: ['FAR 52.204-21', 'DFARS clause 252.204-7012'] },
      })) as { structuredContent?: Record<string, unknown> };
      const results = batch.structuredContent?.['results'] as Array<Record<string, unknown>>;
      expect(results).toHaveLength(2);
      expect(results[0]?.['ok']).toBe(true);
      expect((results[0]?.['section'] as Record<string, unknown>)['title']).toBe(48);
      expect((results[1]?.['section'] as Record<string, unknown>)['citation']).toBe('252.204-7012');

      const verified = (await client.callTool({
        name: 'verify_citations',
        arguments: { text: 'Offerors shall comply with FAR 52.204-21 and DFARS 252.204-7012.' },
      })) as { structuredContent?: Record<string, unknown>; content: Array<{ text?: string }> };
      const citations = verified.structuredContent?.['citations'] as Array<Record<string, unknown>>;
      expect(citations.map((entry) => entry['citation'])).toEqual(['52.204-21', '252.204-7012']);
      expect(verified.structuredContent?.['warnings']).toBeUndefined();

      const refused = (await client.callTool({
        name: 'verify_citations',
        arguments: { text: 'Comply with FAR 252.204-7012.' },
      })) as { structuredContent?: Record<string, unknown>; content: Array<{ text?: string }> };
      const warnings = refused.structuredContent?.['warnings'] as Array<Record<string, unknown>>;
      expect(warnings).toHaveLength(1);
      expect(warnings[0]?.['raw']).toBe('FAR 252.204-7012');
      // Both channels carry the same information.
      expect(refused.content[0]?.text).toContain('FAR 252.204-7012');
      expect(refused.content[0]?.text).toContain('warnings:');

      const search = (await client.callTool({
        name: 'search_regulations',
        arguments: { query: 'FAR 52.204-21' },
      })) as { structuredContent?: Record<string, unknown> };
      const hits = search.structuredContent?.['hits'] as Array<Record<string, unknown>>;
      expect(hits[0]).toMatchObject({ citation: '52.204-21', title: 48, direct: true });
    } finally {
      await client.close();
      await server.close();
    }
  });
});
