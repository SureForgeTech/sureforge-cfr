import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { commandUsage, main, parseArgs } from '../src/cli.js';
import { parseClauseCsv as parseCsv } from '../src/core/clause-list.js';
import { csvRow, splitCsv } from '../src/core/csv.js';
import { EXIT } from '../src/exit-codes.js';
import { createTestLogger, makeSection, openTempStore } from './helpers.js';

const parseClauseCsv = (text: string) => parseCsv(text).clauses;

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
        '1 date differs, 0 title differs, 1 not found, 0 needs a person to look; ' +
        '1 line(s) not read',
    );
    expect(out).toMatch(/^same_as_index +52\.204-21 +NOV 2021 +NOV 2021 +Basic Safeguarding/m);
    expect(out).toMatch(/^date differs +52\.204-7 +OCT 2018 +NOV 2024 +System/m);
    expect(out).toContain('https://www.ecfr.gov/current/title-48/section-52.204-7');
    expect(out).toContain(
      'This compares numbers, titles and dates. It does not say whether a clause applies to ' +
        'you, or whether the document changes it.',
    );
    expect(out).toContain('same_as_index: same number, title and date as the index');
  });

  it('writes CSV with the index date on every row, and no cell that runs as a formula', async () => {
    const { out } = await run([listFile('list.md', LIST), '--format=csv']);
    const [header, ...rows] = splitCsv(out).filter((row) => row.length > 1);
    expect(header?.slice(0, 3)).toEqual(['status', 'clause', 'listed_title']);
    expect(header?.at(-1)).toBe('index_date');
    expect(header).toContain('other_lines');
    expect(rows.map((row) => row.at(-1))).toEqual([
      '2026-12-01',
      '2026-12-01',
      '2026-12-01',
      '2026-12-01',
    ]);
    expect(rows[2]?.[2]).toBe('\'=HYPERLINK("https://example.test","Gate Access")');
  });

  it('writes JSON with the same facts', async () => {
    const { out } = await run([listFile('list.txt', LIST), '--format', 'json']);
    expect(JSON.parse(out)).toMatchObject({
      title: 48,
      indexDate: '2026-12-01',
      total: 3,
      clauses: [{ status: 'same_as_index' }, { status: 'date differs' }, { status: 'not found' }],
    });
  });

  it('reads CSV, and the UTF-16 text that Excel saves', async () => {
    const csv = 'Clause,Title,Date\r\n52.204-7,System for Award Management,Nov-24\r\n';
    const plain = await run([listFile('list.CSV', `\ufeff${csv}`), '--format', 'json']);
    expect(JSON.parse(plain.out)).toMatchObject({ total: 1, counts: { same_as_index: 1 } });
    const utf16 = Buffer.from(`\ufeff${csv.replaceAll(',', '\t')}`, 'utf16le');
    const wide = await run([listFile('excel.csv', utf16), '--format', 'json']);
    expect(JSON.parse(wide.out)).toMatchObject({ total: 1, counts: { same_as_index: 1 } });
  });

  it('shows the listed title whenever it is not the heading, and the other lines', async () => {
    const list =
      '52.204-7 Wrong Title (NOV 2024) (DEVIATION)\n' +
      '52.204-21 Basic Safeguarding of Covered Contractor Information Systems (NOV 2021)\n' +
      '52.204-21';
    const { out } = await run([listFile('titles.txt', list)]);
    expect(out).toContain('listed title: Wrong Title');
    expect(out).toContain('also on line 3');
    expect(out.match(/^ {4}listed title:/gm)).toHaveLength(1);
  });

  it('shows the lines that go with no clause in every format, bounded and counted', async () => {
    const list = `=Offer(1) due\n${'Offer due Friday\n'.repeat(120)}\n${LIST}`;
    const file = listFile('lines.txt', list);
    const { out } = await run([file]);
    expect(out).toContain('0 needs a person to look; 122 line(s) not read');
    expect(out).toContain('    line 1: =Offer(1) due\n    line 2: Offer due Friday');
    expect(out).toContain('    line 100: Offer due Friday\n    and 22 more lines\n');
    const csv = splitCsv((await run([file, '--format', 'csv'])).out).filter(
      ({ length }) => length > 1,
    );
    const note = csv[0]?.indexOf('note') ?? -1;
    const rows = csv.filter(([status]) => status === 'line not read');
    expect(rows).toHaveLength(101);
    expect([rows[0]?.[note], rows[0]?.[note + 1]]).toEqual(["'=Offer(1) due", '1']);
    expect([rows[100]?.[note], rows[100]?.at(-1)]).toEqual(['and 22 more lines', '2026-12-01']);
    const json = JSON.parse((await run([file, '--format', 'json'])).out);
    expect(json.linesNotRead.total).toBe(122);
    expect(json.linesNotRead.lines[1]).toEqual({ line: 2, text: 'Offer due Friday' });
  });

  it('reads the plain text that Word saves on Windows', async () => {
    const bytes = Buffer.from('52.204\u009621 Basic Safeguarding', 'latin1');
    const { out } = await run([listFile('word.txt', bytes), '--format', 'json']);
    expect(JSON.parse(out)).toMatchObject({ clauses: [{ clause: '52.204-21' }] });
  });

  it('refuses a file it cannot read in full, and says why', async () => {
    const locked = listFile('locked.txt', LIST);
    chmodSync(locked, 0o000);
    const cases = [
      [listFile('a.pdf', '%PDF-1.7\n52.204-21'), 'PDF and Word files are not supported'],
      [listFile('a.docx', Buffer.from('PK\u0003\u0004\0\0 52.204-21')), 'PDF and Word files'],
      [listFile('big.txt', Buffer.alloc(5 * 1024 * 1024 + 1, 'a')), 'over 5 MB'],
      [listFile('none.txt', 'Section I. Nothing listed.'), 'no clause number'],
      [path.join(dir, 'absent.txt'), 'is not a file'],
      [dir, 'is not a file'],
      [path.join(dir, 'x'.repeat(5_000)), 'cannot read'],
      ...(process.getuid?.() === 0 ? [] : [[locked, 'you do not have permission'] as const]),
    ] as const;
    for (const [file, message] of cases) {
      const { code, out, err } = await run([file]);
      expect({ code, out }).toEqual({ code: EXIT.USAGE, out: '' });
      expect(err).toContain(message);
    }
  });

  it('asks for the index instead of fetching one', async () => {
    const file = listFile('list.txt', LIST);
    const absent = path.join(dir, 'no-index.sqlite');
    const none = await run([file], absent);
    expect(none.code).toBe(EXIT.INDEX_UNAVAILABLE);
    expect(none.err).toContain('cfr-free update --title 48');
    expect(existsSync(absent)).toBe(false);

    const other = openTempStore();
    try {
      const without48 = await run([file], other.indexPath);
      expect(without48.code).toBe(EXIT.INDEX_UNAVAILABLE);
      expect(without48.err).toContain('Title 48 (FAR and DFARS) is not in the local index');
    } finally {
      other.cleanup();
    }
  });

  it('parses its arguments, and its help names what it does not read', () => {
    expect(parseArgs(['clauses', 'a.csv'])).toEqual({
      command: 'clauses',
      filePath: 'a.csv',
      format: 'table',
    });
    expect(() => parseArgs(['clauses'])).toThrow(/requires one file/);
    expect(() => parseArgs(['clauses', 'a', 'b'])).toThrow(/requires one file/);
    expect(() => parseArgs(['clauses', 'a', '--format', 'xml'])).toThrow(/table, csv or json/);
    expect(() => parseArgs(['clauses', 'a', '--format'])).toThrow(/table, csv or json/);
    expect(() => parseArgs(['clauses', 'a', '--json'])).toThrow(/unknown option/);
    expect(commandUsage('clauses')).toContain('not PDF or Word');
  });
});

describe('CSV in and out', () => {
  it('splits quoted cells, doubled quotes, line breaks and empty cells', () => {
    expect(splitCsv('a,"b, ""c""\nd",\r\n,e')).toEqual([
      ['a', 'b, "c"\nd', ''],
      ['', 'e'],
    ]);
    expect(splitCsv('a;b\n"c;1";d')).toEqual([
      ['a', 'b'],
      ['c;1', 'd'],
    ]);
    expect(splitCsv('a,"never closed\nb,c\n')).toEqual([['a', '"never closed'], ['b', 'c'], ['']]);
  });

  it.each(['=1+1', '+1', '-1', '@SUM(A1)', ' =1', '\t=1', '\uff1d1+1'])('defuses %j', (cell) => {
    expect(splitCsv(csvRow([cell, 'x']))[0]).toEqual([`'${cell}`, 'x']);
  });

  it('reads a list with or without a header, and loses no number', () => {
    const read = (text: string) => parseClauseCsv(text).map(({ number, title }) => [number, title]);
    expect(read('No.,Clause title,Alt\n1,x,\nFAR 52.204-7,"System\nfor Award",I')).toEqual([
      ['52.204-7', 'System for Award'],
    ]);
    expect(read('52.204-7;NOV 2024;System for Award\n')).toEqual([
      ['52.204-7', 'System for Award'],
    ]);
    expect(read('52.204-7,"Unclosed\n52.204-21,Basic (NOV 2021)\n52.204-25')).toEqual([
      ['52.204-7', 'Unclosed'],
      ['52.204-21', ''],
      ['52.204-25', ''],
    ]);
    expect(read('"252.204-\n7012",Safeguarding')).toEqual([['252.204-7012', 'Safeguarding']]);
  });

  it('gives every row a place: with a clause, neutral, or not read', () => {
    const { clauses, notRead } = parseCsv(
      'Offer X,,\n52,204-7,Split\nClause,Title,Date\n52.204-21,Basic,NOV 2021\n' +
        ',Note 1,waived\nPage 2 of 9,,\n,,\n52.204-7,System,NOV 2024\n,,\n,First,\n,,\n,Second,',
    );
    expect(clauses.map(({ number, title }) => [number, title])).toEqual([
      ['52.204-21', ''],
      ['52.204-7', 'System'],
    ]);
    expect(notRead.map(({ line, text }) => `${line} ${text}`)).toEqual([
      '1 Offer X',
      '2 52 | 204-7 | Split',
      '3 Clause | Title | Date',
      '4 52.204-21 | Basic | NOV 2021',
      '5 Note 1 | waived',
      '6 Page 2 of 9',
      '10 First',
      '12 Second',
    ]);
  });

  it('never reads the columns that say which version is meant', () => {
    const [deviation, serial] = parseClauseCsv(
      'Clause,Title,Date,Deviation,Alternate,Alternate Date\n' +
        '52.204-21,Basic Safeguarding,NOV 2021,2099-O0001,,\n52.219-9,Plan,45170,N/A,I,\n',
    );
    // A column the reader does not know: the row goes to a person.
    expect(deviation?.unclear.length).toBe(3);
    expect(serial?.unclear.length).toBe(3);
    expect(serial?.title).toBe('Plan');
    const [headerless] = parseClauseCsv(
      '52.204-21,Basic Safeguarding,NOV 2021,DEVIATION 2099-O0001',
    );
    expect(headerless?.unclear.length).toBe(1);
    const [dated] = parseClauseCsv('Clause,Title,Date\n52.219-9,Plan,SEP 2023');
    expect(dated?.unclear.length).toBe(0);
    expect(dated?.date).toMatchObject({ month: 9, year: 2023 });
  });

  it.each(['"', '""', ',', '","', '\n', '"a', '52.204-21,', '52.204-21\n', ';\t'])(
    'reads 200,000 characters of %j in linear time',
    (unit) => {
      const text = unit.repeat(Math.ceil(200_000 / unit.length)).slice(0, 200_000);
      const started = performance.now();
      parseClauseCsv(text);
      parseClauseCsv(`52.204-21,${text}`);
      expect(performance.now() - started).toBeLessThan(10_000);
    },
  );
});
