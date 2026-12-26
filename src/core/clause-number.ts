import { normalizeTitledCitation, parseAgencyCitation } from './citations.js';

/**
 * Find the clause numbers in a line of a solicitation. What looks like one and
 * cannot be read as one is found too, so a list never loses an entry silently.
 */

export interface FoundNumber {
  /** The number as Title 48 spells it, or the characters as written when unreadable. */
  readonly number: string;
  /** False for something that looks like a clause number and cannot be read as one. */
  readonly readable: boolean;
  /** Set when a FAR or DFARS name stands before a number that belongs to the other. */
  readonly conflict: string | null;
  readonly start: number;
  readonly end: number;
}

/**
 * Part 52 of the FAR and of every supplement (`52.204-21`, `252.204-7012`), and
 * the two supplements that number clauses their own way: USAID's `752.7001`
 * and Energy's `970.5232-2`. Word processors leave spaces beside the dash.
 */
const CLAUSE_NUMBER_RE =
  /(?<!\d)(?:(?:\d{0,2}52\. ?2\d\d|970\. ?52\d\d) {0,3}- {0,3}\d{1,4}|752\. ?70\d\d)(?!\d|-\d|\.\d)/g;

/**
 * A damaged number: a letter for a digit, a wrong, doubled or missing mark, a
 * digit too many or too few, a space inside, a part of it missing.
 */
const LOOKALIKE_RES = [
  /(?<![\d.$,])\d{0,2}5 ?2 {0,2}[.:]{1,2} {0,2}2\d\d ?[-._/~\ufffd]? ?[\dOoIlSBXx]{0,6}[-.\d]{0,6}/g,
  /(?<![\d.$,])\d{0,2}52\. ?2 {0,2}\d {0,2}\d ?- ?\d{1,5}/g,
  /(?<![\d.$,])\d{0,2}[5S][2Z][.:][2Z][\dOoIlSBXx]{2}[-._/~\ufffd]?[\dOoIlSBXx]{0,6}/g,
  /(?<![\d.$,])\d{0,2}[5S][2Z]\.[\dOoIlSBXxZ]{2,4}-[\dOoIlSBXx]{1,5}[-\d]{0,6}/g,
  /(?<![\w.$,-])\d{0,2}52[, _-]{0,2}2[\dOoIlSB]{2} ?[-\ufffd] ?[\dOoIlSB]{1,5}(?![\w-])/g,
  // `53.204-21`, `25.204-21`, `225.204-7012`: the shape of a clause number, in a part that has none.
  /(?<![\d.$,])\d{1,4}\.2\d\d-\d{2,4}(?![\d-]|\.\d)/g,
  /(?<![\d.$,])(?:\d{0,2}(?:25|5\d)|5)\.2\d\d-\d(?![\d-]|\.\d)/g,
  /(?<![\d.$,])(?:970 ?[.,] ?52|752 ?[.,] ?70)[-\d]{0,10}/g,
];

/** A soft hyphen or a long dash where a clause number has its dash. */
const LONG_DASH_RE = /(?<=(?:52\. ?2|970\. ?52)\d\d ?)[\u00ad\u2014\u2015](?= ?\d)/g;

/**
 * One spelling for spaces and dashes; no control or invisible character survives into a report.
 * A private character is a bullet or a check mark of one of Word's symbol fonts.
 */
export function cleanLine(line: string): string {
  if (/^[ -~]*$/.test(line)) return line;
  return line
    .replace(/[\ufb00-\ufb06\uff01-\uff5e]+/g, (wide) => wide.normalize('NFKC'))
    .replace(LONG_DASH_RE, '-')
    .replace(/\p{Cf}/gu, '')
    .replace(/\t/g, '  ')
    .replace(/[\uf0a7\uf0b7]/g, '•')
    .replace(/\p{Co}/gu, '\ufffd')
    .replace(/[\p{Cc}\p{Zs}\u2028\u2029]/gu, ' ')
    .replace(/[\u2010-\u2013\u2212]/g, '-');
}

/** The disagreement a FAR or DFARS name before a number causes. */
export function clauseConflict(number: string, lead: string): string | null {
  const name = /\b(FAR|DFARS)\W*(?:clause|provision|)\W*$/i.exec(lead)?.[1];
  const named = name === undefined ? null : parseAgencyCitation(`${name} ${number}`);
  return named?.kind === 'mismatch' ? named.message : null;
}

/** Every clause number in a line, and everything that looks like one, in order. */
export function findNumbers(line: string): FoundNumber[] {
  // Most lines hold nothing of the kind.
  if (!/[5S] ?[2Z]|970|\.2\d\d-/.test(line)) return [];
  const found: FoundNumber[] = [];
  const read = line.replace(CLAUSE_NUMBER_RE, (written: string, start: number) => {
    const number = written.replaceAll(' ', '');
    found.push({
      number: normalizeTitledCitation(`48 CFR ${number}`)?.citation ?? number,
      readable: true,
      conflict: clauseConflict(number, line.slice(Math.max(0, start - 20), start)),
      start,
      end: start + written.length,
    });
    return '#'.repeat(written.length);
  });
  LOOKALIKE_RES.reduce(
    (rest, pattern) =>
      rest.replace(pattern, (written: string, start: number) => {
        const number = written.replace(/[ .]+$/, '');
        const end = start + number.length;
        found.push({ number, readable: false, conflict: null, start, end });
        return '#'.repeat(written.length);
      }),
    read,
  );
  return found.sort((left, right) => left.start - right.start);
}

/** The start of a clause number at the end of a line, such as `252.204-`; `Page 52` is not one. */
const SPLIT_START_RE = /(?<![\d$,])\d{0,2}(?:52|970)\.\d{0,4} ?-?$/;
/** What may end it on the next line; a line that begins with a whole number has no match. */
const SPLIT_REST_RE = /^-?\d{1,4}-?\d{0,4}(?!\w|[-.]\d)/;
const WHOLE_NUMBER_RE = new RegExp(`^${CLAUSE_NUMBER_RE.source}$`);

/** Put back together a number that a line break cut in two; it keeps its first line. */
export function joinSplitNumbers(lines: readonly string[]): string[] {
  const joined = [...lines];
  for (let index = 0; index + 1 < joined.length; index += 1) {
    const line = (joined[index] ?? '').trimEnd();
    const next = (joined[index + 1] ?? '').trimStart();
    const start = SPLIT_START_RE.exec(line.slice(-14))?.[0];
    const rest = SPLIT_REST_RE.exec(next)?.[0] ?? '';
    if (start === undefined || !WHOLE_NUMBER_RE.test(start + rest)) continue;
    joined[index] = line + rest;
    joined[index + 1] = next.slice(rest.length);
  }
  return joined;
}
