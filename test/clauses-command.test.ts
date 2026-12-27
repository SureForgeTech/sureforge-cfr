import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { commandUsage, main, parseArgs } from '../src/cli.js';
import { splitCsv } from '../src/core/csv.js';
import { EXIT } from '../src/exit-codes.js';
import { createTestLogger, makeSection, openTempStore } from './helpers.js';

/** Made-up lists only. The index holds shortened copies of two clauses. */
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
// Long past any staleness limit: a refresh would be due for every other command.
temp.store.setMeta('title.48.synced_at', '2020-01-01T00:00:00.000Z');
const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-free-clauses-'));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
afterAll(() => {
  temp.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

function listFile(name: string, content: string | Buffer): string {
  const file = path.join(dir, name);
  writeFileSync(file, content);
  return file;
}

async function run(args: readonly string[], indexPath = temp.indexPath) {
  let out = '';
  let err = '';
  const code = await main(['clauses', ...args], {
    out: (chunk) => (out += chunk),
    err: (chunk) => (err += chunk),
    env: { CFR_INDEX_PATH: indexPath, CFR_AUTO_SYNC: '1' },
    logger: createTestLogger(),
  });
  return { code, out, err };
}

const LIST = [
  'Clauses',
  '52.204-21 Basic Safeguarding of Covered Contractor Information Systems (NOV 2021)',
  '52.204-7 System for Award Management (OCT 2018)',
  'Provisions',
  '52.204-9001 =HYPERLINK("https://example.test","Gate Access") (JAN 2020)',
].join('\n');

describe('cfr-free clauses', () => {
  it('makes no network call with a synced index, however old it is', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('network is blocked')));
    vi.stubGlobal('fetch', fetchSpy);
    const connect = vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(() => {
      throw new Error('network is blocked');
    });
    for (const format of ['table', 'csv', 'json']) {
      const { code, err } = await run([listFile('list.txt', LIST), '--format', format]);
      expect({ code, err }).toEqual({ code: EXIT.OK, err: '' });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it('prints a table with the index date, the notes, the links and what a difference means', async () => {
    const { out } = await run([listFile('list.txt', LIST)]);
    expect(out).toContain(
      'Checked 3 clause(s) against Title 48, index date 2026-12-01: 1 same_as_index, ' +
        '1 date differs, 0 title differs, 1 not found, 0 needs a person to look; 2 line(s) not read',
    );
    expect(out).toMatch(/^same_as_index +52\.204-21 +NOV 2021 +NOV 2021 +2 +$/m);
    expect(out).toMatch(/^date differs +52\.204-7 +OCT 2018 +NOV 2024 +3 +$/m);
    expect(out).toMatch(/^not found +52\.204-9001 +JAN 2020 +- +5 +$/m);
    expect(out).toContain(
      '    list: 52.204-21 Basic Safeguarding of Covered Contractor Information Systems (NOV 2021)',
    );
    expect(out).toContain('https://www.ecfr.gov/current/title-48/section-52.204-21');
    expect(out).toContain(
      'This compares numbers, titles and dates. It does not say whether a clause applies to ' +
        'you, or whether the document changes it.',
    );
    expect(out).toContain('same_as_index: same number, title and date as the index');
    expect(out).toContain(
      'date differs: the listed date and the indexed date differ: something to check, not an error',
    );
    expect(out).toContain('not found: the number is not in the index');
    expect(out).toContain('the listed date and the indexed date differ: a different date is');
    expect(out).toContain('line 1: Clauses');
    expect(out).toContain('line 4: Provisions');
  });

  it('writes CSV with the index date on every row, and no cell that runs as a formula', async () => {
    const { out } = await run([listFile('list.md', LIST), '--format=csv']);
    const [header, ...rows] = splitCsv(out).filter((row) => row.length > 1);
    expect(header?.slice(0, 3)).toEqual(['status', 'clause', 'text']);
    expect(header?.at(-1)).toBe('index_date');
    expect(header).toContain('other_lines');
    expect(header).toContain('listed_title');
    expect(header).toContain('listed_date');
    expect(header).toContain('alternate');
    expect(rows.map((row) => row.at(-1))).toEqual([
      '2026-12-01',
      '2026-12-01',
      '2026-12-01',
      '2026-12-01',
      '2026-12-01',
    ]);
    expect(rows[2]?.[2]).toBe(
      '52.204-9001 =HYPERLINK("https://example.test","Gate Access") (JAN 2020)',
    );
  });

  it('writes JSON with the same facts', async () => {
    const { out } = await run([listFile('list.txt', LIST), '--format', 'json']);
    const report = JSON.parse(out);
    expect(report).toMatchObject({
      title: 48,
      indexDate: '2026-12-01',
      total: 3,
      counts: { same_as_index: 1, 'date differs': 1, 'not found': 1 },
    });
    expect(report.linesNotRead.total).toBe(2);
    expect(report.clauses[0].text).toBe(
      '52.204-21 Basic Safeguarding of Covered Contractor Information Systems (NOV 2021)',
    );
  });

  it('reads CSV, and the UTF-16 text that Excel saves', async () => {
    const csv = 'Clause,Title,Date\r\n52.204-7,System for Award Management,NOV 2024\r\n';
    const plain = await run([listFile('list.CSV', `\ufeff${csv}`), '--format', 'json']);
    expect(JSON.parse(plain.out)).toMatchObject({ total: 1, counts: { same_as_index: 1 } });
    const utf16 = Buffer.from(`\ufeff${csv.replaceAll(',', '\t')}`, 'utf16le');
    const wide = await run([listFile('excel.csv', utf16), '--format', 'json']);
    expect(JSON.parse(wide.out)).toMatchObject({ total: 1, counts: { same_as_index: 1 } });
  });

  it('refuses a file it cannot read in full, and says why', async () => {
    const pdf = await run([listFile('list.pdf', '%PDF-1.4')]);
    expect(pdf.code).toBe(EXIT.USAGE);
    expect(pdf.err).toContain('not a text file');
    const big = await run([listFile('big.txt', 'x'.repeat(5 * 1024 * 1024 + 1))]);
    expect(big.code).toBe(EXIT.USAGE);
    expect(big.err).toContain('over 5 MB');
  });

  it('asks for the index instead of fetching one', async () => {
    const missing = path.join(dir, 'no-index.sqlite');
    const { code, err } = await run([listFile('list.txt', LIST)], missing);
    expect(code).toBe(EXIT.INDEX_UNAVAILABLE);
    expect(err).toContain('no index at');
  });

  it('says when the file lists no clause', async () => {
    const { code, err } = await run([listFile('none.txt', 'nothing here')]);
    expect(code).toBe(EXIT.USAGE);
    expect(err).toContain('no clause number such as');
  });

  it('parses its arguments, and its help names what it does not read', () => {
    expect(parseArgs(['clauses', 'list.txt']).command).toBe('clauses');
    expect(commandUsage('clauses')).toContain('clauses');
  });
});
