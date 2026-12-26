import { harmlessHeader } from './clause-layout.js';
import { findNumbers } from './clause-number.js';
import { hasWords } from './clause-words.js';

/**
 * Turn a table row into one line of text. The header can add to a cell what it
 * means (`I` under `Alternate`), but it never takes a cell away by itself: a
 * cell is left out only when it holds nothing but what such a column holds.
 */

/** What a column is about; null when its header is not one this reader knows. */
type Role = 'plain' | 'other' | 'aside' | 'alternate' | 'alternate date' | 'deviation' | null;
export type Columns = readonly Role[];

const HEADER_WORDS_RE =
  /#|\b(?:d?far|dfars|clauses?|provisions?|numbers?|no|title|name|description|subject|date|effective|alternates?|alt|deviations?|dev|item|line|row|seq|ucf|section|page|type|link|url|prescribed|prescription|incorporated|reference|ibr|full|text|remarks?|notes?|comments?|and|or|of|in|by|at|yes|y|n)\b/gi;
/** Columns that say where a clause stands or how it is included, not which version it is. */
const ASIDE_RE =
  /#|\b(?:item|line|row|seq|section|page|type|link|url|prescri\w+|ibr|reference|text)\b|^(?:no|number)\.?$/i;
/** What such a column holds: `12`, `I.2`, `FAR`, `Yes`, an address, `4.1105(a)(1)`. */
const ASIDE_CELL_RE =
  /^(?:(?:section )?[a-m]|(?:[a-m][.-]?|)\d{1,4}(?:\.\d)?\.?|d?fars?|clause|provision|yes|(?:by )?reference|full text|ibr|https?:\S+|(?:d?fars? |)\d{1,3}\.\d{3,4}(?:\([a-z\d]\)|\([ivx][ivx]\))*)$/i;
/** A cell that says there is nothing to say. Every other mark says something. */
const EMPTY_RE = /^(?:[\s.\u2014-]*|n\/a|no|none|☐|\[ ?\])$/i;

function roleOf(cell: string): Role {
  if (!hasWords(cell) && cell !== '#') return null;
  if (hasWords(cell.replace(HEADER_WORDS_RE, ''))) return null;
  if (/\bdev/i.test(cell)) return 'deviation';
  if (/\balt/i.test(cell)) return /date|effective/i.test(cell) ? 'alternate date' : 'alternate';
  if (ASIDE_RE.test(cell)) return 'aside';
  return /title|name|description|subject|date|effective/i.test(cell) ? 'plain' : 'other';
}

/**
 * Read a header row: its columns, whether every cell of it was understood, and
 * whether every column of the table is one the reader can read.
 */
export function readHeader(
  cells: readonly string[],
): { readonly columns: Columns; readonly whole: boolean; readonly harmless: boolean } | null {
  const filled = cells.filter((cell) => cell !== '');
  const columns = cells.map(roleOf);
  const named = cells.some(
    (cell, at) => columns[at] !== null && /clause|provision|title|number/i.test(cell),
  );
  if (filled.length < 2 || !named) return null;
  return {
    columns,
    whole: columns.filter((role) => role !== null).length === filled.length,
    harmless: filled.every((cell) => harmlessHeader(cell)),
  };
}

/**
 * The cells of a row of a table without a header row: each one must hold the
 * number of the clause, its title or its date. A cell that holds nothing, or
 * nothing but a mark, is a cell the reader cannot read.
 */
export function rowCellsUnderstood(cells: readonly string[]): boolean {
  return cells.every((cell) => cell.trim() !== '' && hasWords(cell));
}

/**
 * What the reader made of one cell: the text it gives the clause, and whether
 * it had to guess what the column holds to do so.
 */
export interface Cell {
  readonly text: string;
  /** True when the reader read the cell by guessing what its column holds. */
  readonly guessed: boolean;
}

function readCell(cell: string, role: Role): Cell {
  if (role === null || role === 'other' || findNumbers(cell).length > 0) {
    return { text: cell, guessed: false };
  }
  // A cell that holds nothing to say is left out; a cell that holds a mark is
  // a guess about the column, and the header that says so is shown.
  if (EMPTY_RE.test(cell)) return { text: '', guessed: role !== 'plain' };
  if (role === 'aside' && ASIDE_CELL_RE.test(cell)) return { text: '', guessed: true };
  if (role === 'deviation') return { text: `deviation ${cell}`, guessed: true };
  if (role === 'alternate date') return { text: cell, guessed: true };
  // A plain column is read as it was written: no guess, no loss.
  if (role === 'plain') return { text: cell, guessed: false };
  const named = role !== 'alternate' || /\balt|^basic$/i.test(cell);
  return { text: named ? cell : `Alternate ${cell}`, guessed: true };
}

/** The words of a row. The alternate comes last, so the clause's own date is not taken for its. */
export function readCells(cells: readonly string[], columns: Columns): Cell {
  const read = cells.map((cell, at) => readCell(cell, columns[at] ?? null));
  const pick = (role: Role): string =>
    read
      .filter((_, at) => columns[at] === role)
      .map((cell) => cell.text)
      .join(' ');
  const [alternate, date] = [pick('alternate').trim(), pick('alternate date').trim()];
  const own = read
    .filter((_, at) => !columns[at]?.startsWith('alternate'))
    .map((cell) => cell.text);
  const dated = alternate === '' ? `alternate dated ${date}` : `${alternate} (${date})`;
  const text = [...own, date === '' ? alternate : dated].filter((cell) => cell !== '').join(' | ');
  return { text, guessed: read.some((cell) => cell.guessed) };
}
