/**
 * The agency supplements this reader knows (issue #437, round 4).
 *
 * A supplement is a TABLE, not a rule. The reader resolves FAR and DFARS;
 * it refuses BY NAME the real acquisition regulations it does not resolve
 * (`GSAR`, `HHSAR`, …); and it says NOTHING about an ordinary word in front
 * of a number, because `PART 3.2` and `NOTE 3.2` are contract prose and a
 * reader that called them supplements would put a defect in every clean
 * document.
 *
 * This suite pins that rule on every surface:
 *
 *  - the scan refuses a name the table holds, case-insensitively, and
 *    reports the form as the text wrote it;
 *  - the scan says nothing about prose, and exits 0 on it;
 *  - the search notice names a supplement and nothing else;
 *  - a repeated form warns once;
 *  - the read path still refuses a tabled name by name;
 *  - the MCP warnings carry the kind of the refusal.
 *
 * Every fixture is made up: no real clause text, no real company.
 */
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import { formatCiteCheckReport } from '../src/commands/cite-check.js';
import { runHistoricalCommand } from '../src/commands/historical.js';
import { runRedlineCommand } from '../src/commands/redline.js';
import {
  agencyRefusal,
  parseAgencyCitation,
  UNSUPPORTED_AGENCY_SUPPLEMENTS,
} from '../src/core/citations.js';
import { verifyCitationsInStore } from '../src/core/cite-check.js';
import { ServiceError } from '../src/core/errors.js';
import { CFRService } from '../src/core/service.js';
import { buildMcpServer } from '../src/mcp/server.js';
import { createTestLogger, makeSection, openTempStore } from './helpers.js';

/**
 * The Title 48 slice the suite reads: one FAR clause and one part-15
 * provision.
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

/** The prose forms that must never be read as a supplement. */
const PROSE = [
  'PART 3.2',
  'NOTE 3.2',
  'SEE 4.1',
  'SEC 2.1',
  'ITEM 1.2',
  'CLAUSE 3.2',
  'ID 4.1',
  'PDF 1.2',
  'AS 1.2',
  'VASAR 52.212-5',
  'Section 4.1',
];

describe('the refusal table is the rule', () => {
  it('names only real supplements, and holds GSAR', () => {
    expect(UNSUPPORTED_AGENCY_SUPPLEMENTS).toContain('GSAR');
    // No name may be a word a contract uses in front of a number: those are
    // prose, and a reader that refused them would fail every clean
    // document.
    for (const prose of ['PART', 'NOTE', 'SEE', 'SEC', 'ITEM', 'CLAUSE', 'SECTION', 'AS', 'ID']) {
      expect(UNSUPPORTED_AGENCY_SUPPLEMENTS).not.toContain(prose);
    }
  });

  it('refuses every name in it, by name, in any case', () => {
    for (const name of UNSUPPORTED_AGENCY_SUPPLEMENTS) {
      for (const written of [name, name.toLowerCase()]) {
        const parsed = parseAgencyCitation(`${written} 52.212-5`);
        // The union is discriminated on `ok`: narrow before reading the
        // refusal fields.
        if (parsed === null || parsed.ok) throw new Error(`expected a refusal: ${written}`);
        expect(parsed.reason, written).toBe('unsupported_supplement');
        expect(parsed.message, written).toContain('not a supported agency supplement');
      }
    }
  });

  it('leaves FAR and DFARS supported', () => {
    expect(parseAgencyCitation('FAR 52.204-21')?.ok).toBe(true);
    expect(parseAgencyCitation('DFARS 252.204-7012')?.ok).toBe(true);
  });

  it('makes no claim about an ordinary word in front of a number', () => {
    for (const prose of PROSE) {
      expect(parseAgencyCitation(prose), prose).toBeNull();
      expect(agencyRefusal(prose), prose).toBeNull();
    }
  });
});

describe('the scan says nothing about ordinary prose (NEW-1)', () => {
  it('finds no citation and no refusal in clean contract prose', () => {
    for (const prose of PROSE) {
      const report = verifyCitationsInStore(temp.store, `Comply with ${prose} of this order.`);
      expect(report.citations, prose).toEqual([]);
      expect(report.warnings, prose).toBeUndefined();
      expect(report.summary.total, prose).toBe(0);
    }
  });

  it('exits 0 on a clean document', async () => {
    let stdout = '';
    const code = await main(
      ['cite-check', '--text', 'PART 3.2 and NOTE 3.2 and SEE 4.1 apply to this order.'],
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
});

describe('the search notice names a supplement and nothing else (NEW-2)', () => {
  it('says nothing about a query that is not a supplement', () => {
    for (const query of ['Section 4.1', 'NOTE 3.2', 'PART 3.2', 'See 4.1']) {
      const result = service.search({ query });
      expect(result.notice ?? '', query).not.toContain('agency supplement');
      expect(result.notice ?? '', query).not.toContain('does not resolve');
    }
  });

  it('still reports a name the table holds', () => {
    const result = service.search({ query: 'GSAR 52.212-5' });
    expect(result.notice ?? '').toContain('not a supported agency supplement');
    expect(result.notice ?? '').toContain('GSAR');
  });
});

describe('the scan refuses a tabled name in any case (NEW-3)', () => {
  it('warns with the form as the text wrote it', () => {
    for (const written of ['GSAR 52.212-5', 'gsar 52.212-5', 'Gsar 52.212-5']) {
      const report = verifyCitationsInStore(temp.store, `Comply with ${written}.`);
      expect(report.citations, written).toEqual([]);
      expect(report.warnings, written).toHaveLength(1);
      expect(report.warnings?.[0]?.raw, written).toBe(written);
      expect(report.warnings?.[0]?.message, written).toContain('not a supported agency supplement');
      expect(report.warnings?.[0]?.kind, written).toBe('unsupported');
    }
  });

  it('refuses a part form too', () => {
    const report = verifyCitationsInStore(temp.store, 'Comply with GSAR Part 52.');
    expect(report.citations).toEqual([]);
    expect(report.warnings).toHaveLength(1);
    expect(report.warnings?.[0]?.raw).toBe('GSAR Part 52');
  });

  it('does not read the § inside a refused form as a citation of its own', () => {
    // The refused form covers its own span: a `§` inside it is part of
    // the form, exactly as a `§` inside a FAR form is.
    const report = verifyCitationsInStore(temp.store, 'Comply with GSAR § 52.212-5.');
    expect(report.citations).toEqual([]);
    expect(report.warnings).toHaveLength(1);
    expect(report.warnings?.[0]?.raw).toBe('GSAR § 52.212-5');
  });

  it('does not report a sliced name', () => {
    // `G-SAR` is not a supplement name: the name must not be preceded by a
    // word character or a hyphen, so the scan cannot report `SAR 52.212-5`
    // — a form the document never wrote.
    const report = verifyCitationsInStore(temp.store, 'Comply with G-SAR 52.212-5.');
    expect(report.citations).toEqual([]);
    expect(report.warnings).toBeUndefined();
  });

  it('labels the two refusals differently in the terminal report', () => {
    const unsupported = formatCiteCheckReport(
      verifyCitationsInStore(temp.store, 'Comply with GSAR 52.212-5.'),
    );
    expect(unsupported).toContain('[UNSUPPORTED] GSAR 52.212-5');
    const mismatch = formatCiteCheckReport(
      verifyCitationsInStore(temp.store, 'Comply with FAR 252.204-7012.'),
    );
    expect(mismatch).toContain('[MISMATCH] FAR 252.204-7012');
  });
});

describe('a repeated form warns once (NEW-4)', () => {
  it('reports one warning per form, whatever producer found it', () => {
    const report = verifyCitationsInStore(
      temp.store,
      'FAR 252.204-7012 and FAR 252.204-7012 and GSAR 52.212-5 and GSAR 52.212-5.',
    );
    expect(report.warnings).toHaveLength(2);
    expect(report.warnings?.map((warning) => warning.raw)).toEqual([
      'FAR 252.204-7012',
      'GSAR 52.212-5',
    ]);
    expect(report.warnings?.map((warning) => warning.kind)).toEqual(['mismatch', 'unsupported']);
  });

  it('keeps the summary shape unchanged', () => {
    const report = verifyCitationsInStore(temp.store, 'Comply with GSAR 52.212-5.');
    expect(report.summary).toEqual({
      total: 0,
      verified: 0,
      missing: 0,
      unindexedTitle: 0,
      ambiguous: 0,
      truncated: false,
    });
  });
});

describe('the read path still refuses a tabled name', () => {
  it('refuses it by name', () => {
    let thrown: unknown;
    try {
      service.getSection('GSAR 52.212-5');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ServiceError);
    expect((thrown as ServiceError).message).toContain('not a supported agency supplement');
    expect((thrown as ServiceError).message).toContain('FAR');
    expect((thrown as ServiceError).message).toContain('DFARS');
  });

  it('refuses it in any case', () => {
    let thrown: unknown;
    try {
      service.getSection('gsar 52.212-5');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ServiceError);
    expect((thrown as ServiceError).message).toContain('not a supported agency supplement');
  });

  it('says nothing about ordinary prose: it is not a citation', () => {
    let thrown: unknown;
    try {
      service.getSection('Section 4.1');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ServiceError);
    const message = (thrown as ServiceError).message;
    // The pre-existing answer for a citation this reader does not hold —
    // and NOT a claim that the word names an agency supplement.
    expect(message).not.toContain('agency supplement');
    expect(message).toContain('unrecognized citation');
  });

  it('reports the refusal in the point-in-time commands', async () => {
    await expect(
      runHistoricalCommand(createTestLogger(), '2024-03-10', 'GSAR 52.212-5'),
    ).rejects.toThrow(/not a supported agency supplement/);
    await expect(
      runRedlineCommand(createTestLogger(), '2024-03-10', '2024-06-10', 'GSAR 52.212-5'),
    ).rejects.toThrow(/not a supported agency supplement/);
  });
});

describe('the MCP warning carries the kind of the refusal', () => {
  it('carries it in both channels', async () => {
    const server = buildMcpServer(new CFRService(temp.store, 7), createTestLogger());
    const client = new Client({ name: 'known-supplements-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const refused = (await client.callTool({
        name: 'verify_citations',
        arguments: { text: 'Comply with GSAR 52.212-5.' },
      })) as { structuredContent?: Record<string, unknown>; content: Array<{ text?: string }> };
      const warnings = refused.structuredContent?.['warnings'] as Array<Record<string, unknown>>;
      expect(warnings).toHaveLength(1);
      expect(warnings[0]?.['raw']).toBe('GSAR 52.212-5');
      expect(warnings[0]?.['kind']).toBe('unsupported');
      // Both channels carry the same information.
      expect(refused.content[0]?.text).toContain('GSAR 52.212-5');
      expect(refused.content[0]?.text).toContain('warnings:');
      expect(refused.content[0]?.text).toContain('unsupported');

      const mismatch = (await client.callTool({
        name: 'verify_citations',
        arguments: { text: 'Comply with FAR 252.204-7012.' },
      })) as { structuredContent?: Record<string, unknown> };
      const mismatches = mismatch.structuredContent?.['warnings'] as Array<Record<string, unknown>>;
      expect(mismatches[0]?.['kind']).toBe('mismatch');

      const prose = (await client.callTool({
        name: 'verify_citations',
        arguments: { text: 'PART 3.2 and NOTE 3.2 apply to this order.' },
      })) as { structuredContent?: Record<string, unknown> };
      expect(prose.structuredContent?.['warnings']).toBeUndefined();
    } finally {
      await client.close();
      await server.close();
    }
  });
});
