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
  const count = (mark: string): number => head.split(mark).length;
  const separator = [';', '\t'].reduce((a, b) => (count(b) > count(a) ? b : a), ',');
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
    const quoted = quotes && char === '"' && cell === '' ? quotedCell(text, at) : null;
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
