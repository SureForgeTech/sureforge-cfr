/**
 * CSV in and out (RFC 4180), for files that pass through a spreadsheet.
 */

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
 */
export function splitCsv(text: string): string[][] {
  const head = text.slice(0, 2_000).split(/[\r\n]/, 1)[0] ?? '';
  const count = (mark: string): number => head.split(mark).length;
  const separator = [';', '\t'].reduce((a, b) => (count(b) > count(a) ? b : a), ',');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quotes = true;
  for (let at = 0; at < text.length; at += 1) {
    const char = text.charAt(at);
    const quoted = quotes && char === '"' && cell === '' ? quotedCell(text, at) : null;
    if (quoted !== null) {
      cell = quoted.value;
      at = quoted.end - 1;
    } else if (char === separator) {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text.charAt(at + 1) === '\n') at += 1;
      rows.push([...row, cell]);
      row = [];
      cell = '';
    } else {
      quotes &&= char !== '"' || cell !== '';
      cell += char;
    }
  }
  return [...rows, [...row, cell]];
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
