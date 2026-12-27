/**
 * CSV in and out (RFC 4180), for files that pass through a spreadsheet.
 */

/** One row of a CSV file: its cells, and the text it was written as. */
export interface CsvRow {
  readonly cells: readonly string[];
  /** The row as it was written, from its first character to its last. */
  readonly text: string;
}

/** Read a quoted CSV cell whose opening quote is at `open`; null when it is never closed. */
function quotedCell(
  text: string,
  open: number,
): { readonly value: string; readonly end: number } | null {
  let value = '';
  let from = open + 1;
  for (;;) {
    const quote = text.indexOf('"', from);
    if (quote === -1) return null;
    if (text.charAt(quote + 1) !== '"') {
      return { value: value + text.slice(from, quote), end: quote + 1 };
    }
    value += text.slice(from, quote + 1);
    from = quote + 2;
  }
}

/** The marks a CSV file may separate its cells with. */
const SEPARATORS = [',', ';', '\t'] as const;

/**
 * How many times a mark stands in a line outside the quoted cells.
 *
 * A mark inside a quoted cell is part of the cell, and not a separator: the
 * first line of a file may hold a cell of its own with marks in it.
 */
function countOutsideQuotes(head: string, mark: string): number {
  let count = 0;
  let cell = '';
  let at = 0;
  while (at < head.length) {
    const char = head.charAt(at);
    if (char === '"' && cell === '') {
      const quoted = quotedCell(head, at);
      if (quoted !== null) {
        cell = quoted.value;
        at = quoted.end;
        continue;
      }
    }
    if (char === mark) count += 1;
    cell = SEPARATORS.includes(char as (typeof SEPARATORS)[number]) ? '' : char;
    at += 1;
  }
  return count;
}

/**
 * Whether a cell may end where a quoted cell ends: at a separator, at the end
 * of the record, or at the end of the file. Anything else behind the closing
 * quote is not a cell of its own, and the row is a row for a person.
 */
function endsCell(text: string, at: number, separator: string): boolean {
  if (at >= text.length) return true;
  const char = text.charAt(at);
  return char === separator || char === '\r' || char === '\n';
}

/**
 * The quoted cell that opens at `open`, or null when there is none that is
 * closed properly: a quote that is never closed, and a quote that is followed
 * by anything but a separator or the end of the record, are both no cell.
 */
function readQuotedCell(
  text: string,
  open: number,
  separator: string,
): { readonly value: string; readonly end: number } | null {
  const quoted = quotedCell(text, open);
  if (quoted === null) return null;
  if (!endsCell(text, quoted.end, separator)) return null;
  return quoted;
}

/**
 * Split CSV into rows of cells (RFC 4180), with the comma, semicolon or tab the
 * first line uses. From a quote that is never closed on, quotes are plain
 * characters: every line stays a row, and none is swallowed by one cell.
 *
 * Every row carries the text it was written as, so that a reader may quote it
 * back word for word.
 */
export function splitCsvRows(text: string): CsvRow[] {
  const head = text.slice(0, 2_000).split(/[\r\n]/, 1)[0] ?? '';
  const counts = new Map<string, number>(
    SEPARATORS.map((mark) => [mark, countOutsideQuotes(head, mark)]),
  );
  const separator = SEPARATORS.reduce(
    (a, b) => ((counts.get(b) ?? 0) > (counts.get(a) ?? 0) ? b : a),
    ',',
  );
  const rows: CsvRow[] = [];
  let row: string[] = [];
  let cell = '';
  let quotes = true;
  /** Where the row being read begins. */
  let start = 0;
  /** The offset just after the last character of the row being read. */
  let last = 0;
  for (let at = 0; at < text.length; at += 1) {
    const char = text.charAt(at);
    // A quoted cell ends at a separator, at the end of the record, or at the
    // end of the file. Text behind the closing quote is not part of the cell:
    // the row is a row for a person, and it keeps its text word for word.
    const quoted =
      quotes && char === '"' && cell === '' ? readQuotedCell(text, at, separator) : null;
    if (quoted !== null) {
      cell = quoted.value;
      last = quoted.end;
      at = quoted.end - 1;
    } else if (char === separator) {
      row.push(cell);
      cell = '';
      last = at + 1;
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text.charAt(at + 1) === '\n') at += 1;
      row.push(cell);
      rows.push({ cells: row, text: text.slice(start, last) });
      row = [];
      cell = '';
      start = at + 1;
      last = at + 1;
    } else {
      quotes &&= char !== '"' || cell !== '';
      cell += char;
      last = at + 1;
    }
  }
  row.push(cell);
  rows.push({ cells: row, text: text.slice(start, last) });
  return rows;
}

/** The cells of every row of a CSV file. */
export function splitCsv(text: string): string[][] {
  return splitCsvRows(text).map((row) => [...row.cells]);
}

/**
 * One CSV row. A cell that a spreadsheet would run as a formula gets a leading
 * apostrophe, so text copied from someone else's file stays text when opened.
 */
export function csvRow(cells: readonly string[]): string {
  const quoted = cells.map((cell) => {
    const safe = /^\s*[=+\-@\uff1d\uff0b\uff0d\uff20]/.test(cell) ? `'${cell}` : cell;
    return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
  });
  return `${quoted.join(',')}\r\n`;
}
