/** A normalized citation that can be looked up in the local index. */
export type ParsedCitation =
  | { readonly kind: 'section'; readonly citation: string }
  | { readonly kind: 'appendix'; readonly citation: string };

/** A citation that NAMES the CFR title it belongs to. */
export interface TitledCitation {
  readonly kind: 'section' | 'appendix';
  readonly citation: string;
  /** The CFR title the citation names (1-50). */
  readonly title: number;
}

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
 * The citation grammar a reader uses.
 *
 * The DEFAULT grammar is the strict one the search and the section reads
 * use: ONE hyphen group, and a paragraph designator of ONE letter. The dated
 * reads (`historical`, `redline`) read eCFR's Title 48 with the EXTENDED
 * grammar ({@link EXTENDED_GRAMMAR}): TWO hyphen groups (`215.404-71-1`)
 * and a paragraph designator of TWO letters (`(aa)`).
 *
 * The search keeps the strict grammar. A citation it reads is a citation it
 * pins, so a wider grammar there changes what a search returns.
 */
export interface CitationGrammar {
  /** A section number may carry TWO hyphen groups (`215.404-71-1`). */
  readonly twoHyphenGroups?: boolean;
  /** A paragraph designator may be TWO letters (`(aa)`). */
  readonly twoLetterParagraph?: boolean;
}

/** The extended Title 48 grammar the dated reads use. */
export const EXTENDED_GRAMMAR: CitationGrammar = {
  twoHyphenGroups: true,
  twoLetterParagraph: true,
};

/**
 * The citation BODY: the provision a citation names, with no title prefix.
 *
 * One implementation, shared by both parsers below, so the two can never
 * disagree about what a citation body is.
 */
function parseCitationBody(text: string, grammar: CitationGrammar = {}): ParsedCitation | null {
  if (/^appendix\b/i.test(text)) return { kind: 'appendix', citation: text };

  // The dotted form matters: `displayCitation` emits `38 C.F.R. § 4.130`
  // (the paste-ready legal form), so the parser must accept exactly what
  // the product hands the user — otherwise copying a citation the tool
  // printed back into the tool yields "invalid input" (review finding
  // P1-03). The optional dots are per letter and flat, so no ReDoS shape.
  const withoutSection = text.replace(/^§\s*/, '');
  // The clause number may carry a CHAIN of paragraph designators
  // (`52.204-21(b)(1)`): they are the paragraph the citation points at, not
  // part of the number, so they come off here — in every reader, so none of
  // them can disagree with another about what a clause number is.
  const candidate = stripTrailingQualifiers(withoutSection.replace(/\.$/, '').trim(), grammar);
  const [base = '', ...groups] = candidate.split('-');
  if (!SECTION_RE.test(base)) return null;
  // ONE hyphen group is the strict grammar. The extended grammar reads the
  // TWO groups eCFR's own Title 48 names (37 sections, read from eCFR's
  // structure on 2026-12-22, e.g. `215.404-71-1`, `215.407-5-70`). THREE
  // groups name a RANGE of sections (`52.208-1-52.208-3`), which is not one
  // provision, and a group that is not a number is not a group.
  if (groups.length > (grammar.twoHyphenGroups === true ? 2 : 1)) return null;
  if (groups.some((group) => !HYPHEN_SUFFIX_RE.test(group))) return null;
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
export function normalizeCitation(
  input: string,
  grammar: CitationGrammar = {},
): ParsedCitation | null {
  const trimmed = collapseWhitespace(input);
  if (trimmed.length === 0 || trimmed.length > MAX_CITATION_LENGTH) return null;
  if (/^appendix\b/i.test(trimmed)) return { kind: 'appendix', citation: trimmed };
  const withoutTitle = trimmed
    .replace(/^38\s+c\.?f\.?r\.?\s*/i, '')
    .replace(/^c\.?f\.?r\.?\s*/i, '');
  return parseCitationBody(withoutTitle, grammar);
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
 * An agency name stands for a title, so `FAR 52.204-21` names Title 48 here
 * too; a name this tool cannot follow is explained by {@link agencyProblem}.
 *
 * @returns `null` when the input names no title, or names one that is not
 *   a CFR title.
 */
export function normalizeTitledCitation(
  input: string,
  grammar: CitationGrammar = {},
): TitledCitation | null {
  const trimmed = collapseWhitespace(input);
  if (trimmed.length === 0 || trimmed.length > MAX_CITATION_LENGTH) return null;
  const match = /^(\d{1,2})\s+c\.?f\.?r\.?\.?\s*(.*)$/i.exec(trimmed);
  if (match === null) {
    const agency = parseAgencyCitation(trimmed, grammar);
    return agency?.kind === 'section' ? agency : null;
  }
  const title = Number(match[1]);
  if (!Number.isInteger(title) || title < MIN_TITLE || title > MAX_TITLE) return null;
  const body = parseCitationBody(match[2] ?? '', grammar);
  if (body === null) return null;
  return { kind: body.kind, citation: body.citation, title };
}

/**
 * The title a dated read's citation names. The one place that decides it, for the
 * service, the MCP tools and the commands: the dated reads take the extended grammar
 * (`DFARS 215.404-71-1`), so their title is read with it too.
 */
export function datedReadTitle(citation: string): number | undefined {
  return normalizeTitledCitation(citation, EXTENDED_GRAMMAR)?.title;
}

/**
 * A citation that names an agency acquisition regulation the way a
 * contractor writes it (`FAR 52.204-21`, `DFARS clause 252.204-7012`); a
 * MISMATCH IS AN ANSWER — the reader cannot know which the caller meant, so
 * the disagreement is reported, never corrected.
 */
export type AgencyCitation =
  | { readonly kind: 'section'; readonly citation: string; readonly title: number }
  | { readonly kind: 'loose'; readonly body: string; readonly title: number }
  | { readonly kind: 'mismatch'; readonly message: string };

/** FAR is Title 48 chapter 1 (parts 1-99); DFARS is chapter 2 (parts 200-299). */
const AGENCY_RANGES = new Map<string, { title: number; firstPart: number; lastPart: number }>([
  ['FAR', { title: 48, firstPart: 1, lastPart: 99 }],
  ['DFARS', { title: 48, firstPart: 200, lastPart: 299 }],
]);

/** The agency name and the provision it names. */
const AGENCY_PREFIX_RE = /^(FAR|DFARS)\s+(.*)$/i;

/** `FAR Part 15`: a whole part, which is a scope to list and not a provision to read. */
const AGENCY_PART_RE = /^(FAR|DFARS)\s+part\s+(\d{1,4})\.?$/i;

/**
 * The other agency supplements codified in Title 48, by chapter. A chapter
 * holds the parts of its own hundred (GSAR, chapter 5: parts 500-599). The
 * names are recognised only to be refused with a reason, and only on a part of
 * their own, because `CAR 571.208` and `agar 184.1115` name other titles.
 */
const OTHER_SUPPLEMENTS = new Map<string, number>([
  ...Object.entries({ HHSAR: 3, AGAR: 4, GSAR: 5, DOSAR: 6, AIDAR: 7, VAAR: 8, DEAR: 9, DTAR: 10 }),
  ...Object.entries({ TAR: 12, CAR: 13, DIAR: 14, EPAAR: 15, FEHBAR: 16, NFS: 18, IAAR: 19 }),
  ...Object.entries({ NRCAR: 20, LIFAR: 21, SSAR: 23, HUDAR: 24, NSFAR: 25, JAR: 28, DOLAR: 29 }),
  ...Object.entries({ HSAR: 30, EDAR: 34 }),
]);
const OTHER_SUPPLEMENT_RE = /^([a-z]{3,6}) (?:clause )?§? ?(part )?(\d{3,4})(\.\d[\w-]*|)$/i;

/** An agency name and a section number, with nothing after it. */
const AGENCY_SECTION_RE = /^[a-z]+ (?:clause )?§? ?\d{1,4}\.\d[\w-]*$/i;

/** The `clause` word a contractor writes between the name and the number. */
const CLAUSE_WORD_RE = /^clause\s+/i;

/**
 * An effective date a contractor writes after a clause number: a month NAME
 * and a year (`(NOV 2024)`, `(JUNE 2020)`, `(Nov. 2024)`). A date needs the
 * month name, so `(XYZ 2024)` and `(note)` are NOT dates.
 */
const DATE_QUALIFIER_RE =
  /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{4}$/i;

/**
 * A roman-numeral paragraph designator in the CANONICAL form the CFR uses
 * (`ii`, `iii`, `iv`, `vi`, `vii`, `viii`, `ix`, `xi`, `xii`).
 *
 * The letter set alone is not enough: `note`, `is`, `civil` and `did`
 * are made of roman letters and are PROSE, not designators. So only the
 * numerals the CFR actually writes are read, and `mix` and `div` are
 * words here.
 */
const ROMAN_DESIGNATOR_RE = /^x{0,3}(?:ix|iv|v?i{0,3})$/i;

/** The trailing qualifiers of a clause number, and what they were. */
interface TrailingQualifiers {
  /** The clause number with the qualifiers taken off. */
  readonly body: string;
  /** How many paragraph designators the chain held. */
  readonly paragraphs: number;
  /** How many dates the chain held. */
  readonly dates: number;
}

/**
 * The trailing qualifiers a contractor writes after a clause number, and the
 * clause number under them.
 *
 * A qualifier is a paragraph designator (`(b)`, `(1)`, `(iv)`, `(aa)`) or
 * an effective date (`(NOV 2024)`). A CONTRACTOR WRITES A CHAIN of them:
 * `52.204-21(b)(1)` is paragraph (b)(1) of § 52.204-21, so every qualifier
 * comes off and the clause number is what is left.
 *
 * A WORD in parentheses (`(note)`, `(is)`, `(mix)`) is prose. It stays
 * where it is, so the text that carries it is not a clause.
 */
function splitTrailingQualifiers(text: string, grammar: CitationGrammar = {}): TrailingQualifiers {
  let body = text;
  let paragraphs = 0;
  let dates = 0;
  for (;;) {
    const match = /\s*\(([^()]*)\)$/.exec(body);
    if (match === null) break;
    const inner = match[1] ?? '';
    if (isParagraphDesignator(inner, grammar)) paragraphs += 1;
    else if (DATE_QUALIFIER_RE.test(inner)) dates += 1;
    else break;
    body = body.slice(0, match.index).trim();
  }
  return { body, paragraphs, dates };
}

/** The clause number under the trailing qualifiers. */
function stripTrailingQualifiers(text: string, grammar: CitationGrammar = {}): string {
  return splitTrailingQualifiers(text, grammar).body;
}

/**
 * The citation BODY as written: the provision a citation names, with the
 * title prefix, the `§` sign and the `clause` word taken off — and
 * NOTHING else. The trailing qualifiers stay, because whether they are
 * part of the published identifier or a paragraph designator is the
 * question a reader has to answer.
 */
function writtenBody(text: string): string {
  const titled = /^(\d{1,2})\s+c\.?f\.?r\.?\.?\s*(.*)$/i.exec(text);
  const agency = AGENCY_PREFIX_RE.exec(text);
  let rest: string;
  if (titled !== null) rest = titled[2] ?? '';
  else if (agency !== null) rest = agency[2] ?? '';
  else {
    rest = text.replace(/^38\s+c\.?f\.?r\.?\s*/i, '').replace(/^c\.?f\.?r\.?\s*/i, '');
  }
  return rest.replace(CLAUSE_WORD_RE, '').replace(/^§\s*/, '').replace(/\.$/, '').trim();
}

/**
 * The published identifier a body may name EXACTLY, when it names one.
 *
 * The ambiguity is real only when the parenthesis holds a paragraph
 * DESIGNATOR: a date (`(NOV 2024)`) and a word (`(note)`) are never part
 * of an identifier, and the grammar leaves them where they are.
 *
 * The identifier under the parenthesis must be the identifier ITSELF: it
 * carries no qualifier of its own, so `52.204-21(b)(1)` names a
 * paragraph and not a published identifier.
 */
function exactBody(body: string, grammar: CitationGrammar): string | null {
  const match = /\s*\(([^()]*)\)$/.exec(body);
  if (match === null) return null;
  const inner = match[1] ?? '';
  if (!isParagraphDesignator(inner, grammar)) return null;
  const base = body.slice(0, match.index).trim();
  if (/\s*\([^()]*\)$/.test(base)) return null;
  const parsed = parseCitationBody(base, grammar);
  if (parsed === null || parsed.kind !== 'section') return null;
  return `${base}(${inner})`.toLowerCase();
}

/**
 * The published identifier a citation text names EXACTLY, when it names one.
 *
 * The CFR publishes provisions whose OWN identifier ends in a parenthesis:
 * Title 48 § 312.202(d) is published under exactly that identifier, and it
 * is the only one in that title (eCFR's structure and full text at issue
 * date 2026-12-28: 15 073 identifiers, one of them with a parenthesis, and
 * no plain § 312.202 beside it). So a reader that takes the parenthesis off
 * as a paragraph designator never reaches the provision it was asked for.
 *
 * The exact identifier is therefore tried BEFORE the parenthesis is read as
 * a paragraph qualifier; the body under it stays the second reading, so a
 * paragraph designator still names the paragraph it points at.
 *
 * @returns The identifier as the index spells it (lower-cased), or `null`
 *   when the text names no provision that could carry one.
 */
export function exactPublishedCitation(
  input: string,
  grammar: CitationGrammar = {},
): string | null {
  const trimmed = collapseWhitespace(input);
  if (trimmed.length === 0 || trimmed.length > MAX_CITATION_LENGTH) return null;
  return exactBody(writtenBody(trimmed), grammar);
}

/**
 * The keys a citation text names, in the order a reader must try them.
 *
 * The EXACT published identifier comes first ({@link
 * exactPublishedCitation}), and the body with the trailing qualifiers taken
 * off comes second. A reader that tries them in this order reads the
 * provision the CFR publishes under the identifier that was written, and
 * still reads a paragraph designator as the paragraph it points at.
 */
export function citationKeys(input: string, grammar: CitationGrammar = {}): readonly string[] {
  const trimmed = collapseWhitespace(input);
  if (trimmed.length === 0 || trimmed.length > MAX_CITATION_LENGTH) return [];
  const body = writtenBody(trimmed);
  const keys: string[] = [];
  const exact = exactBody(body, grammar);
  if (exact !== null) keys.push(exact);
  const stripped = stripTrailingQualifiers(body, grammar);
  // A section citation is spelled in lower case (the corpus stores it that
  // way, and the store matches a section citation exactly); an appendix name
  // is stored and reported as it is written.
  const key = /^appendix\b/i.test(stripped) ? stripped : stripped.toLowerCase();
  if (key.length > 0 && !keys.includes(key)) keys.push(key);
  return keys;
}

/**
 * The keys a reader may look up, in the order it must try them: the exact
 * published identifier first, then the body with the trailing qualifiers
 * taken off — and the citation the reader RESOLVED last, so a reader that
 * resolved the text always tries what it resolved.
 */
export function lookupKeys(
  input: string,
  resolved: string,
  grammar: CitationGrammar = {},
): readonly string[] {
  const keys = [...citationKeys(input, grammar)];
  if (!keys.includes(resolved)) keys.push(resolved);
  return keys;
}

/** Why a name and the part it carries disagree, or `undefined` when they agree. */
function partDisagreement(
  name: string,
  part: number,
  cited = 'the citation names',
): string | undefined {
  const range = AGENCY_RANGES.get(name);
  if (range === undefined || (part >= range.firstPart && part <= range.lastPart)) return undefined;
  return (
    `${name} covers Title ${range.title} parts ${range.firstPart}-${range.lastPart}, ` +
    `but ${cited} part ${part} — the prefix and the part disagree`
  );
}

/** The Title 48 part a whole-part citation (`FAR Part 15`) names, when the name covers it. */
export function parseAgencyPart(input: string): { title: number; part: string } | null {
  // A part may carry a paragraph designator too (`FAR Part 15(a)`): it names
  // the same part, and the part is what the caller asked to list.
  const match = AGENCY_PART_RE.exec(stripTrailingQualifiers(collapseWhitespace(input)));
  if (match === null) return null;
  const part = Number(match[2]);
  const name = (match[1] ?? '').toUpperCase();
  if (partDisagreement(name, part) !== undefined) return null;
  return { title: 48, part: String(part) };
}

/**
 * Why a citation written with an agency name cannot be followed: its part
 * belongs to another regulation, or the name is one this tool does not read.
 * `undefined` when the text is not such a citation.
 */
export function agencyProblem(input: string): string | undefined {
  const trimmed = collapseWhitespace(input);
  // The citation has to be the whole text: `far 150 ft. visibility` is prose.
  const whole = stripTrailingQualifiers(trimmed.replace(/\.$/, ''));
  const agency = parseAgencyCitation(trimmed);
  if (agency?.kind === 'mismatch') {
    return AGENCY_SECTION_RE.test(whole) ? agency.message : undefined;
  }
  const part = AGENCY_PART_RE.exec(whole);
  if (part !== null) return partDisagreement((part[1] ?? '').toUpperCase(), Number(part[2]));
  const [, written = '', part48, digits = '', rest = ''] = OTHER_SUPPLEMENT_RE.exec(whole) ?? [];
  const name = written.toUpperCase();
  if (OTHER_SUPPLEMENTS.get(name) !== Math.floor(Number(digits) / 100)) return undefined;
  if ((part48 === undefined) === (rest === '')) return undefined;
  return (
    `${name} is not a name this tool reads (only FAR and DFARS are) — use the Title 48 number ` +
    `instead: ${part48 === undefined ? '48 CFR' : 'Title 48 part'} ${digits}${rest.toLowerCase()}`
  );
}

/** Why a read of one section cannot follow an agency name, a whole part included. */
export function agencyReadProblem(input: string): string | undefined {
  if (parseAgencyPart(input) === null) return agencyProblem(input);
  return `${collapseWhitespace(input)} is a whole part, and this reads one section — search for it to list its sections`;
}

/**
 * Parse a citation that names its agency regulation into the Title 48
 * provision it means. The name stands for a title, so it DECIDES the title;
 * the part it carries must fall in that title's range, or be reported.
 *
 * A body the grammar does not model comes back LOOSE: the caller reads
 * it through the same lookup the `48 CFR` form uses. The strict grammar
 * does not model a number with two hyphen groups (`215.404-71-1`); the
 * extended grammar the dated reads use does.
 *
 * @returns The provision and its title, a loose body, a mismatch to REPORT, or `null`.
 */
export function parseAgencyCitation(
  input: string,
  grammar: CitationGrammar = {},
): AgencyCitation | null {
  const trimmed = collapseWhitespace(input);
  if (trimmed.length === 0 || trimmed.length > MAX_CITATION_LENGTH) return null;
  const match = AGENCY_PREFIX_RE.exec(trimmed);
  if (match === null) return null;
  const name = (match[1] ?? '').toUpperCase();
  const range = AGENCY_RANGES.get(name);
  if (range === undefined) return null;
  const stripped = stripTrailingQualifiers((match[2] ?? '').replace(CLAUSE_WORD_RE, ''), grammar);
  const body = parseCitationBody(stripped, grammar);
  // An appendix name is not a section number: the loose lookup is for sections.
  if (body !== null && body.kind !== 'section') return null;
  // The part the name claims: the leading digits are the part; a bare fragment claims none.
  const citation = body === null ? stripped.replace(/^§\s*/, '') : body.citation;
  const part = Number.parseInt(citation, 10);
  const message = Number.isNaN(part) ? undefined : partDisagreement(name, part, `${citation} is`);
  if (citation.includes('.') && message !== undefined) return { kind: 'mismatch', message };
  if (body === null) return { kind: 'loose', body: stripped, title: range.title };
  return { kind: 'section', citation: body.citation, title: range.title };
}

/**
 * A paragraph designator the CFR itself uses: ONE letter (`a`), a DOUBLED
 * letter (`aa`, 1 CFR 21.11), digits (`1`) or a roman numeral (`iv`). A
 * WORD in parentheses (`note`, `is`, `or`) is prose, and prose is not a
 * clause name.
 */
function isParagraphDesignator(text: string, grammar: CitationGrammar = {}): boolean {
  if (/^[a-z]$/i.test(text)) return true;
  if (/^\d+$/.test(text)) return true;
  // A roman numeral has to be in the CANONICAL form: `mix` and `civil` are
  // made of roman letters and are words, not designators.
  if (text.length > 1 && ROMAN_DESIGNATOR_RE.test(text)) return true;
  // The CFR's own order runs `(a)`..`(z)` and then `(aa)`, `(bb)`, `(cc)`:
  // a two-letter designator is a DOUBLED letter, and only the extended
  // grammar reads one.
  return (
    grammar.twoLetterParagraph === true &&
    /^[a-z]{2}$/i.test(text) &&
    text[0]?.toLowerCase() === text[1]?.toLowerCase()
  );
}

/**
 * The FAR or DFARS clause the WHOLE query names, when the query IS one.
 *
 * The name must be WRITTEN (`FAR 52.204-21`, `DFARS 252.204-7012`,
 * `DFARS clause 252.204-7012`) and the query must be nothing else: a bare
 * number, an appendix name, another agency's name and a `48 CFR …` form
 * name no clause, and neither does a query with words around the name
 * (`FAR 52.204-21 safeguarding`).
 *
 * The trailing paragraph is a designator the CFR itself uses. A date
 * (`(NOV 2024)`) is not one: the query then is not the clause name.
 *
 * @returns The section number the name carries, or `null` when the query
 *   names no FAR or DFARS clause.
 */
export function agencyClauseNumber(query: string): string | null {
  // The wrapping a typist puts around a name (a trailing comma, full stop
  // or semicolon) says nothing about the provision.
  const trimmed = collapseWhitespace(query)
    .replace(/[,.;]+$/, '')
    .trim();
  if (trimmed.length === 0 || trimmed.length > MAX_CITATION_LENGTH) return null;
  const match = /^(FAR|DFARS)\s+(.*)$/i.exec(trimmed);
  if (match === null) return null;
  const name = (match[1] ?? '').toUpperCase();
  const range = AGENCY_RANGES.get(name);
  if (range === undefined) return null;
  const rest = (match[2] ?? '').replace(CLAUSE_WORD_RE, '').replace(/^§\s*/, '').trim();
  // A paragraph designator names the clause; a DATE alone does not: the
  // query `FAR 52.204-21 (NOV 2024)` is a dated reference, not the name of a
  // clause. A date AFTER a paragraph designator does not change the clause
  // the query names.
  const qualifiers = splitTrailingQualifiers(rest, EXTENDED_GRAMMAR);
  if (qualifiers.paragraphs === 0 && qualifiers.dates > 0) return null;
  const parsed = parseCitationBody(qualifiers.body, EXTENDED_GRAMMAR);
  if (parsed === null || parsed.kind !== 'section') return null;
  // The name must cover the part the number carries: `FAR 252.204-7012`
  // names a part FAR does not hold, and that is a disagreement to report,
  // not a clause to look for.
  const part = Number.parseInt(parsed.citation, 10);
  if (part < range.firstPart || part > range.lastPart) return null;
  return parsed.citation;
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
