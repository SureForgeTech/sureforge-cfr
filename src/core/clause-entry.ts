import type { ClauseDate } from './clause-words.js';

/** A line of the list that the reader did not fully understand. */
export interface UnreadLine {
  /** 1-based line (in CSV, the row). */
  readonly line: number;
  readonly text: string;
}

/** One listed clause, with everything the reader read for it. */
export interface ListedClause {
  /** The clause number as Title 48 spells it, for example `52.204-21`. */
  readonly number: string;
  /** False when `number` only looks like a clause number; it is then given as written. */
  readonly readable: boolean;
  /** 1-based line (in CSV, the row) the number stands on. */
  readonly line: number;
  /** Set when the entry says FAR or DFARS and the number belongs to the other. */
  readonly conflict: string | null;
  /** The title the list gives for the clause, as the reader read it. */
  readonly title: string;
  /** The date the list gives for the clause, or null when it gives none. */
  readonly date: ClauseDate | null;
  /**
   * The header of the table this row came from. It is kept so that the way the
   * columns were understood is never hidden from the reader.
   */
  readonly header: string | null;
  /** The lines of its block that the reader did not fully understand. */
  readonly unclear: readonly UnreadLine[];
}

/**
 * Put the clauses of a line together with the lines that follow it (`tail`),
 * and with the words that stand over it. A number without a title may have
 * it, or an `Alternate I of`, on the line right above.
 */
export function shorten(text: string): string {
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

/** The FAR and the names of its supplements. */
const REGULATION =
  '(?:d|a|af|so|li)?fars?|(?:hhs|aid|de|gs|hs|va|dos|di|dol|ed|epa|hud|nrc|ag|dt|fehb|ia|nmc|t|j|c)ars?|nfs|cfr';

/** What may stand before a number and say nothing: a bullet, an enumerator, `FAR`, `Clause No.`. */
const LEAD_RE = new RegExp(
  [
    '[\\s|:;,."\'“”#>+•·▪●◦‣-]',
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
export function readLead(lead: string): { readonly words: string; readonly mark: string | null } {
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
