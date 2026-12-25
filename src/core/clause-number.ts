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
  /(?<![\d.$,])\d\d\.2\d\d-70\d\d/g,
  /(?<![\d.$,])(?:970 ?[.,] ?52|752 ?[.,] ?70)[-\d]{0,10}/g,
];

/** A soft hyphen or a long dash where a clause number has its dash. */
const LONG_DASH_RE = /(?<=(?:52\. ?2|970\. ?52)\d\d ?)[\u00ad\u2014\u2015](?= ?\d)/g;

/** One spelling for spaces and dashes; no control or invisible character survives into a report. */
export function cleanLine(line: string): string {
  if (/^[ -~]*$/.test(line)) return line;
  return line
    .replace(/[\ufb00-\ufb06\uff01-\uff5e]+/g, (wide) => wide.normalize('NFKC'))
    .replace(LONG_DASH_RE, '-')
    .replace(/[\p{Cf}\p{Co}]/gu, '')
    .replace(/[\p{Cc}\p{Zs}\u2028\u2029]/gu, ' ')
    .replace(/[\u2010-\u2013\u2212]/g, '-');
}

/** The disagreement a FAR or DFARS name before a number causes. */
function conflictOf(number: string, lead: string): string | null {
  const name = /\b(FAR|DFARS)[ -]?(?:(?:clause|provision) )?$/i.exec(lead)?.[1];
  const named = name === undefined ? null : parseAgencyCitation(`${name} ${number}`);
  return named?.kind === 'mismatch' ? named.message : null;
}

/** Every clause number in a line, and everything that looks like one, in order. */
export function findNumbers(line: string): FoundNumber[] {
  // Most lines hold nothing of the kind.
  if (!/[5S] ?[2Z]|970|-70/.test(line)) return [];
  const found: FoundNumber[] = [];
  const read = line.replace(CLAUSE_NUMBER_RE, (written: string, start: number) => {
    const number = written.replaceAll(' ', '');
    found.push({
      number: normalizeTitledCitation(`48 CFR ${number}`)?.citation ?? number,
      readable: true,
      conflict: conflictOf(number, line.slice(Math.max(0, start - 20), start)),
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

const NUMBER_END_RE = new RegExp(`(?:${CLAUSE_NUMBER_RE.source})$`);

/** The rest of the clause number that a line begins and the next one ends; empty when there is none. */
function splitRest(line: string, next: string): string {
  const start = line.slice(-14);
  const rest = /^[-.\d]{1,12}/.exec(next)?.[0].replace(/[-.]+$/, '') ?? '';
  if (rest === '' || !/52|970/.test(start) || NUMBER_END_RE.test(start)) return '';
  const at = NUMBER_END_RE.exec(start + rest)?.index ?? start.length;
  return at < start.length ? rest : '';
}

/** Put back together a number that a line break cut in two; it keeps its first line. */
export function joinSplitNumbers(lines: readonly string[]): string[] {
  const joined = [...lines];
  for (let index = 0; index + 1 < joined.length; index += 1) {
    const line = (joined[index] ?? '').trimEnd();
    const next = (joined[index + 1] ?? '').trimStart();
    const rest = splitRest(line, next);
    if (rest === '') continue;
    joined[index] = line + rest;
    joined[index + 1] = next.slice(rest.length);
  }
  return joined;
}
