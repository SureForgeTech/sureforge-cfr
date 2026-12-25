import type { FoundNumber } from './clause-number.js';
import {
  findClauseDate,
  hasWords,
  namesVersion,
  readDetails,
  type ListedDetails,
} from './clause-words.js';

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
  /** False for a number met inside other words, where those words may be no title. */
  readonly entry: boolean;
  /** True for a number that running text only mentions, with no date, alternate or deviation. */
  readonly mention: boolean;
  /** The words on the line above, when the entry itself has none: they may be its title. */
  readonly above: string;
  /** True when the entry before this one may have used the line above. */
  readonly aboveShared: boolean;
}

/** The FAR and the names of its supplements. */
const REGULATION =
  '(?:d|a|af|so|li)?fars?|(?:hhs|aid|de|gs|hs|va|dos|di|dol|ed|epa|hud|nrc|ag|dt|fehb|ia|nmc|t|j|c)ars?|nfs|cfr';
/** A bullet, a check box, an enumerator, a regulation's name or `Clause` before a number. */
const LEAD_WORDS_RE = new RegExp(
  `\\b(?:[ivxl]+|[a-z]|(?!(?:19|20)\\d\\d\\b)[a-z]?\\d{1,4}[a-z]?|${REGULATION}|clauses?|provisions?|item)\\b|\\bno\\.|\\([a-z]{2}\\)`,
  'gi',
);
const ENUMERATOR_RE =
  /^[\W_]*(?:\((?:[ivxl]+|[a-z]{1,2}|\d{1,3})\)|(?:[ivxl]+|[a-z]|\d{1,3})[.)] |[a-z\d]{1,4}\.[\d.]{1,8} |x )/i;
const PROSE_LEAD_RE = new RegExp(
  `\\b(?:at|with|of|by|in|on|see|to|under|per|from|than|for|the|and|or|is|are|clauses?|provisions?)\\W*(?:${REGULATION})?\\W*$`,
  'i',
);

/** True when only a bullet, a check box, an enumerator or a regulation's name stands before. */
export function startsEntry(lead: string): boolean {
  // A mark that touches the number is a footnote, not a bullet.
  if (lead.length > 40 || /[*†‡]$|\bn\/?a\b|\(no\)/i.test(lead)) return false;
  return findClauseDate(lead) === null && !hasWords(lead.replace(LEAD_WORDS_RE, ''));
}

/** The words before a number, without the bullets and enumerators they open with. */
export function trimLead(lead: string): string {
  let words = lead;
  for (let round = 0; round < 4 && ENUMERATOR_RE.test(words); round += 1) {
    words = words.replace(ENUMERATOR_RE, '');
  }
  return words;
}

/** Running text leads up to a number with a word like `under`, or goes on in lower case. */
function readsAsProse(before: string, after: string): boolean {
  return PROSE_LEAD_RE.test(before.slice(-40)) || /^\W*[a-z]/.test(after.slice(0, 40));
}

/** The words that may belong to one number of a line, and whether they are an entry's. */
export interface SharedWords {
  readonly words: string;
  readonly entry: boolean;
  readonly mention: boolean;
}

/** `Title (DATE), number; Title (DATE), number`: the words come first. */
function shareLeading(lead: string, between: readonly string[]): string[] {
  return between.map((after, at) => {
    const previous = between[at - 1];
    const before =
      previous === undefined ? trimLead(lead) : previous.slice(previous.indexOf(';') + 1);
    const end = at === between.length - 1 ? -1 : after.indexOf(';');
    return `${before} | ${end === -1 ? after : after.slice(0, end)}`;
  });
}

/** The beginning of words that another number has in full; what is cut leaves a word to be reported. */
export function shortWords(text: string): string {
  const words = text.replace(/ {2,}/g, ' ');
  return words.length > 300 ? `${words.slice(0, 300)} and more` : words;
}

/** `number Title (DATE); number Title (DATE)`: the words follow. */
function shareFollowing(between: readonly string[]): { words: string; own: boolean }[] {
  const shared: { words: string; own: boolean }[] = [];
  let later = '';
  for (let at = between.length - 1; at >= 0; at -= 1) {
    const after = between[at] ?? '';
    const previous = (between[at - 1] ?? '').slice(-300);
    // `52.204-21 supersedes 52.204-7`: the words before may be about both.
    const closed = !hasWords(previous) || /(?:[;,/&|)]|\band|\bor|\d{4})\s*$/i.test(previous);
    // `52.219-6 and 52.219-7 (NOV 2020)`: so may the words after.
    const bare = /^\W*(?:and|or)?\W*$/i.test(after.slice(0, 40)) && !hasWords(after.slice(40));
    if (!bare) later = shortWords(after);
    const words = `${closed ? '' : `${previous} | `}${after}${bare ? ` | ${later}` : ''}`;
    shared.push({ words, own: closed && !(bare && hasWords(later)) });
  }
  return shared.reverse();
}

/** Share the words of a line or a table cell out among the numbers in it; none is left out. */
export function shareWords(text: string, found: readonly FoundNumber[], above = ''): SharedWords[] {
  const between = found.map(({ end }, at) => text.slice(end, found[at + 1]?.start));
  const lead = text.slice(0, found[0]?.start);
  const shares = startsEntry(lead)
    ? shareFollowing(between).map(({ words, own }) => ({ words, entry: own }))
    : shareLeading(lead, between).map((words) => ({ words, entry: false }));
  return shares.map(({ words, entry }, at) => {
    // A sentence may wrap right before the number.
    const first = hasWords(lead) ? lead : above;
    const before = at === 0 ? first : (between[at - 1] ?? '');
    const mention = readsAsProse(before, between[at] ?? '') && !namesVersion(words);
    return { words, entry, mention };
  });
}

/** Put a clause together from its number and its words. */
export function listClause(
  found: FoundNumber,
  line: number,
  { words, entry, mention }: SharedWords,
  above: { readonly text: string; readonly shared: boolean } = { text: '', shared: false },
): ListedClause {
  const { number, readable, conflict } = found;
  const details = readDetails(words);
  return {
    ...{ number, readable, line, conflict, details, entry, mention },
    above: details.words.length === 0 ? above.text : '',
    aboveShared: above.shared,
  };
}
