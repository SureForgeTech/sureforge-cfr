import { normalizeTitledCitation } from './citations.js';

/**
 * Find the clause numbers in a line, and what only looks like one.
 *
 * A number that is damaged, or that belongs to a part with no clauses, is
 * found so that the line it stands on goes to a person. It is never read.
 */

/** The clause number a written number is, as the index spells it. */
export function clauseNumberOf(written: string): string {
  return normalizeTitledCitation(`48 CFR ${written}`)?.citation ?? written;
}

export interface FoundNumber {
  /** The number as the index spells it, or the characters as written when it cannot be read. */
  readonly number: string;
  /** False for something that only looks like a clause number. */
  readonly readable: boolean;
  readonly start: number;
}

/**
 * Part 52 of the FAR and of every supplement (`52.204-21`, `252.204-7012`),
 * and the two supplements that number clauses their own way: USAID's
 * `752.7001` and Energy's `970.5232-2`. Word processors leave spaces beside
 * the dash; they are read through, and the number is written without them.
 */
const CLAUSE_NUMBER_RE =
  /(?<!\d)(?:(?:\d{0,2}52\. ?2\d\d|970\. ?52\d\d) {0,3}- {0,3}\d{1,4}|752\. ?70\d\d)(?!\d|-\d|\.\d)/g;

/**
 * A damaged number: a letter for a digit, a wrong, doubled or missing mark, a
 * digit too many or too few, a space inside, a part of it missing, or a part
 * that has no clauses at all.
 */
const LOOKALIKE_RES = [
  /(?<![\d.$,])\d{0,2}5 ?2 {0,2}[.:]{1,2} {0,2}2\d\d ?[-._/~\ufffd]? ?[\dOoIlSBXx]{0,6}[-.\d]{0,6}/g,
  /(?<![\d.$,])\d{0,2}52\. ?2 {0,2}\d {0,2}\d ?- ?\d{1,5}/g,
  /(?<![\d.,])\d{0,2}[5S][2Z][.:][2Z][\dOoIlSBXx]{2}[-._/~\ufffd]?[\dOoIlSBXx]{0,6}/g,
  /(?<![\d.,])\d{0,2}[5S][2Z]\.[\dOoIlSBXxZ]{2,4}-[\dOoIlSBXx]{1,5}[-\d]{0,6}/g,
  /(?<![\w.,-])\d{0,2}52[, _-]{0,2}2[\dOoIlSB]{2} ?[-\ufffd] ?[\dOoIlSB]{1,5}(?![\w-])/g,
  /(?<![\d.,])\d{1,4}\.2\d\d-\d{2,4}(?![\d-]|\.\d)/g,
  /(?<![\d.,])(?:\d{0,2}(?:25|5\d)|5)\.2\d\d-\d(?![\d-]|\.\d)/g,
  /(?<![\d.,])(?:970 ?[.,] ?52|752 ?[.,] ?70)[-\d]{0,10}/g,
];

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
      start,
    });
    return '#'.repeat(written.length);
  });
  LOOKALIKE_RES.reduce(
    (rest, pattern) =>
      rest.replace(pattern, (written: string, start: number) => {
        found.push({ number: written.replace(/[ .]+$/, ''), readable: false, start });
        return '#'.repeat(written.length);
      }),
    read,
  );
  return found.sort((left, right) => left.start - right.start);
}
