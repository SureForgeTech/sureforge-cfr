import { normalizePartNumber, PART_NUMBER_PATTERN } from './part-number.js';

/** A normalized citation that can be looked up in the local index. */
export type ParsedCitation =
  | { readonly kind: 'section'; readonly citation: string }
  | { readonly kind: 'appendix'; readonly citation: string };

/**
 * A citation that NAMES the CFR title it belongs to.
 *
 * `part` is the third kind: an agency supplement's part (`FAR Part 15`)
 * names a PART of a title, not a provision — the index stores provisions,
 * so a part is a scope, not a row. It is a kind of its own here so that no
 * consumer can mistake it for a section and send it to the store as one.
 *
 * The kinds are a DISCRIMINATED union on purpose: a consumer that has
 * ruled the part kind out can then pass the citation on without the type
 * system asking it to re-check the kind at every step.
 */
export type TitledCitation =
  | { readonly kind: 'section'; readonly citation: string; readonly title: number }
  | { readonly kind: 'appendix'; readonly citation: string; readonly title: number }
  | { readonly kind: 'part'; readonly citation: string; readonly title: number };

/**
 * `4.125`, `4.124a`, `17.103`, `1026.1` … (section numbers within a part).
 *
 * The part runs to four digits: Title 38's parts stop at three, but the
 * first second title does not — Title 12's Regulation Z is part 1026, so
 * `12 CFR 1026.1` must parse (the follow-up recorded in #262's body).
 */
const SECTION_RE = /^\d{1,4}\.\d{1,4}[a-z]{0,3}$/i;
// FAR and DFARS identifiers can have a numeric suffix after a hyphen.
const HYPHEN_SUFFIX_RE = /^\d{1,4}[a-z]{0,3}$/i;
const MAX_CITATION_LENGTH = 120;

/** The CFR titles eCFR serves (49 titles plus the reserved ones). */
const MIN_TITLE = 1;
const MAX_TITLE = 50;

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/**
 * The citation BODY: the provision a citation names, with no title prefix.
 *
 * One implementation, shared by both parsers below, so the two can never
 * disagree about what a citation body is.
 */
function parseCitationBody(text: string): ParsedCitation | null {
  if (/^appendix\b/i.test(text)) return { kind: 'appendix', citation: text };

  // The dotted form matters: `displayCitation` emits `38 C.F.R. § 4.130`
  // (the paste-ready legal form), so the parser must accept exactly what
  // the product hands the user — otherwise copying a citation the tool
  // printed back into the tool yields "invalid input" (review finding
  // P1-03). The optional dots are per letter and flat, so no ReDoS shape.
  const withoutSection = text.replace(/^§\s*/, '');
  const candidate = withoutSection.replace(/\.$/, '').trim();
  const [base = '', suffix, ...extra] = candidate.split('-');
  if (!SECTION_RE.test(base) || extra.length > 0) return null;
  if (suffix !== undefined && !HYPHEN_SUFFIX_RE.test(suffix)) return null;
  return { kind: 'section', citation: candidate.toLowerCase() };
}

/**
 * Parse user-supplied citation text into a canonical lookup key.
 *
 * Accepts bare citations (`4.125`), `§`-prefixed forms (`§ 4.125`), full
 * citations (`38 CFR 4.125`, `38 C.F.R. § 4.125` — the dotted legal form
 * the product itself emits), and appendix names (`Appendix A to Part 4`).
 *
 * The Title-38 forms only: a citation naming another title is refused
 * here (a frozen expectation, test/citations.test.ts) because this parser
 * is the Title-38 reader's. {@link normalizeTitledCitation} is the
 * multi-title reader's counterpart.
 *
 * @returns `null` when the input is not a recognizable citation.
 */
export function normalizeCitation(input: string): ParsedCitation | null {
  const trimmed = collapseWhitespace(input);
  if (trimmed.length === 0 || trimmed.length > MAX_CITATION_LENGTH) return null;
  if (/^appendix\b/i.test(trimmed)) return { kind: 'appendix', citation: trimmed };
  const withoutTitle = trimmed
    .replace(/^38\s+c\.?f\.?r\.?\s*/i, '')
    .replace(/^c\.?f\.?r\.?\s*/i, '');
  return parseCitationBody(withoutTitle);
}

/**
 * Parse a citation that NAMES its CFR title (`32 CFR § 70.1`,
 * `38 C.F.R. § 4.130`).
 *
 * WHY A SECOND PARSER. {@link normalizeCitation} is the Title-38 reader's
 * citation parser: it accepts the dotted legal form the product emits for
 * Title 38 and REFUSES a citation naming any other title — a frozen
 * expectation (test/citations.test.ts). A multi-title index must also read
 * a citation that names the title it belongs to, for two reasons: the
 * display form this product prints for another title (`32 CFR § 70.1`)
 * would otherwise not be readable by its own reader (the round-trip
 * P1-03 is about), and a citation that names its title is UNAMBIGUOUS —
 * it settles the very ambiguity an untitled citation raises when two
 * titles hold the same provision.
 *
 * The two parsers share one body parser, so they cannot disagree about
 * what a citation body is; they differ only in the title prefix they
 * accept.
 *
 * @returns `null` when the input names no title, or names one that is not
 *   a CFR title.
 */
export function normalizeTitledCitation(input: string): TitledCitation | null {
  const trimmed = collapseWhitespace(input);
  if (trimmed.length === 0 || trimmed.length > MAX_CITATION_LENGTH) return null;
  const match = /^(\d{1,2})\s+c\.?f\.?r\.?\.?\s*(.*)$/i.exec(trimmed);
  if (match !== null) {
    const title = Number(match[1]);
    if (!Number.isInteger(title) || title < MIN_TITLE || title > MAX_TITLE) return null;
    const body = parseCitationBody(match[2] ?? '');
    if (body === null) return null;
    if (body.kind === 'section') return { kind: 'section', citation: body.citation, title };
    return { kind: 'appendix', citation: body.citation, title };
  }
  // An agency supplement names its title too — `FAR 52.204-21` is a Title
  // 48 provision — so the supplement layer answers before the parser gives
  // up. A supplement that does not resolve (the prefix and the cited part
  // disagree, or the supplement is not one this reader supports) is NOT a
  // citation here: the surfaces that can explain the mismatch read the
  // supplement layer's own answer, and everything else falls through to the
  // ordinary path.
  const agency = parseAgencyCitation(trimmed);
  if (agency === null || !agency.ok) return null;
  if (agency.kind === 'section') {
    return { kind: 'section', citation: agency.citation, title: agency.title };
  }
  return { kind: 'part', citation: agency.citation, title: agency.title };
}

/**
 * An agency SUPPLEMENT — the contractor-facing name for one slice of a CFR
 * title.
 *
 * WHY A TABLE AND NOT A RULE. A supplement is not derivable: the reader
 * cannot infer which chapter a name stands for, and guessing would put a
 * provision in the wrong authority — the one failure this reader must never
 * make. So the names are TABLED, and a name that is not in the table is
 * REFUSED with a message naming the ones that are.
 *
 * THE CHAPTERS AND THEIR PARTS (live eCFR title-48 hierarchy, read
 * 2026-12-23; the hierarchy was current as of 2026-12-22): the Federal
 * Acquisition Regulation (FAR) is Title 48 chapter 1, whose parts run 1-99
 * (parts 54-99 are a reserved range), and the Defense Federal Acquisition
 * Regulation Supplement (DFARS) is Title 48 chapter 2, whose parts run
 * 200-299 (254-269 and 271-299 are reserved ranges). Parts 100-199 hold no
 * parts at all.
 *
 * THE RULE IS THE TITLE'S TWO SIDES, NOT THE CHAPTER'S OWN NUMBERING. A
 * cited PART decides which supplement a citation names: every part below
 * 200 is FAR-side, every part from 200 to 299 is DFARS-side. That is what
 * makes a mismatched prefix detectable at all: `FAR 252.204-7012` names a
 * part that lives in DFARS' chapter, so the prefix and the part disagree.
 * A citation in the gap (100-199), or in a reserved range, is FAR-side by
 * the rule and therefore a MISSING lookup — the honest answer, never a
 * chapter mismatch.
 */
export interface AgencySupplement {
  /** The name contractors write (`FAR`, `DFARS`). */
  readonly name: string;
  /** The CFR title the supplement's provisions live in. */
  readonly title: number;
  /** The chapter of that title the supplement occupies. */
  readonly chapter: number;
  /**
   * The first part number on this supplement's SIDE of the title.
   *
   * NOT the chapter's own numbering (see above): this is the rule's
   * boundary — the side of the title the cited part falls on.
   */
  readonly firstPart: number;
  /** The last part number on this supplement's side of the title. */
  readonly lastPart: number;
  /**
   * The first part number the chapter HOLDS, as eCFR numbers them: chapter
   * 1 holds 1-99 (54-99 is a reserved range) and chapter 2 holds 200-299
   * (254-269 and 271-299 are reserved ranges). The chapters are not
   * contiguous — parts 100-199 hold no parts at all (live eCFR title-48
   * hierarchy, read 2026-12-23, current as of 2026-12-22) — so a part
   * outside every chapter's range is in NO chapter, and a message that
   * named one would be false.
   */
  readonly heldFirstPart: number;
  /** The last part number the chapter holds (see above). */
  readonly heldLastPart: number;
}

/**
 * The agency supplements this reader resolves.
 *
 * The EXTENSION POINT: a supplement is added here, with its title, its
 * chapter and its part range — never by a rule that guesses a chapter.
 */
export const AGENCY_SUPPLEMENTS: readonly AgencySupplement[] = [
  {
    name: 'FAR',
    title: 48,
    chapter: 1,
    firstPart: 1,
    lastPart: 199,
    heldFirstPart: 1,
    heldLastPart: 99,
  },
  {
    name: 'DFARS',
    title: 48,
    chapter: 2,
    firstPart: 200,
    lastPart: 299,
    heldFirstPart: 200,
    heldLastPart: 299,
  },
];

/**
 * The agency acquisition regulations this reader does NOT resolve.
 *
 * THE REFUSAL-ONLY EXTENSION POINT. Each entry names a REAL supplement — an
 * agency acquisition regulation published in the CFR in its own right — and
 * says exactly one thing about it: this reader does not resolve it. A name
 * here is REFUSED BY NAME (never guessed at, never verified, never
 * corrected); a name that is NOT here is not a supplement at all, and the
 * reader makes no claim about it.
 *
 * WHY A TABLE AND NOT A RULE. "Looks like an acronym" is not a test for a
 * supplement. `PART 3.2`, `NOTE 3.2` and `SEE 4.1` are ordinary contract
 * prose, and a reader that called them agency supplements would report a
 * defect the document does not have — on every clean document, forever.
 * The names are TABLED, and only the table decides what a supplement is.
 *
 * The names, with the regulation each stands for and the chapter it is
 * published in (live eCFR title-48 hierarchy, read 2026-12-23; the hierarchy
 * was current as of 2026-12-22):
 *
 *  - `GSAR` — General Services Administration Regulation, Title 48 chapter 5
 *    (parts 500-599);
 *  - `HHSAR` — Health and Human Services Acquisition Regulation, Title 48
 *    chapter 3 (parts 300-399);
 *  - `DOSAR` — Department of State Acquisition Regulation, Title 48 chapter
 *    6 (parts 600-699);
 *  - `VAAR` — Department of Veterans Affairs Acquisition Regulation, Title
 *    48 chapter 8 (parts 800-899);
 *  - `DEAR` — Department of Energy Acquisition Regulation, Title 48 chapter 9
 *    (parts 900-999);
 *  - `NSF` — National Science Foundation Acquisition Regulation, Title 48
 *    chapter 25 (parts 2500-2599);
 *  - `NFS` — NASA's acquisition supplement, the NASA FAR Supplement, Title
 *    48 chapter 18 (parts 1800-1899);
 *  - `HSAR` — Homeland Security Acquisition Regulation, Title 48 chapter 30
 *    (parts 3000-3099; the acronym is in the chapter's own eCFR label);
 *  - `EPAAR` — Environmental Protection Agency Acquisition Regulation, Title
 *    48 chapter 15 (parts 1500-1599).
 *
 * A name is added here only when it is a real regulation: a wrong name is a
 * false claim in a public repository. The list is EXTENDED BY EVIDENCE and
 * is not exhaustive: a real acquisition regulation that is not on it is not
 * CLAIMED about — the reader falls back to its ordinary behaviour (an
 * unrecognized citation on a read, a keyword search with no notice, nothing
 * in a scan) rather than calling a name it does not know a supplement.
 * `SFAR` is not on it, and for a reason: the CFR uses that name for Title
 * 14's Special Federal AVIATION Regulations (14 CFR part 91), not for an
 * acquisition regulation.
 */
export const UNSUPPORTED_AGENCY_SUPPLEMENTS: readonly string[] = [
  'GSAR',
  'HHSAR',
  'DOSAR',
  'VAAR',
  'DEAR',
  'NSF',
  'NFS',
  'HSAR',
  'EPAAR',
];

/**
 * Whether a name is an agency supplement this reader KNOWS: one it resolves
 * ({@link AGENCY_SUPPLEMENTS}) or one it refuses by name
 * ({@link UNSUPPORTED_AGENCY_SUPPLEMENTS}).
 *
 * The name is matched case-insensitively: a contract writes the name in
 * capitals (`GSAR`), but a reader types it however they like (`gsar`).
 *
 * @returns `false` for an ordinary word in front of a number (`Section
 *   4.1`, `PART 3.2`): it is prose, and the reader claims nothing about it.
 */
export function isKnownAgencySupplement(name: string): boolean {
  const upper = name.toUpperCase();
  return (
    AGENCY_SUPPLEMENTS.some((entry) => entry.name === upper) ||
    UNSUPPORTED_AGENCY_SUPPLEMENTS.includes(upper)
  );
}

/**
 * What an agency-supplement citation says.
 *
 * A refusal is a FIRST-CLASS answer, not a null: the reader must be able to
 * say WHY a citation does not resolve (the prefix and the cited part
 * disagree; the supplement is not one this reader supports) instead of
 * reporting "unrecognized citation" for a form it recognized and refused.
 */
export type AgencyCitation =
  | {
      readonly ok: true;
      /** The supplement the prefix names (`FAR`, `DFARS`). */
      readonly supplement: string;
      /** Whether the citation names a provision or a part. */
      readonly kind: 'section' | 'part';
      /** The provision or part the citation names, without the prefix. */
      readonly citation: string;
      /** The CFR title the supplement lives in. */
      readonly title: number;
      /** The chapter of that title the supplement occupies. */
      readonly chapter: number;
      /** The part number the citation's part falls in. */
      readonly part: number;
    }
  | ({
      readonly ok: false;
      /** The supplement the prefix named. */
      readonly supplement: string;
    } & AgencyRefusal);

/**
 * A REFUSAL: why an agency citation does not resolve, and the message every
 * surface reports for it.
 *
 * The reasons are the two the supplement layer knows: the prefix and the
 * cited part disagree, or the supplement is not one this reader supports.
 */
export interface AgencyRefusal {
  /** Why the citation does not resolve. */
  readonly reason: 'chapter_mismatch' | 'unsupported_supplement';
  /** The message every surface reports for this refusal. */
  readonly message: string;
}

/**
 * An agency prefix: an alpha word and what follows it.
 *
 * The pattern has NO capture group on purpose: the prefix is read back
 * from the matched text (the word before its first space), so the reader
 * never has to ask whether a group took part.
 */
const AGENCY_PREFIX_RE = /^[A-Za-z][A-Za-z0-9]{0,15}\s+.*$/;

/**
 * The part a section citation belongs to: the digits before the dot.
 *
 * `52.204-21` is part 52; `252.204-7012` is part 252. The chapter a
 * provision belongs to is decided by its PART and not by its own number, so
 * this is the number the chapter rule reads.
 *
 * `parseInt` reads the leading digits and stops at the dot, which is the
 * part number exactly — no split and no index.
 */
function partNumberOf(citation: string): number {
  return Number.parseInt(citation, 10);
}

/**
 * The body of an agency citation: a section (`52.204-21`) or a part (`15`).
 *
 * The section body goes through the SAME body parser the other two parsers
 * use, so the three cannot disagree about what a citation body is: the `§`
 * prefix, the trailing period, the hyphenated DFARS suffix and the
 * lower-casing are all read in one place.
 *
 * A part body is a NUMBER — one part, because a citation names one thing.
 * A list of parts (`FAR Parts 15, 16`) belongs to the TEXT scan, which
 * verifies each part on its own.
 */
function parseAgencyBody(
  rest: string,
): { readonly kind: 'section' | 'part'; readonly citation: string } | null {
  const trimmed = rest.trim();
  // The `part`/`parts` keyword: a part body is a NUMBER, and the SHAPE of
  // that number is the shared one (`part-number.ts`) — a cited part and a
  // part filter are the same kind of number.
  if (/^parts?\s+/i.test(trimmed)) {
    const number = trimmed
      .replace(/^parts?\s+/i, '')
      .replace(/^§\s*/, '')
      .replace(/\.$/, '')
      .trim();
    if (!PART_NUMBER_PATTERN.test(number)) return null;
    // The CANONICAL spelling, from the one account of it
    // (`part-number.ts`): the index holds the part without leading zeros,
    // so `FAR Part 015` must name the same part as `FAR Part 15` — in the
    // parse result, in the search scope, in a citation check and in a part
    // read, alike.
    return { kind: 'part', citation: normalizePartNumber(number) };
  }
  // The `clause`/`clauses` keyword contractors write before a section
  // number; the `§` and the trailing period are the body parser's business.
  const body = trimmed.replace(/^clauses?\s+/i, '').trim();
  const parsed = parseCitationBody(body);
  if (parsed === null || parsed.kind !== 'section') return null;
  return { kind: 'section', citation: parsed.citation };
}

/**
 * Where a cited part LIVES, in the eCFR's own numbering.
 *
 * THE RULE AND THE HIERARCHY ARE TWO FACTS. The rule decides which SIDE of
 * the title a part is on (every part below 200 is FAR-side); the hierarchy
 * decides which chapter HOLDS it, and the chapters are not contiguous:
 * chapter 1 holds parts 1-99, chapter 2 holds 200-299, and parts 100-199
 * hold no parts at all (live eCFR title-48 hierarchy, read 2026-12-23). A
 * part in the gap is FAR-side by the rule and in NO chapter by the
 * hierarchy, so a message that named a chapter for it would be false.
 */
function wherePartLives(part: number): string {
  const holder = AGENCY_SUPPLEMENTS.find(
    (entry) => part >= entry.heldFirstPart && part <= entry.heldLastPart,
  );
  if (holder !== undefined) return `chapter ${holder.chapter} (${holder.name})`;
  // The gap: the parts between the chapters this reader resolves, which
  // hold no text at all.
  const held = [...AGENCY_SUPPLEMENTS].sort((a, b) => a.heldFirstPart - b.heldFirstPart);
  for (let index = 1; index < held.length; index += 1) {
    const previous = held[index - 1];
    const current = held[index];
    if (previous === undefined || current === undefined) continue;
    if (part > previous.heldLastPart && part < current.heldFirstPart) {
      return (
        `no chapter of Title 48 (parts ${previous.heldLastPart + 1}-` +
        `${current.heldFirstPart - 1} hold no parts)`
      );
    }
  }
  return 'neither supported chapter';
}

/**
 * The refusal for a prefix whose part lives in another supplement's chapter.
 *
 * The message REPORTS the disagreement — it never corrects the citation by
 * itself: a reader who typed `FAR 252.204-7012` gets told that FAR is
 * chapter 1 and part 252 is chapter 2, and decides which one was meant.
 *
 * IT NAMES THE CHAPTERS AND NOTHING MORE. A part range is not part of the
 * report: eCFR numbers Title 48 chapter 1 with parts 1-99 and chapter 2
 * with parts 200-299 (live eCFR title-48 hierarchy, read 2026-12-23), and
 * the reader's own rule (every part below 200 is FAR-side) is a boundary,
 * not a chapter's numbering. So the message says which chapter each side
 * is — the part numbers are the reader's business.
 */
function chapterMismatchMessage(table: AgencySupplement, part: number, raw: string): string {
  return (
    `${raw} does not resolve: ${table.name} names Title ${table.title} chapter ${table.chapter}, ` +
    `but part ${part} is in ${wherePartLives(part)} — the prefix and the cited part disagree`
  );
}

/**
 * The chapter a cited part falls in under a supplement's NAME — or the
 * refusal when the name and the part disagree.
 *
 * WHY THE NAME AND THE PART ARE SEPARATE. The parser reads a whole input
 * and has to decide whether it names a supplement at all; the text scan
 * has already matched the name and the body, and asks the RULE directly.
 * One rule, two callers — and the scan's call cannot answer "no such
 * supplement", because the name it matched is one the table holds.
 *
 * WHY A NAME THAT IS NOT IN THE TABLE IS NOT A SUPPLEMENT. The refusal
 * table ({@link UNSUPPORTED_AGENCY_SUPPLEMENTS}) decides which names are
 * supplements at all: a real acquisition regulation this reader refuses by
 * name gets the clear refusal, and an ordinary word in front of a number
 * (`Section 4.1`, `PART 3.2`) gets NO answer — the caller reads it as
 * ordinary text and says nothing about it.
 *
 * @returns `null` when the name is not a supplement this reader knows.
 */
export function agencyChapter(
  name: string,
  part: number,
  raw: string,
):
  | { readonly ok: true; readonly supplement: AgencySupplement; readonly chapter: number }
  | {
      readonly ok: false;
      readonly reason: 'chapter_mismatch' | 'unsupported_supplement';
      readonly message: string;
    }
  | null {
  const table = AGENCY_SUPPLEMENTS.find((entry) => entry.name === name);
  if (table === undefined) {
    // A name outside the SUPPORTED table is a refusal only when the refusal
    // table holds it: an ordinary word is not a supplement, and the reader
    // makes no claim about it.
    if (!UNSUPPORTED_AGENCY_SUPPLEMENTS.includes(name)) return null;
    return {
      ok: false,
      reason: 'unsupported_supplement',
      message:
        `${raw} is not a supported agency supplement — this reader resolves FAR ` +
        '(Title 48 chapter 1) and DFARS (Title 48 chapter 2) citations only',
    };
  }
  if (!Number.isInteger(part) || part < table.firstPart || part > table.lastPart) {
    return {
      ok: false,
      reason: 'chapter_mismatch',
      message: chapterMismatchMessage(table, part, raw),
    };
  }
  return { ok: true, supplement: table, chapter: table.chapter };
}

/**
 * Read an agency-supplement citation (`FAR 52.204-21`, `DFARS clause
 * 252.204-7012`, `FAR Part 15`).
 *
 * WHY A SEPARATE READER. Contractors write the supplement's NAME, not the
 * CFR title: `FAR 52.204-21` is what a solicitation says, and the CFR
 * reader knows it only as `48 CFR 52.204-21`. The name is a table lookup,
 * not a rule — see {@link AGENCY_SUPPLEMENTS} — so an unsupported name is
 * refused rather than guessed at.
 *
 * The CHAPTER RULE is the part number's: a cited part below 200 belongs to
 * FAR (chapter 1), one in 200-299 to DFARS (chapter 2). That is the TITLE'S
 * TWO SIDES, not the chapter's own numbering — eCFR numbers chapter 1 with
 * parts 1-99 and chapter 2 with parts 200-299, and parts 100-199 hold no
 * parts at all (live eCFR title-48 hierarchy, read 2026-12-23). A citation
 * in the gap or in a reserved range is FAR-side by the rule and therefore a
 * MISSING lookup, never a chapter mismatch. A prefix that disagrees with
 * the part it cites is reported, never corrected.
 *
 * ONLY A KNOWN NAME IS A SUPPLEMENT. A name the tables hold is read as one
 * — resolved, or refused by name. An ordinary word in front of a number
 * (`Section 4.1`, `PART 3.2`) is prose: this reader makes no claim about
 * it, and the caller reads it as ordinary text.
 *
 * @returns `null` when the input names no agency supplement at all — the
 *   caller then reads it as an ordinary citation.
 */
export function parseAgencyCitation(input: string): AgencyCitation | null {
  const trimmed = collapseWhitespace(input);
  if (trimmed.length === 0 || trimmed.length > MAX_CITATION_LENGTH) return null;
  const match = AGENCY_PREFIX_RE.exec(trimmed);
  if (match === null) return null;
  // The name is the word before the first space, and the body is what
  // follows it: the pattern puts the name first, and a name has no space
  // in it.
  const matched = match[0];
  const supplement = matched.slice(0, matched.indexOf(' ')).toUpperCase();
  // The TABLES decide what a name is: a supplement this reader resolves, or
  // a real supplement it refuses by name. Anything else is not a
  // supplement, and this reader says nothing about it.
  if (!isKnownAgencySupplement(supplement)) return null;
  const body = parseAgencyBody(matched.slice(supplement.length + 1));
  if (body === null) return null;
  const part =
    body.kind === 'part' ? Number.parseInt(body.citation, 10) : partNumberOf(body.citation);
  const answer = agencyChapter(supplement, part, trimmed);
  if (answer === null) return null;
  if (!answer.ok) {
    return {
      ok: false,
      supplement,
      reason: answer.reason,
      message: answer.message,
    };
  }
  return {
    ok: true,
    supplement,
    kind: body.kind,
    citation: body.citation,
    title: answer.supplement.title,
    chapter: answer.chapter,
    part,
  };
}

/**
 * The refusal an input carries, if it carries one.
 *
 * WHY A HELPER. A refusal is a FIRST-CLASS answer (see {@link AgencyCitation})
 * and every surface that meets one reports it — the read path refuses with
 * the reason, the search says it in its notice, and the point-in-time
 * commands say it instead of asking for a title the citation already names.
 * This is the ONE place that asks the parser whether an input is refused, so
 * the surfaces cannot disagree about it — and the message they report is the
 * parser's own.
 *
 * @returns The refusal, or `null` when the input names no supplement at all
 *   or names one this reader supports.
 */
export function agencyRefusal(input: string): AgencyRefusal | null {
  const agency = parseAgencyCitation(input);
  if (agency === null || agency.ok) return null;
  return { reason: agency.reason, message: agency.message };
}

/**
 * The one provision in a parsed document that a citation names.
 *
 * CR-17 found two functions named `findProvision` with the same intent and
 * DIFFERENT matching rules: the point-in-time read folded both sides to
 * lower case, while the redline folded both sides for an appendix but
 * compared a section against `target.citation` alone — relying on an
 * invariant (`normalizeCitation` already lower-cases) that is invisible at
 * the call site and easy to break. A future change to one would not have
 * reached the other.
 *
 * The rule now lives in one place:
 *
 * - both sides are compared case-INSENSITIVELY. The corpus stores section
 *   citations lower-cased (`4.124A` is `4.124a`), and the store is this
 *   repo's citation-identity authority — `Store.getSection` resolves
 *   appendix citations with COLLATE NOCASE, so 'appendix a to part 4' hits
 *   the same row 'Appendix A to Part 4' does;
 * - the kind must match exactly.
 *
 * The REPORTED citation stays the row's verbatim XML `N` (the corpus form);
 * only the MATCH folds case.
 *
 * @param sections The provisions parsed from a document.
 * @param kind The kind of provision wanted.
 * @param citation The citation wanted, in any case.
 * @returns The matching provision, or `undefined` when there is none.
 */
export function findProvision<T extends { readonly kind: string; readonly citation: string }>(
  sections: readonly T[],
  kind: 'section' | 'appendix',
  citation: string,
): T | undefined {
  const wanted = citation.toLowerCase();
  return sections.find(
    (section) => section.kind === kind && section.citation.toLowerCase() === wanted,
  );
}

/**
 * ` (part 4)` — the scope sync mints for a citation that names different
 * texts in different parts of one title.
 *
 * Sync mints ` (part ${part})` for ANY non-empty part identifier, so this
 * accepts any token without a parenthesis or a space rather than assuming
 * parts are numeric: a strip rule narrower than the mint rule would leave
 * the synthetic label in place for exactly the rows it was written for.
 */
const PART_SCOPE_SUFFIX_RE = /\s+\(part\s+[^()\s]+\)$/;

/**
 * The upstream citation a stored key was derived from.
 *
 * A provision that eCFR publishes more than once under one citation within a
 * title is stored as `<citation> (part N)` (see `resolveCitationGroup`), so
 * the STORED key is an index artifact, not an upstream name. A permalink must
 * be built from the upstream name: `section-4.125 (part 4)` answers 404,
 * while `section-4.125` is the locator the citation was minted from.
 *
 * The scope is stripped as a string operation with no guessing, and only
 * ever ONE scope: the trailing match is the suffix sync appended, and a
 * citation that ends in some other parenthesis keeps it.
 *
 * @returns The citation with a trailing ` (part N)` scope removed, or the
 *   citation unchanged when it carries no scope (or a parenthetical this
 *   rule does not recognise, which is then left alone rather than
 *   mis-stripped).
 */
export function upstreamCitation(citation: string): string {
  return citation.replace(PART_SCOPE_SUFFIX_RE, '');
}
