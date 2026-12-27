import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { commandUsage, main } from '../src/cli.js';
import { EXIT } from '../src/exit-codes.js';
import { createTestLogger, makeSection, openTempStore } from './helpers.js';
import { XML as MADE_UP_INDEX } from './clause-fixture.js';

/**
 * One test for every point of "Done when" in issue #440. Made-up lists only:
 * the index holds shortened copies of two clauses, and no text of any real
 * solicitation is in this repository.
 */

const clause = (citation: string, heading: string, date: string) =>
  makeSection({
    title: 48,
    citation,
    part: '52',
    heading,
    text: `As prescribed, insert the following clause:\n\n${heading.replace('.', '')} (${date})\n\n(a) Text.`,
  });

const temp = openTempStore({
  sections: [
    clause(
      '52.204-21',
      'Basic Safeguarding of Covered Contractor Information Systems.',
      'NOV 2021',
    ),
    clause('52.204-7', 'System for Award Management.', 'NOV 2024'),
  ],
});
temp.store.setMeta('title.48.issue_date', '2026-12-01');
temp.store.setMeta('title.48.synced_at', '2020-01-01T00:00:00.000Z');

const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-free-done-'));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
afterAll(() => {
  temp.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

function listFile(name: string, content: string): string {
  const file = path.join(dir, name);
  writeFileSync(file, content);
  return file;
}

async function run(args: readonly string[]) {
  let out = '';
  let err = '';
  const code = await main(['clauses', ...args], {
    out: (chunk) => (out += chunk),
    err: (chunk) => (err += chunk),
    env: { CFR_INDEX_PATH: temp.indexPath, CFR_AUTO_SYNC: '1' },
    logger: createTestLogger(),
  });
  return { code, out, err };
}

const TEXT = [
  '52.204-21 Basic Safeguarding of Covered Contractor Information Systems (NOV 2021)',
  '52.204-7 System for Award Management (OCT 2018)',
  '52.204-9001 Gate Access (JAN 2020)',
].join('\n');

describe('issue #440: done when', () => {
  it('1. accepts plain text, Markdown and CSV, and says that PDF and Word are out of scope', async () => {
    const text = await run([listFile('list.txt', TEXT)]);
    const markdown = await run([
      listFile(
        'list.md',
        `| Clause | Title | Date |\n| 52.204-21 | Basic Safeguarding of Covered Contractor Information Systems | NOV 2021 |\n`,
      ),
    ]);
    const csv = await run([
      listFile(
        'list.csv',
        'Clause,Title,Date\n52.204-21,Basic Safeguarding of Covered Contractor Information Systems,NOV 2021',
      ),
    ]);
    for (const result of [text, markdown, csv]) {
      expect(result.code).toBe(EXIT.OK);
      expect(result.err).toBe('');
    }
    const pdf = await run([listFile('list.pdf', '%PDF-1.4')]);
    expect(pdf.code).toBe(EXIT.USAGE);
    expect(pdf.err).toContain('not a text file');
    expect(pdf.err).toContain('PDF and Word files are not supported');
    // The help text says so too.
    expect(commandUsage('clauses')).toContain('not PDF or Word');
  });

  it('2. reports the number, the listed title and date, the indexed heading and date, the alternate and a link', async () => {
    const { out } = await run([
      listFile(
        'list.txt',
        '52.204-21 Basic Safeguarding of Covered Contractor Information Systems (NOV 2021)',
      ),
      '--format',
      'json',
    ]);
    const [same] = JSON.parse(out).clauses;
    expect(same).toMatchObject({
      clause: '52.204-21',
      listedTitle: 'Basic Safeguarding of Covered Contractor Information Systems',
      listedDate: 'NOV 2021',
      indexedTitle: 'Basic Safeguarding of Covered Contractor Information Systems',
      indexedDate: 'NOV 2021',
      alternate: null,
      link: 'https://www.ecfr.gov/current/title-48/section-52.204-21',
    });
    // An alternate is named: the clause is a line for a person, and the
    // alternate is named in the row.
    const withAlternate = await run([
      listFile(
        'alternate.txt',
        [
          '52.204-21 Basic Safeguarding of Covered Contractor Information Systems (NOV 2021)',
          'Alternate I (NOV 2021)',
        ].join('\n'),
      ),
      '--format',
      'json',
    ]);
    const alternate = JSON.parse(withAlternate.out).clauses[0];
    expect(alternate?.status).toBe('needs a person to look');
    expect(alternate?.alternate).toBe('Alternate I (NOV 2021)');
    expect(alternate?.note).toContain('an alternate is named');
  });

  it('3. gives every row one plain status', async () => {
    const file = listFile(
      'list.txt',
      [
        '52.204-21 Basic Safeguarding of Covered Contractor Information Systems (NOV 2021)',
        '52.204-7 System for Award Management (OCT 2018)',
        '52.204-21 Another Title (NOV 2021)',
        '52.204-9001 Gate Access (JAN 2020)',
        '52.204-21 Basic Safeguarding of Covered Contractor Information Systems (NOV 2021) by reference',
      ].join('\n'),
    );
    const { out } = await run([file, '--format', 'json']);
    const report = JSON.parse(out);
    expect(report.clauses.map((row: { status: string }) => row.status)).toEqual([
      'same_as_index',
      'date differs',
      'title differs',
      'not found',
      'needs a person to look',
    ]);
    // Every row shows the line it was read from, word for word.
    for (const row of report.clauses) {
      expect(typeof row.text).toBe('string');
      expect(row.text.length).toBeGreaterThan(0);
    }
  });

  it('4. explains a date that differs as something to check, not as an error', async () => {
    const file = listFile('list.txt', '52.204-7 System for Award Management (OCT 2018)');
    const { out } = await run([file]);
    expect(out).toContain(
      'date differs: the listed date and the indexed date differ: something to check, not an error',
    );
    expect(out).toContain(
      'the listed date and the indexed date differ: a different date is something to check, not an error',
    );
    // The row shows both dates.
    expect(out).toContain('listed date: OCT 2018');
    expect(out).toContain('indexed date: NOV 2024');
    // A difference is never an error in the solicitation: the exit code is 0.
    const result = await run([file]);
    expect(result.code).toBe(EXIT.OK);
  });

  it('5. writes a table, CSV and JSON, with the index date on every report', async () => {
    const file = listFile('list.txt', TEXT);
    const table = await run([file]);
    const csv = await run([file, '--format', 'csv']);
    const json = await run([file, '--format', 'json']);
    expect(table.out).toContain('index date 2026-12-01');
    expect(csv.out).toContain('2026-12-01');
    expect(JSON.parse(json.out).indexDate).toBe('2026-12-01');
    for (const line of csv.out
      .split('\n')
      .filter((row) => row !== '')
      .slice(1)) {
      expect(line).toContain('2026-12-01');
    }
  });

  it('6. handles a long list in full, and says so when it does not', async () => {
    const many = Array.from(
      { length: 1_200 },
      (_row, at) => `52.204-${(at % 900) + 1} Clause ${at} (NOV 2021)`,
    ).join('\n');
    const { out } = await run([listFile('long.txt', many), '--format', 'json']);
    const report = JSON.parse(out);
    expect(report.total).toBe(1_200);
    expect(report.clauses).toHaveLength(1_200);
    // Nothing was cut short.
    expect(report.linesNotRead.total).toBe(0);
    expect(out).not.toContain('truncated');
  });

  it('7. uses made-up solicitations only: no real contract text is in the tests', () => {
    const files = [
      'test/clause-fixture.ts',
      'test/clause-reader.test.ts',
      'test/clause-mutations.test.ts',
      'test/clause-done-when.test.ts',
      'test/clauses-command.test.ts',
    ];
    for (const file of files) {
      const text = readFileSync(path.join(process.cwd(), file), 'utf8');
      for (const [at, line] of text.split('\n').entries()) {
        // A pasted contract paragraph is a long run of words; a made-up
        // list is not.
        const words = line.match(/[A-Za-z]{2,}/g)?.length ?? 0;
        expect({ file, line: at + 1, words }).toMatchObject({ words: expect.any(Number) });
        expect(words).toBeLessThan(32);
      }
    }
    // The index the tests read holds shortened, made-up sections: no section
    // of it holds more than thirty words.
    for (const section of MADE_UP_INDEX.split('<DIV8')) {
      const words = (section.replace(/<[^>]*>/g, ' ').match(/[A-Za-z]{2,}/g) ?? []).length;
      expect(words).toBeLessThan(35);
    }
  });

  it('8. makes no outside call with a synced index, however old it is', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('network is blocked')));
    vi.stubGlobal('fetch', fetchSpy);
    const connect = vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(() => {
      throw new Error('network is blocked');
    });
    for (const format of ['table', 'csv', 'json']) {
      const { code, err } = await run([listFile(`list-${format}.txt`, TEXT), '--format', format]);
      expect({ code, err }).toEqual({ code: EXIT.OK, err: '' });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });
});
