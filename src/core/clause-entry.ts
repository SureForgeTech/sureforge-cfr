import type { FoundNumber } from './clause-number.js';
import { readDetails, type ListedDetails } from './clause-words.js';

/** One listed clause, with every word that may belong to it. */
export interface ListedClause {
  /** The clause number as Title 48 spells it, for example `52.204-21`. */
  readonly number: string;
  /** False when `number` only looks like a clause number; it is then given as written. */
  readonly readable: boolean;
  /** 1-based line (in CSV, the row) the number stands on. */
  readonly line: number;
  /** Set when the entry says FAR or DFARS and the number belongs to the other. */
  readonly conflict: string | null;
  readonly details: ListedDetails;
  /** False when words stand before the number, so that they may be no title. */
  readonly entry: boolean;
  /** A check mark or a letter that stands before the number, as written: `[X]`, `☐`. */
  readonly mark: string | null;
  /**
   * The header of the table this row came from. It is kept so that the way the
   * columns were understood is never hidden from the reader.
   */
  readonly header: string | null;
  /** True when the reader had to guess what a column holds to read this row. */
  readonly guessed: boolean;
  /** What keeps this clause from being called a match, in the reader's words. */
  readonly unclear: readonly string[];
}

/** The FAR and the names of its supplements. */
const REGULATION =
  '(?:d|a|af|so|li)?fars?|(?:hhs|aid|de|gs|hs|va|dos|di|dol|ed|epa|hud|nrc|ag|dt|fehb|ia|nmc|t|j|c)ars?|nfs|cfr';

/** What may stand before a number and say nothing: a bullet, an enumerator, `FAR`, `Clause No.`. */
const LEAD_RE = new RegExp(
  [
    '[\\s|:;,."\'“”#>+•·▪●◦‣-]',
    '\\*(?= )',
    '\\[(?![\\s\\w✓✔☑☒✗✘*-]?\\])|\\]|\\($',
    '\\((?![nxy]\\))(?:[ivxl]{1,5}|([a-z])\\1?|\\d{1,3})\\)',
    '(?:[ivxl]{1,5}|[a-z]|\\d{1,3})[.)](?=[ |])',
    '(?:[a-z][.-]|)(?:0\\d{3}|\\d{1,3})(?!\\w)',
    `(?:${REGULATION})(?![a-z])`,
    '(?:clauses?|provisions?|item)[\\s.:|]*(?:no\\b|number\\b|)[\\s.:|]*$',
    'no\\.',
  ].join('|'),
  'iy',
);
/** A mark that says something, and only a person can tell what: a check box, a lone letter. */
const MARK_RE =
  /\([nxy]\)|\[[\s\w✓✔☑☒✗✘*-]\]|\[\]|_+[x✓✔]?_*|[\p{So}×√]|(?:[ivxl]{1,5}|[a-z])(?![\w/])/iuy;

/** Read what stands before a number: neutral signs, marks, and from the first other word on, words. */
function readLead(lead: string): { readonly words: string; readonly mark: string | null } {
  // Nothing neutral is that long, and a hostile line is not walked sign by sign.
  if (lead.length > 200) return { words: lead, mark: null };
  const marks: string[] = [];
  let at = 0;
  while (at < lead.length) {
    LEAD_RE.lastIndex = at;
    MARK_RE.lastIndex = at;
    const neutral = LEAD_RE.exec(lead)?.[0];
    const taken = neutral ?? MARK_RE.exec(lead)?.[0];
    if (taken === undefined) break;
    if (neutral === undefined) marks.push(taken);
    at += taken.length;
  }
  return { words: lead.slice(at), mark: marks.join(' ') || null };
}

/** What is left between numbers when a line is a bare list of them. */
const LIST_RE = /^(?:[\s,;|]|\b(?:and|far|dfars)\b)*\.?$/i;

/** The beginning of a long text; the ellipsis says that there was more. */
export function shorten(text: string): string {
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

/** A line with clause numbers in it, taken apart. */
export interface NumberLine {
  readonly line: number;
  readonly numbers: readonly FoundNumber[];
  readonly entry: boolean;
  readonly mark: string | null;
  /** The words that go with the number; for several numbers, the line when it is no bare list. */
  readonly words: string;
}

/** Take a line apart. Words among several numbers may be about any of them, so none gets them. */
export function readNumberLine(
  line: number,
  text: string,
  found: readonly FoundNumber[],
): NumberLine {
  const distinct = new Map<string, FoundNumber>();
  for (const item of found) if (!distinct.has(item.number)) distinct.set(item.number, item);
  const numbers = [...distinct.values()];
  const { words: lead, mark } = readLead(text.slice(0, found[0]?.start));
  const rest = found.map(({ end }, at) => text.slice(end, found[at + 1]?.start)).join(' ');
  if (numbers.length === 1) {
    return { line, numbers, entry: lead === '', mark, words: `${lead} | ${rest}` };
  }
  const list = lead === '' && LIST_RE.test(rest);
  return { line, numbers, entry: true, mark, words: list ? '' : shorten(text) };
}

/**
 * Put the clauses of a line together with the lines that follow it (`tail`),
 * and with the words that stand over it. A number without a title may have
 * it, or an `Alternate I of`, on the line right above.
 */
export function listClauses(
  { line, numbers, entry, mark, words }: NumberLine,
  tail: string,
  {
    over,
    header,
    guessed,
    unclear,
  }: {
    readonly over: readonly string[];
    readonly header: string | null;
    readonly guessed: boolean;
    readonly unclear: readonly string[];
  },
): ListedClause[] {
  const single = numbers.length === 1;
  const read = readDetails(single ? `${words}\n${tail}` : '');
  const others = [...(single ? [] : [words, tail])];
  const unread = new Set([...others, ...over].filter((text) => text.trim() !== ''));
  const details = { ...read, unread: [...read.unread, ...[...unread].map(shorten)] };
  return numbers.map(({ number, readable, conflict }) => {
    return { number, readable, line, conflict, details, entry, mark, header, guessed, unclear };
  });
}
