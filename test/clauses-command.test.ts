import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { USAGE, commandUsage, main, parseArgs } from '../src/cli.js';
import { splitCsv } from '../src/core/csv.js';
import { Store } from '../src/core/store.js';
import { loadConfig } from '../src/config.js';
import { formatClauseReport, runClausesCommand } from '../src/commands/clauses.js';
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

// An index whose own heading carries an escape: it reaches the terminal only
// through the report, and it must be shown as text.
const hostile = openTempStore({
  sections: [
    clause(
      '52.204-21',
      'Basic Safeguarding\u001b[31mRED\u001b[0m of Contractor Information Systems.',
      'NOV 2021',
    ),
  ],
});
hostile.store.setMeta('title.48.issue_date', '2026-12-01');
hostile.store.setMeta('title.48.synced_at', '2020-01-01T00:00:00.000Z');

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
afterAll(() => {
  temp.cleanup();
  hostile.cleanup();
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
  it('reads the clauses and the index date in one snapshot of the index', () => {
    // Another process replaces Title 48 while this command reads it: the
    // clauses and the issue date must still describe one revision of the index.
    const own = openTempStore({
      sections: [
        clause(
          '52.204-21',
          'Basic Safeguarding of Covered Contractor Information Systems.',
          'NOV 2021',
        ),
        clause('52.204-7', 'System for Award Management.', 'NOV 2024'),
      ],
    });
    own.store.setMeta('title.48.issue_date', '2026-12-01');
    own.store.setMeta('title.48.synced_at', '2020-01-01T00:00:00.000Z');
    const other = Store.open(own.indexPath);
    const newer = [
      clause(
        '52.204-21',
        'Basic Safeguarding of Covered Contractor Information Systems.',
        'FEB 2021',
      ),
      clause('52.204-7', 'System for Award Management.', 'FEB 2021'),
    ];
    const open = Store.open.bind(Store);
    vi.spyOn(Store, 'open').mockImplementation((indexPath: string) => {
      const store = open(indexPath);
      const getSection = store.getSection.bind(store);
      let seen = 0;
      vi.spyOn(store, 'getSection').mockImplementation((...args: Parameters<typeof getSection>) => {
        seen += 1;
        // The other connection commits a new revision after the first lookup.
        if (seen === 1) {
          other.replaceAll(newer, '2027-01-01', {
            'title.48.synced_at': '2020-01-01T00:00:00.000Z',
          });
        }
        return getSection(...args);
      });
      return store;
    });
    try {
      const config = loadConfig({ CFR_INDEX_PATH: own.indexPath });
      const report = runClausesCommand(config, listFile('list.txt', LIST));
      const out = formatClauseReport(report, 'table');
      // The issue date is the one of the revision the command read.
      expect(out).toContain('index date 2026-12-01');
      // Both clauses are the ones of that revision.
      expect(out).toMatch(/^same_as_index +52\.204-21 +NOV 2021 +NOV 2021 +2 +$/m);
      expect(out).toMatch(/^date differs +52\.204-7 +OCT 2018 +NOV 2024 +3 +$/m);
    } finally {
      other.close();
      own.cleanup();
    }
  });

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

  it('holds every line of a long list in the JSON and the CSV report, and the table says how many it did not show', async () => {
    const prose = Array.from(
      { length: 150 },
      (_row, at) => `The solicitation says this in prose line ${at + 1}.`,
    );
    const clause =
      '52.204-21 Basic Safeguarding of Covered Contractor Information Systems (NOV 2021)';
    const file = listFile('long.txt', [clause, ...prose].join('\n'));
    const table = await run([file]);
    const csv = await run([file, '--format', 'csv']);
    const json = await run([file, '--format', 'json']);
    // The JSON report holds every line of the list, word for word.
    const report = JSON.parse(json.out);
    expect(report.linesNotRead.total).toBe(150);
    expect(report.linesNotRead.lines).toHaveLength(150);
    expect(report.linesNotRead.lines.map((line: { text: string }) => line.text)).toEqual(prose);
    // The CSV report holds every line of the list too.
    const rows = splitCsv(csv.out).filter((row) => row.length > 1);
    const notRead = rows.filter((row) => row[0] === 'line not read');
    expect(notRead).toHaveLength(150);
    expect(notRead.map((row) => row[2] ?? '')).toEqual(prose);
    // The table shows the first hundred, and says how many it did not show.
    expect(table.out).toContain('and 50 more lines are not shown here');
    expect(table.out).toContain('--format csv or --format json shows every one of them');
    expect(table.out).toContain(prose[0] ?? '');
    expect(table.out).toContain(prose[99] ?? '');
    expect(table.out).not.toContain(prose[100] ?? '');
    // The help says the same.
    expect(commandUsage('clauses')).toContain('shows the first 100 lines that were not read');
    expect(commandUsage('clauses')).toContain('--format csv and --format json show every one');
  });

  it('keeps a cell that a spreadsheet would run as a formula as text, and the JSON report exact', async () => {
    const marks = ['-', '=', '+', '@'];
    const tail =
      '52.204-21 Basic Safeguarding of Covered Contractor Information Systems (NOV 2021)';
    const file = listFile(
      'formula.txt',
      [
        '52.204-21 Basic Safeguarding of Covered Contractor Information Systems (NOV 2021)',
        ...marks.map((mark) => `${mark} ${tail}`),
      ].join('\n'),
    );
    const csv = await run([file, '--format', 'csv']);
    const rows = splitCsv(csv.out).filter((row) => row.length > 1);
    const texts = rows.slice(1).map((row) => row[2] ?? '');
    for (const mark of marks) {
      // The CSV cell gets a leading apostrophe, so that a spreadsheet keeps it as text.
      expect(texts).toContain(`'${mark} ${tail}`);
    }
    // The JSON report is exact: nothing is added to the text of a line.
    const json = await run([file, '--format', 'json']);
    const exact = JSON.parse(json.out).clauses.map((row: { text: string }) => row.text);
    for (const mark of marks) {
      expect(exact).toContain(`${mark} ${tail}`);
    }
  });

  it('shows the control characters of the list file instead of obeying them', async () => {
    const esc = '\u001b';
    const bel = '\u0007';
    const bidi = '\u202e';
    const file = listFile(
      'control.txt',
      [
        'Clauses',
        '52.204-21 Basic Safeguarding of Covered Contractor Information Systems (NOV 2021)',
        `clear the screen ${esc}[2J`,
        `set the title ${esc}]0;window title${bel}`,
        `write it backwards ${bidi}and back`,
      ].join('\n'),
    );
    const { out } = await run([file]);
    // No control character of the list file reaches the terminal as it is.
    expect(out).not.toContain(esc);
    expect(out).not.toContain(bel);
    expect(out).not.toContain(bidi);
    // Each one of them is shown as text.
    expect(out).toContain('\\x1b');
    expect(out).toContain('\\x07');
    expect(out).toContain('\\u202e');
    expect(out).toContain('clear the screen \\x1b[2J');
    // A carriage return in a cell of a CSV file is shown too.
    const csvFile = listFile(
      'control.csv',
      `Clause,Title,Date\r\n52.204-21,"one\rtwo",NOV 2021\r\n`,
    );
    const csv = await run([csvFile]);
    expect(csv.code).toBe(EXIT.OK);
    expect(csv.out).not.toContain('\r');
    expect(csv.out).toContain('one\\r');
  });

  it('gives a person every line of its own: two lines that are the same are two rows', async () => {
    const line =
      '52.204-21 Basic Safeguarding of Covered Contractor Information Systems (NOV 2021) by reference';
    const { out } = await run([listFile('twins.txt', [line, line].join('\n')), '--format', 'json']);
    const report = JSON.parse(out);
    // A line for a person is never folded into another one.
    expect(report.clauses).toHaveLength(2);
    expect(report.clauses.map((row: { line: number }) => row.line)).toEqual([1, 2]);
    for (const row of report.clauses) {
      expect(row.status).toBe('needs a person to look');
      expect(row.otherLines).toEqual([]);
    }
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

  it('shows a file name that carries an escape as text, and never as an escape', async () => {
    const esc = '\u001b';
    const file = listFile(`esc${esc}[2Jname.txt`, 'nothing here');
    const { code, err } = await run([file]);
    expect(code).toBe(EXIT.USAGE);
    expect(err).toContain('no clause number such as');
    // The name of the file is shown as text, not obeyed.
    expect(err).not.toContain(esc);
    expect(err).toContain('\\x1b[2J');
  });

  it('shows the indexed title with its control characters as text', async () => {
    const esc = '\u001b';
    const { out } = await run(
      [
        listFile(
          'indexed.txt',
          '52.204-21 Basic Safeguarding of Contractor Information Systems (NOV 2021)',
        ),
      ],
      hostile.indexPath,
    );
    expect(out).not.toContain(esc);
    expect(out).toContain('\\x1b[31m');
  });

  it('parses its arguments, and its help names what it does not read', () => {
    expect(parseArgs(['clauses', 'list.txt']).command).toBe('clauses');
    expect(commandUsage('clauses')).toContain('clauses');
    // Every sentence of the help ends with a full stop.
    expect(USAGE).toContain('The file stays on this computer.');
  });
});
