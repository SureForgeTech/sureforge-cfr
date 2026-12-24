import { normalizePartNumber } from './part-number.js';
import { ServiceError } from './errors.js';

/** A normalized citation that can be looked up in the local index. */
export type ParsedCitation =
  | { readonly kind: 'section'; readonly citation: string }
  | { readonly kind: 'appendix'; readonly citation: string };

/**
 * A citation that NAMES the CFR title it belongs to.
 *
 * `part` is the third kind: an agency supplement's part (`FAR Part 15`)
 * names a PART of a title — a scope, not a provision.
 */
/** A citation that names a PROVISION — a section or an appendix. */
export type ProvisionCitation =
  | { readonly kind: 'section'; readonly citation: string; readonly title: number }
  | { readonly kind: 'appendix'; readonly citation: string; readonly title: number };

export type TitledCitation =
  ProvisionCitation | { readonly kind: 'part'; readonly citation: string; readonly title: number };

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
 * `38 C.F.R. § 4.130`) — or names an agency supplement (`FAR 52.204-21`).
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
  const provision = normalizeProvisionCitation(input);
  if (provision !== null) return provision;
  // The supplement layer answers the agency forms, because an agency name
  // stands for a title (`FAR` is Title 48 chapter 1). A supplement that does
  // NOT resolve (the prefix and the cited part disagree, or the supplement is
  // not one this reader supports) is not a citation here: the surfaces that
  // can explain the mismatch read the supplement layer's own answer.
  const agency = parseAgencyCitation(collapseWhitespace(input));
  if (agency === null || !agency.ok) return null;
  if (agency.kind === 'section') {
    return { kind: 'section', citation: agency.citation, title: agency.title };
  }
  return { kind: 'part', citation: agency.citation, title: agency.title };
}

/**
 * The provision a title-named citation names, or null.
 *
 * The title prefix is what this parser adds to the shared body parser; why
 * it is separate is told once, on {@link normalizeTitledCitation}.
 */
export function normalizeProvisionCitation(input: string): ProvisionCitation | null {
  const trimmed = collapseWhitespace(input);
  if (trimmed.length === 0 || trimmed.length > MAX_CITATION_LENGTH) return null;
  const match = /^(\d{1,2})\s+c\.?f\.?r\.?\.?\s*(.*)$/i.exec(trimmed);
  if (match === null) return null;
  const title = Number(match[1]);
  if (!Number.isInteger(title) || title < MIN_TITLE || title > MAX_TITLE) return null;
  const body = parseCitationBody(match[2] ?? '');
  if (body === null) return null;
  if (body.kind === 'section') return { kind: 'section', citation: body.citation, title };
  return { kind: 'appendix', citation: body.citation, title };
}

/**
 * An agency ACQUISITION REGULATION published in Title 48.
 *
 * WHY A TABLE AND NOT A RULE. A supplement is not derivable, and guessing
 * would put a provision in the wrong authority — the one failure this
 * reader must never make. A name that is not in the table is not a
 * supplement this reader claims anything about.
 */
export interface AgencySupplement {
  /** The name contractors write (`FAR`, `DFARS`, `GSAR`). */
  readonly name: string;
  /**
   * Another name the same regulation is written under (`DLA` for `DLAD`).
   *
   * A regulation can carry more than one name in the sources that publish
   * it: the Federal Register titles the Defense Logistics part "DLA
   * Acquisition Directive" while the clause itself carries the suffix
   * "—DLAD".
   */
  readonly alias?: string;
  /** The CFR title the regulation is published in (48). */
  readonly title: number;
  /** The chapter of that title the regulation occupies. */
  readonly chapter: number;
  /** The first part number the chapter holds. */
  readonly firstPart: number;
  /** The last part number the chapter holds. */
  readonly lastPart: number;
  /** Whether this reader RESOLVES the chapter's citations (FAR, DFARS). */
  readonly resolved: boolean;
}

/**
 * THE TABLE: the acquisition regulations published in Title 48, with the
 * chapter each one occupies and the part range that chapter holds.
 *
 * EVERY ENTRY CARRIES ITS OWN VERIFIED RANGE (live eCFR Title 48 hierarchy
 * and text, read 2026-12-24; Title 48's issue date is 2026-11-19 and the
 * hierarchy was current as of 2026-12-22): chapter 1 holds parts 1-99,
 * chapter 2 holds parts 200-299, chapter 28 holds parts 2801-2899, chapter
 * 34 holds parts 3401-3452 — the range is a fact about that chapter, not a
 * rule about its number. The name is the one the regulation calls ITSELF in
 * that text (`The AGAR is codified … as chapter 4 of title 48`, 48 CFR
 * 401.105-1; `The AIDAR … is published as chapter 7 of title 48`, 48 CFR
 * 701.303; `The NSFAR is issued as chapter 25 of title 48`, 48 CFR
 * 2501.104-1).
 *
 * THE THREE CHAPTERS WHOSE TEXT NAMES NO SHORT TITLE of its own. `DLAD` is
 * the suffix the Defense Logistics clauses carry (`Disputes: Agreement To Use
 * Alternative Dispute Resolution (ADR) (APR 2001)—DLAD`, 48 CFR
 * 5452.233-9001) and the name the Federal Register published the part under
 * (`DLA Acquisition Directive`, 66 FR 27474, May 17, 2001), which is also
 * the alias the table answers to. `NAR` and `ADF` are the contractions of
 * the names those regulations publish themselves under: the chapter's own
 * label, "Department of the Navy Acquisition Regulations" (48 CFR chapter
 * 52; the Federal Register title that established part 5231, 62 FR 66826,
 * Dec. 22, 1997), and the African Development Foundation (48 CFR chapter
 * 57, whose part 5706's authority is the African Development Foundation Act,
 * 40 U.S.C. 474).
 *
 * A chapter that publishes NO acquisition regulation is not here: chapters 51
 * (the Army) and 53 (the Air Force) are [Reserved] in full — no parts at
 * all; chapter 17 publishes the Office of Personnel Management's own protest
 * and appeal procedure (part 1733, which designates the Interior Board of
 * Contract Appeals); chapter 61 publishes the Civilian Board of Contract
 * Appeals' own appellate rules (parts 6100-6107); chapter 99 publishes the
 * Cost Accounting Standards Board's own standards (parts 9900-9905). None of
 * them names itself a short title, so no name is claimed for any of them.
 */
export const TITLE_48_SUPPLEMENTS: readonly AgencySupplement[] = [
  { name: 'FAR', title: 48, chapter: 1, firstPart: 1, lastPart: 99, resolved: true },
  { name: 'DFARS', title: 48, chapter: 2, firstPart: 200, lastPart: 299, resolved: true },
  { name: 'HHSAR', title: 48, chapter: 3, firstPart: 300, lastPart: 399, resolved: false },
  { name: 'AGAR', title: 48, chapter: 4, firstPart: 400, lastPart: 499, resolved: false },
  { name: 'GSAR', title: 48, chapter: 5, firstPart: 500, lastPart: 599, resolved: false },
  { name: 'DOSAR', title: 48, chapter: 6, firstPart: 600, lastPart: 699, resolved: false },
  { name: 'AIDAR', title: 48, chapter: 7, firstPart: 700, lastPart: 799, resolved: false },
  { name: 'VAAR', title: 48, chapter: 8, firstPart: 800, lastPart: 899, resolved: false },
  { name: 'DEAR', title: 48, chapter: 9, firstPart: 900, lastPart: 999, resolved: false },
  { name: 'DTAR', title: 48, chapter: 10, firstPart: 1000, lastPart: 1099, resolved: false },
  { name: 'TAR', title: 48, chapter: 12, firstPart: 1200, lastPart: 1299, resolved: false },
  { name: 'CAR', title: 48, chapter: 13, firstPart: 1300, lastPart: 1399, resolved: false },
  { name: 'DIAR', title: 48, chapter: 14, firstPart: 1400, lastPart: 1499, resolved: false },
  { name: 'EPAAR', title: 48, chapter: 15, firstPart: 1500, lastPart: 1599, resolved: false },
  { name: 'FEHBAR', title: 48, chapter: 16, firstPart: 1600, lastPart: 1699, resolved: false },
  { name: 'NFS', title: 48, chapter: 18, firstPart: 1800, lastPart: 1899, resolved: false },
  { name: 'IAAR', title: 48, chapter: 19, firstPart: 1900, lastPart: 1999, resolved: false },
  { name: 'NRCAR', title: 48, chapter: 20, firstPart: 2000, lastPart: 2099, resolved: false },
  { name: 'LIFAR', title: 48, chapter: 21, firstPart: 2100, lastPart: 2199, resolved: false },
  { name: 'SSAR', title: 48, chapter: 23, firstPart: 2300, lastPart: 2399, resolved: false },
  { name: 'HUDAR', title: 48, chapter: 24, firstPart: 2400, lastPart: 2499, resolved: false },
  { name: 'NSFAR', title: 48, chapter: 25, firstPart: 2500, lastPart: 2599, resolved: false },
  { name: 'JAR', title: 48, chapter: 28, firstPart: 2801, lastPart: 2899, resolved: false },
  { name: 'DOLAR', title: 48, chapter: 29, firstPart: 2901, lastPart: 2999, resolved: false },
  { name: 'HSAR', title: 48, chapter: 30, firstPart: 3000, lastPart: 3099, resolved: false },
  { name: 'EDAR', title: 48, chapter: 34, firstPart: 3401, lastPart: 3452, resolved: false },
  { name: 'NAR', title: 48, chapter: 52, firstPart: 5200, lastPart: 5299, resolved: false },
  {
    name: 'DLAD',
    alias: 'DLA',
    title: 48,
    chapter: 54,
    firstPart: 5400,
    lastPart: 5499,
    resolved: false,
  },
  { name: 'ADF', title: 48, chapter: 57, firstPart: 5700, lastPart: 5799, resolved: false },
];

/** The chapters this reader RESOLVES: FAR and DFARS. */
export const AGENCY_SUPPLEMENTS: readonly AgencySupplement[] = TITLE_48_SUPPLEMENTS.filter(
  (entry) => entry.resolved,
);

/**
 * The acquisition regulations this reader refuses BY NAME.
 *
 * A name here is REFUSED (never guessed at, never verified, never
 * corrected); a name that is NOT here falls back to the ordinary behaviour.
 */
export const UNSUPPORTED_AGENCY_SUPPLEMENTS: readonly string[] = TITLE_48_SUPPLEMENTS.filter(
  (entry) => !entry.resolved,
).flatMap((entry) => (entry.alias === undefined ? [entry.name] : [entry.name, entry.alias]));

/**
 * Every name the table answers to: a chapter's own name and any alias.
 */
export const AGENCY_SUPPLEMENT_NAMES: readonly string[] = TITLE_48_SUPPLEMENTS.flatMap((entry) =>
  entry.alias === undefined ? [entry.name] : [entry.name, entry.alias],
);

/**
 * The table entry a name answers to, or undefined when the name is not one.
 */
export function supplementForName(name: string): AgencySupplement | undefined {
  return TITLE_48_SUPPLEMENTS.find((entry) => entry.name === name || entry.alias === name);
}

/**
 * A part item: a WHOLE number and nothing else (`15`, `015`).
 *
 * A part item may not run into a longer number: `52.204-21` and `15.4`
 * name sections, not parts. The period that ends a sentence is not part of
 * the number, so `Part 15.` is part 15.
 */
export const PART_ITEM_PATTERN = String.raw`\d{1,4}(?!\d)(?![.-]\d)`;

/**
 * What an agency-supplement citation says.
 *
 * A refusal is a FIRST-CLASS answer, not a null: the reader must be able to
 * say WHY a citation does not resolve instead of reporting "unrecognized
 * citation".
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
      /** The CFR title the supplement lives in (48). */
      readonly title: number;
    } & AgencyRefusal);

/**
 * A REFUSAL: why an agency citation does not resolve, and the message every
 * surface reports for it.
 */
export interface AgencyRefusal {
  /** Why the citation does not resolve. */
  readonly reason: 'chapter_mismatch' | 'unsupported_supplement' | 'not_a_part';
  /** The message every surface reports for this refusal. */
  readonly message: string;
}

/**
 * An agency prefix: an alpha word and what follows it.
 *
 * The name is a CAPTURE GROUP: a name has no space in it.
 */
const AGENCY_PREFIX_RE = /^([A-Za-z][A-Za-z0-9]{0,15})\s+(.+)$/;

/**
 * A trailing date parenthetical a contractor writes after a clause
 * (`(MAY 2024)`): a DATE and nothing else, so the reader cannot mistake an
 * ordinary note for one.
 */
const DATE_PARENTHETICAL_RE = /\s*\(\s*[A-Za-z]{3,9}\.?\s+\d{4}\s*\)$/;

/**
 * A trailing paragraph designator (`(b)`, `(1)`).
 *
 * The group holds NO SPACE, so the part scope sync mints (` (part 4)`) are
 * never mistaken for one.
 */
const PARAGRAPH_GROUP_RE = /\s*\([A-Za-z0-9]{1,8}\)$/;

/** Strip the paragraph designators a clause carries: `(b)(1)` → nothing. */
function stripParagraphDesignators(body: string): string {
  let stripped = body;
  for (;;) {
    const next = stripped.replace(PARAGRAPH_GROUP_RE, '');
    if (next === stripped) return stripped;
    stripped = next;
  }
}

/**
 * The part a section citation belongs to: the digits before the dot.
 *
 * `52.204-21` is part 52; `252.204-7012` is part 252.
 */
function partNumberOf(citation: string): number {
  return Number.parseInt(citation, 10);
}

/**
 * The body of an agency citation: a section (`52.204-21`) or a part (`15`).
 *
 * The section body goes through the SAME body parser the other two parsers
 * use.
 */
type AgencyBody =
  | { readonly kind: 'section'; readonly citation: string }
  | { readonly kind: 'part'; readonly citation: string }
  | { readonly kind: 'not_a_part'; readonly message: string };

function parseAgencyBody(rest: string): AgencyBody | null {
  const trimmed = rest.trim();
  // The `part`/`parts` keyword: a part body is a WHOLE number, so the
  // keyword is answered with the one number it may carry.
  const partForm = /^parts?\s+(.*)$/i.exec(trimmed);
  if (partForm !== null) {
    const written = (partForm[1] ?? '').trim();
    const number = new RegExp(`^(${PART_ITEM_PATTERN})`).exec(written)?.[1];
    if (number === undefined) {
      return {
        kind: 'not_a_part',
        message: `${written} is not a part number — a part is a whole number, like FAR Part 15`,
      };
    }
    // The CANONICAL spelling (`part-number.ts`): `FAR Part 015` names the
    // same part as `FAR Part 15`.
    return { kind: 'part', citation: normalizePartNumber(number) };
  }
  // The `clause`/`clauses` keyword contractors write before a section
  // number; the `§` and the trailing period are the body parser's business.
  const body = trimmed.replace(/^clauses?\s+/i, '').trim();
  // A clause may carry the paragraph it is and the revision it was read at.
  const parsed = parseCitationBody(
    stripParagraphDesignators(body.replace(DATE_PARENTHETICAL_RE, '')),
  );
  if (parsed === null || parsed.kind !== 'section') return null;
  return { kind: 'section', citation: parsed.citation };
}

/** The chapter that HOLDS a part number, or null when none holds it. */
function chapterForPart(part: number): AgencySupplement | null {
  return (
    TITLE_48_SUPPLEMENTS.find((entry) => part >= entry.firstPart && part <= entry.lastPart) ?? null
  );
}

/**
 * The refusal for a prefix whose part lives in another chapter.
 *
 * The message REPORTS the disagreement — it never corrects the citation by
 * itself — and names a SUPPORTED chapter or says none.
 */
function chapterMismatchMessage(entry: AgencySupplement, part: number, raw: string): string {
  const holder = chapterForPart(part);
  const where =
    holder !== null && holder.resolved
      ? `chapter ${holder.chapter} (${holder.name})`
      : 'neither supported chapter';
  return (
    `${raw} does not resolve: ${entry.name} names Title ${entry.title} chapter ${entry.chapter}, ` +
    `but part ${part} is in ${where} — the prefix and the cited part disagree`
  );
}

/** The refusal for a supplement this reader does not resolve. */
export function unsupportedRefusal(entry: AgencySupplement, raw: string): AgencyRefusal {
  const resolved = AGENCY_SUPPLEMENTS.map(
    (one) => `${one.name} (Title ${one.title} chapter ${one.chapter})`,
  ).join(' and ');
  return {
    reason: 'unsupported_supplement',
    message:
      `${raw} is not a supported agency supplement — ${entry.name} is Title ${entry.title} ` +
      `chapter ${entry.chapter} (parts ${entry.firstPart}-${entry.lastPart}), and this reader ` +
      `resolves ${resolved} citations only`,
  };
}

/**
 * The chapter a cited part falls in under a supplement's NAME — or the
 * refusal when the name and the part disagree.
 *
 * One rule, two callers: the parser asks it with a whole input, the text
 * scan with the name and the body it matched.
 */
export function agencyChapter(
  entry: AgencySupplement,
  part: number,
  raw: string,
):
  | { readonly ok: true; readonly supplement: AgencySupplement; readonly chapter: number }
  | {
      readonly ok: false;
      readonly reason: 'chapter_mismatch' | 'unsupported_supplement';
      readonly message: string;
    } {
  if (!entry.resolved) {
    const refusal = unsupportedRefusal(entry, raw);
    return {
      ok: false,
      reason: 'unsupported_supplement',
      message: refusal.message,
    };
  }
  if (!Number.isInteger(part) || part < entry.firstPart || part > entry.lastPart) {
    return {
      ok: false,
      reason: 'chapter_mismatch',
      message: chapterMismatchMessage(entry, part, raw),
    };
  }
  return { ok: true, supplement: entry, chapter: entry.chapter };
}

/**
 * Read an agency-supplement citation (`FAR 52.204-21`, `DFARS clause
 * 252.204-7012`, `FAR Part 15`).
 *
 * WHY A SEPARATE READER. Contractors write the supplement's NAME, not the
 * CFR title: `FAR 52.204-21` is what a solicitation says, and the CFR
 * reader knows it only as `48 CFR 52.204-21`.
 *
 * @returns `null` when the input names no agency supplement at all — the
 *   caller then reads it as an ordinary citation.
 */
export function parseAgencyCitation(input: string): AgencyCitation | null {
  const trimmed = collapseWhitespace(input);
  if (trimmed.length === 0 || trimmed.length > MAX_CITATION_LENGTH) return null;
  const match = AGENCY_PREFIX_RE.exec(trimmed);
  if (match === null) return null;
  const supplement = (match[1] ?? '').toUpperCase();
  // The TABLE decides what a name is; anything else is prose.
  const entry = supplementForName(supplement);
  if (entry === undefined) return null;
  const body = parseAgencyBody(match[2] ?? '');
  if (body === null) return null;
  if (body.kind === 'not_a_part') {
    return {
      ok: false,
      supplement,
      title: entry.title,
      reason: 'not_a_part',
      message: `${trimmed} does not resolve: ${body.message}`,
    };
  }
  const part =
    body.kind === 'part' ? Number.parseInt(body.citation, 10) : partNumberOf(body.citation);
  const answer = agencyChapter(entry, part, trimmed);
  if (!answer.ok) {
    return {
      ok: false,
      supplement,
      title: entry.title,
      reason: answer.reason,
      message: answer.message,
    };
  }
  return {
    ok: true,
    supplement,
    kind: body.kind,
    citation: body.citation,
    title: entry.title,
    chapter: entry.chapter,
    part,
  };
}

/**
 * The title an agency citation names, whether it resolves or is refused: a
 * REFUSAL still names the title the citation is about.
 */
export function agencyTitle(input: string): number | undefined {
  const agency = parseAgencyCitation(input);
  return agency === null ? undefined : agency.title;
}

/**
 * The refusal an input carries, if it carries one.
 *
 * This is the ONE place that asks the parser whether an input is refused, so
 * the surfaces cannot disagree about it.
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
 * The provision a citation names, or null.
 *
 * A PART is a scope, not a provision: the point-in-time read and the redline
 * each answer with ONE provision, so a part has nothing to read.
 *
 * @throws {ServiceError} `invalid_input` when the citation names a part.
 */
export function provisionCitation(citation: TitledCitation | null): ProvisionCitation | null {
  if (citation === null) return null;
  if (citation.kind === 'part') {
    throw new ServiceError(
      `Title ${citation.title} part ${citation.citation} is not a provision — this command answers one section`,
      'invalid_input',
    );
  }
  return citation;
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
