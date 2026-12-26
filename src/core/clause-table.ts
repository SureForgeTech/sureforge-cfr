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
  /^(?:(?:section )?[a-m]|(?:[a-m][.-]?|)\d{1,4}(?:\.\d)?\.?|d?fars?|clause|provision|[pcxy✓✔☑☒]|yes|\[x\]|(?:by )?reference|full text|ibr|https?:\S+|(?:d?fars? |)\d{1,3}\.\d{3,4}(?:\([a-z\d]\)|\([ivx][ivx]\))*)$/i;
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

/** Read a header row: its columns, and whether every cell of it was understood. */
export function readHeader(
  cells: readonly string[],
): { readonly columns: Columns; readonly whole: boolean } | null {
  const filled = cells.filter((cell) => cell !== '');
  const columns = cells.map(roleOf);
  const named = cells.some(
    (cell, at) => columns[at] !== null && /clause|provision|title|number/i.test(cell),
  );
  if (filled.length < 2 || !named) return null;
  return { columns, whole: columns.filter((role) => role !== null).length === filled.length };
}

function readCell(cell: string, role: Role): string {
  if (role === null || role === 'other' || findNumbers(cell).length > 0) return cell;
  if (EMPTY_RE.test(cell) || (role === 'aside' && ASIDE_CELL_RE.test(cell))) return '';
  if (role === 'deviation') return `deviation ${cell}`;
  const named = role !== 'alternate' || /\balt|^basic$/i.test(cell);
  return named ? cell : `Alternate ${cell}`;
}

/** The words of a row. The alternate comes last, so the clause's own date is not taken for its. */
export function readCells(cells: readonly string[], columns: Columns): string {
  const read = cells.map((cell, at) => readCell(cell, columns[at] ?? null));
  const pick = (role: Role): string => read.filter((_, at) => columns[at] === role).join(' ');
  const [alternate, date] = [pick('alternate').trim(), pick('alternate date').trim()];
  const own = read.filter((_, at) => !columns[at]?.startsWith('alternate'));
  const dated = alternate === '' ? `alternate dated ${date}` : `${alternate} (${date})`;
  return [...own, date === '' ? alternate : dated].filter((cell) => cell !== '').join(' | ');
}
