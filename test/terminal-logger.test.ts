import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTerminalLogger, REPEATED_RECORDS } from '../src/terminal-logger.js';

function capture(columns = 80): {
  chunks: string[];
  stream: { write(chunk: string): void; columns: number };
} {
  const chunks: string[] = [];
  return { chunks, stream: { columns, write: (chunk) => void chunks.push(chunk) } };
}

/** What a person sees once every carriage return and line clear has been applied. */
function screen(chunks: readonly string[]): string {
  return chunks
    .join('')
    .split('\n')
    .map((line) => line.split('\r\u001b[2K').at(-1))
    .join('\n');
}

describe('createTerminalLogger', () => {
  it('leaves routine records out and shows warnings as plain text', () => {
    const { chunks, stream } = capture();
    const logger = createTerminalLogger(stream);
    logger.debug('nope');
    logger.info('index rebuilt', { corpusHash: 'abc' });
    logger.warn('titles are missing', { titles: [5, 6], advice: 'run it again' });
    logger.error('shutdown failed', { message: 'busy' });
    expect(chunks.join('')).toBe(
      'Warning: titles are missing — run it again — Titles 5, 6\nError: shutdown failed — busy\n',
    );
  });

  it('says which title a warning is about', () => {
    const { chunks, stream } = capture();
    createTerminalLogger(stream).warn('counts differ', { title: 7, detail: 'indexed 1 of 2' });
    expect(chunks.join('')).toBe('Warning: counts differ — indexed 1 of 2 — Title 7\n');
  });

  it('shortens a long title list', () => {
    const { chunks, stream } = capture();
    createTerminalLogger(stream).warn('missing', { titles: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] });
    expect(chunks.join('')).toBe('Warning: missing — Titles 1, 2, 3, 4, 5, 6, 7, 8 and 2 more\n');
  });

  it('never passes a control character through to the terminal', () => {
    const { chunks, stream } = capture();
    createTerminalLogger(stream).error('bad', { message: 'a\u001b[2Jb\nc\u009bd\u202ee\u2028f' });
    expect(chunks.join('')).toBe('Error: bad — a [2Jb c d e f\n');
  });

  it('redraws one progress line and ends with a summary', () => {
    const { chunks, stream } = capture();
    let time = 0;
    const logger = createTerminalLogger(stream, { now: () => time });
    logger.syncProgress?.start(2, true);
    logger.syncProgress?.begin(1);
    logger.syncProgress?.begin(2);
    expect(screen(chunks)).toBe(
      'Downloading federal regulations from eCFR.gov (2 titles).\n' +
        '  [############------------] 2 of 2  Title 2',
    );
    time = 90_000;
    logger.syncProgress?.end([]);
    expect(screen(chunks)).toBe(
      'Downloading federal regulations from eCFR.gov (2 titles).\nDone: 2 titles ready in 1m 30s.\n',
    );
  });

  it('keeps the progress line below a warning printed during the sync', () => {
    const { chunks, stream } = capture();
    const logger = createTerminalLogger(stream);
    logger.syncProgress?.start(1, false);
    logger.syncProgress?.begin(7);
    logger.warn('counts differ');
    expect(screen(chunks)).toBe(
      'Updating federal regulations from eCFR.gov (1 title).\nWarning: counts differ\n' +
        '  [------------------------] 1 of 1  Title 7',
    );
  });

  it('names the titles that failed, and claims nothing when all of them did', () => {
    const partial = capture();
    const some = createTerminalLogger(partial.stream, { now: () => 0 });
    some.syncProgress?.start(12, false);
    some.syncProgress?.end([5]);
    expect(screen(partial.chunks)).toBe(
      'Updating federal regulations from eCFR.gov (12 titles). This takes a few minutes and about 2 GB of disk space.\n' +
        'Done: 11 titles ready in 1s.\nWarning: could not update Title 5.\n',
    );
    const total = capture();
    const none = createTerminalLogger(total.stream);
    none.syncProgress?.start(1, true);
    none.syncProgress?.end([5]);
    expect(screen(total.chunks)).not.toContain('Done');
  });

  it('cuts the progress line to a narrow window', () => {
    const { chunks, stream } = capture(20);
    const logger = createTerminalLogger(stream);
    logger.syncProgress?.start(1, true);
    logger.syncProgress?.begin(1);
    expect(chunks.at(-1)).toHaveLength(19);
  });

  it('assumes a normal width when the terminal reports none', () => {
    const { chunks, stream } = capture(0);
    const logger = createTerminalLogger(stream);
    logger.syncProgress?.start(1, true);
    logger.syncProgress?.begin(1);
    expect(chunks.at(-1)).toContain('1 of 1  Title 1');
  });

  it('draws nothing in place when the terminal cannot redraw', () => {
    const { chunks, stream } = capture();
    const logger = createTerminalLogger(stream, { animate: false });
    logger.syncProgress?.start(1, true);
    logger.syncProgress?.begin(1);
    logger.syncProgress?.end([]);
    expect(chunks.join('')).not.toContain('\r');
    expect(chunks.join('')).not.toContain('\u001b');
  });

  it('hides only records that src still writes', () => {
    const src = path.resolve(import.meta.dirname, '../src');
    const text = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && file !== 'terminal-logger.ts')
      .map((file) => readFileSync(path.join(src, file), 'utf8'))
      .join('\n');
    for (const message of REPEATED_RECORDS) {
      expect(text).toContain(`'${message}'`);
      const { chunks, stream } = capture();
      createTerminalLogger(stream).warn(message);
      expect(chunks).toEqual([]);
    }
  });
});
