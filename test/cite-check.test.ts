import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  extractAllCitations,
  MAX_CITE_CHECK_CHARS,
  verifyCitationsInStore,
} from '../src/core/cite-check.js';
import { formatCiteCheckReport } from '../src/commands/cite-check.js';
import { main, parseArgs } from '../src/cli.js';
import { makeSection, openTempStore } from './helpers.js';

const temp = openTempStore({
  issueDate: '2026-01-15',
  sections: [
    makeSection({
      title: 38,
      part: '3',
      citation: '3.303',
      heading: 'Principles relating to service connection.',
      text: 'Service connection connotes many factors.',
    }),
    makeSection({
      title: 38,
      part: '4',
      citation: '4.130',
      heading: 'Schedule of ratings—Mental disorders.',
      text: 'General rating formula for mental disorders.',
    }),
    makeSection({
      title: 12,
      part: '1',
      citation: '1.1',
      heading: 'Authority, purpose, scope.',
      text: 'Title 12 section 1.1.',
    }),
    makeSection({
      title: 38,
      part: '1',
      citation: '1.1',
      heading: 'General provisions.',
      text: 'Title 38 section 1.1.',
    }),
    makeSection({
      title: 48,
      part: '4',
      citation: '4.1 (part 4)',
      heading: 'Part 4 version.',
      text: 'Part 4.',
    }),
    makeSection({
      title: 48,
      part: '5',
      citation: '4.1 (part 5)',
      heading: 'Part 5 version.',
      text: 'Part 5.',
    }),
  ],
});

afterAll(() => temp.cleanup());

describe('extractAllCitations', () => {
  it('extracts explicit and bare citations without double-counting N CFR § X.Y', () => {
    const { items, truncated } = extractAllCitations(
      'Under 38 CFR §§ 3.303, 99.999 and §§ 4.130, 3.303, plus 28 CFR 16.3, 99 CFR § 3.303, and 38 CFR 3.303.',
    );
    expect(truncated).toBe(false);
    expect(items).toEqual([
      { raw: '38 CFR 3.303', title: 38, citation: '3.303' },
      { raw: '38 CFR 99.999', title: 38, citation: '99.999' },
      { raw: '§ 4.130', title: null, citation: '4.130' },
      { raw: '§ 3.303', title: null, citation: '3.303' },
      { raw: '28 CFR 16.3', title: 28, citation: '16.3' },
    ]);
  });
});

describe('verifyCitationsInStore', () => {
  it('classifies verified, missing, unindexed_title, and ambiguous citations', () => {
    const report = verifyCitationsInStore(
      temp.store,
      'See 38 CFR 3.303, 38 CFR 99.999, 28 CFR 16.3, 48 CFR 4.1, § 4.130, and § 1.1.',
    );
    expect(report.summary).toEqual({
      total: 6,
      verified: 2,
      missing: 1,
      unindexedTitle: 1,
      ambiguous: 2,
      truncated: false,
    });
    expect(report.citations[0]).toMatchObject({
      status: 'verified',
      title: 38,
      citation: '3.303',
      heading: 'Principles relating to service connection.',
      issueDate: '2026-01-15',
    });
    expect(report.citations[1]).toMatchObject({ status: 'missing', title: 38, citation: '99.999' });
    expect(report.citations[2]).toMatchObject({
      status: 'unindexed_title',
      title: 28,
      citation: '16.3',
    });
    expect(report.citations[3]).toMatchObject({
      status: 'ambiguous',
      title: 48,
      citation: '4.1',
      candidates: ['48 CFR 4.1 (part 4)', '48 CFR 4.1 (part 5)'],
    });
    expect(report.citations[4]).toMatchObject({
      status: 'verified',
      title: 38,
      citation: '4.130',
    });
    expect(report.citations[5]).toMatchObject({
      status: 'ambiguous',
      title: null,
      citation: '1.1',
      candidates: ['12 CFR 1.1', '38 CFR 1.1'],
    });
  });

  it('uses defaultTitle to disambiguate bare § citations', () => {
    const report = verifyCitationsInStore(temp.store, 'See § 1.1.', 38);
    expect(report.summary.verified).toBe(1);
    expect(report.citations[0]).toMatchObject({
      status: 'verified',
      title: 38,
      citation: '1.1',
    });
  });

  it('rejects oversized input text', () => {
    expect(() => verifyCitationsInStore(temp.store, 'a'.repeat(MAX_CITE_CHECK_CHARS + 1))).toThrow(
      /maximum length/,
    );
  });

  it('formats a readable terminal summary', () => {
    const report = verifyCitationsInStore(
      temp.store,
      'See 38 CFR 3.303, 38 CFR 99.999, 28 CFR 16.3, 48 CFR 4.1, § 4.1, and § 77.77.',
    );
    const formatted = formatCiteCheckReport(report);
    expect(formatted).toContain('Checked 6 citation(s): 1 verified, 2 missing');
    expect(formatted).toContain('[OK] 38 CFR 3.303');
    expect(formatted).toContain('[MISSING] 38 CFR 99.999');
    expect(formatted).toContain('[UNINDEXED] 28 CFR 16.3');
    expect(formatted).toContain('[AMBIGUOUS] 48 CFR 4.1');
    expect(formatted).toContain('[AMBIGUOUS] § 4.1');
    expect(formatted).toContain('[MISSING] § 77.77');
    expect(() => verifyCitationsInStore(temp.store, 'See § 3.303.', 99)).toThrow(
      /between 1 and 50/,
    );
  });
});

describe('cite-check CLI', () => {
  it('parses cite-check arguments and runs in --demo mode', async () => {
    expect(parseArgs(['cite-check', '--text', '38 CFR 3.303', '--json', '--demo'])).toEqual({
      command: 'cite-check',
      text: '38 CFR 3.303',
      json: true,
      demo: true,
    });
    expect(parseArgs(['cite-check', 'brief.md', '--title=38'])).toEqual({
      command: 'cite-check',
      filePath: 'brief.md',
      title: 38,
      json: false,
    });
    expect(() => parseArgs(['cite-check'])).toThrow(/requires either/);
    expect(() => parseArgs(['cite-check', '--unknown'])).toThrow(/unknown option/);
    let stdout = '';
    const exitCode = await main(
      ['cite-check', '--demo', '--text', 'Under 38 CFR 3.303 and 38 CFR 4.130'],
      {
        env: {},
        out: (chunk) => {
          stdout += chunk;
        },
        err: () => {},
      },
    );
    expect(exitCode).toBe(0);
    expect(stdout).toContain('[OK] 38 CFR 3.303');

    let jsonOut = '';
    const failCode = await main(['cite-check', '--demo', '--json', '--text=38 CFR 99.99'], {
      env: {},
      out: (chunk) => {
        jsonOut += chunk;
      },
      err: () => {},
    });
    expect(failCode).toBe(1);
    expect(JSON.parse(jsonOut).summary.missing).toBe(1);

    const briefPath = path.join(temp.dir, 'brief.md');
    writeFileSync(briefPath, 'See 38 CFR 3.303.\n', 'utf8');
    let fileOut = '';
    const fileCode = await main(['cite-check', briefPath], {
      env: { CFR_INDEX_PATH: temp.indexPath, CFR_AUTO_SYNC: '0' },
      out: (chunk) => {
        fileOut += chunk;
      },
      err: () => {},
    });
    expect(fileCode).toBe(0);
    expect(fileOut).toContain('[OK] 38 CFR 3.303');

    const many = Array.from({ length: 105 }, (_, i) => `38 CFR 3.${i + 1}`).join(', ');
    const truncatedReport = verifyCitationsInStore(temp.store, many);
    expect(truncatedReport.summary.truncated).toBe(true);
    expect(formatCiteCheckReport(truncatedReport)).toContain('truncated at limit');
  });
});
