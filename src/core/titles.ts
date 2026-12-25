/**
 * The CFR titles this service serves, and the scope a read names.
 *
 * WHY THIS FILE EXISTS. Two facts are needed by BOTH the store (which owns
 * the rows and the title scope) and the permalink builder (a pure function
 * that must not drag the SQLite-opening store in behind it): the default
 * title, and the shape of a title scope. A leaf module both sides import
 * keeps ONE account of each — the alternative was the literal 38 written in
 * two files, which is the kind of duplication the shared-rules tests exist
 * to prevent.
 *
 * The config, the eCFR client, the MCP resources and tool descriptions, the
 * export and the store's schema import the default title as well, so the
 * code names the mission title through this one constant. Two places keep
 * the number itself, and both are contracts rather than a second account:
 * the Title-38 citation prefix in `src/core/citations.ts` (that reader is
 * Title 38's by design) and the browser asset
 * (`src/titan/ui-client.js`), which is served as a standalone file and
 * cannot import this module.
 *
 * The THIRD fact here is the contractor shorthand table, and it is here for
 * the same reason: a word expands in a title, and the rule that decides
 * which title is a title-scoped rule, so it belongs with the scope helpers
 * rather than inside the query interpreter. The query module reads it
 * (`contractorShorthand`); a maintainer who copied the table into
 * `query.ts` would leave the repository with two accounts of where a word
 * expands, which is the duplication this module exists to prevent.
 */

/**
 * The title the store scopes to when a caller names none, and the default a
 * write stamps when a section omits its title. Title 38 (Veterans Benefits)
 * is the product's mission surface; the service search defaults to all
 * stored titles and the other reads name a title or resolve a unique match
 * (multi-title design, 2026-11-13).
 */
export const DEFAULT_TITLE = 38;

// Offline startup uses the published catalog set. Explicit and background sync
// refresh their selection from eCFR. Title 35 is currently reserved.
export const ACTIVE_TITLES = Array.from({ length: 50 }, (_, index) => index + 1).filter(
  (title) => title !== 35,
);

/**
 * The CFR title a read is scoped to: one title number, or the literal `all`
 * (every stored title — a search-only scope; a section read names ONE
 * title, so `all` is refused there).
 */
export type TitleScope = number | 'all';

/**
 * Whether a search in `scope` is read with Title 38's curated reading aids:
 * the claims shorthand ("ptsd", "dic", "A&A") and the clinical mapping.
 *
 * Those tables say what a word means in VETERANS-BENEFITS language. In any
 * other title the same letters are a different word — "dic" in Title 12 is
 * not "dependency and indemnity compensation" — so the aids apply only when the
 * search runs in Title 38 itself. `all` blends every stored title into one
 * list, so it reads the query as written too: a VA reading applied there
 * would return another title's provisions for a meaning the reader never
 * asked about. At the store layer an absent scope is Title 38; the service
 * search always passes an explicit scope (`all` when no title is given), so
 * an omitted title reads the query as written.
 */
export function readsClaimsShorthand(scope: TitleScope | undefined): boolean {
  return scope === undefined || scope === DEFAULT_TITLE;
}

/**
 * One contractor shorthand word: the regulatory phrase it stands for, and
 * the CFR titles in which a search for the word also finds that phrase.
 */
export interface ContractorShorthand {
  /** The phrase the acronym stands for ("cmmc" → "cybersecurity maturity model certification"). */
  readonly phrase: string;
  /** The titles in which a search for the acronym also finds the phrase. */
  readonly titles: readonly number[];
}

/**
 * Contractor shorthand: the abbreviations a federal contractor writes, the
 * phrase each one stands for, and the titles in which a search for it also
 * finds that phrase.
 *
 * WHY THIS FILE EXISTS. The claims shorthand above is Title 38's, and its
 * words mean something else elsewhere ("dic" in Title 12 is not
 * "dependency and indemnity compensation"). The contractor words are the
 * mirror image: each stands for one phrase, and the table has to say WHICH
 * titles, because "cui" is "controlled unclassified information" in Titles
 * 2, 32 and 48 and whatever Title 38 means by it everywhere else. ONE
 * table, read by the query interpreter, so the search and the
 * documentation cannot disagree about where a word expands.
 *
 * Each entry says WHERE the abbreviation is searched as the phrase. The
 * set is curated, not derived from the corpus: "controlled unclassified
 * information" also occurs in a handful of sections of other titles, and
 * the abbreviation is not expanded there. Title 2 is in the `cui` entry
 * on purpose — its regulations write the phrase out and never the
 * acronym (eCFR Title 2 XML of 2026-12-22: the token "CUI" appears
 * nowhere in the title) — so a contractor searching that title for "cui"
 * still finds those provisions.
 *
 * The counts are the eCFR search counts of 2026-12-21 — the sections
 * containing the phrase: "controlled unclassified information" — Title 2:
 * 2, Title 32: 40, Title 48: 45; "cybersecurity maturity model
 * certification" — Title 32: 25, Title 48: 11 (Title 2: 0); "supplier
 * performance risk system" — Title 32: 3, Title 48: 22 (Title 2: 0);
 * "federal contract information" — Title 32: 2, Title 48: 10 (Title 2: 0).
 */
export const CONTRACTOR_SHORTHAND: ReadonlyMap<string, ContractorShorthand> = new Map([
  ['cui', { phrase: 'controlled unclassified information', titles: [2, 32, 48] }],
  ['cmmc', { phrase: 'cybersecurity maturity model certification', titles: [32, 48] }],
  ['sprs', { phrase: 'supplier performance risk system', titles: [32, 48] }],
  ['fci', { phrase: 'federal contract information', titles: [32, 48] }],
]);

/**
 * The phrase a contractor shorthand word stands for in `scope`, or
 * `undefined` when it stands for itself there.
 *
 * The scope must NAME one of the word's titles. `all` blends every stored
 * title into one list, so it cannot know which authority's meaning the
 * reader meant, and an omitted scope is Title 38 at the store layer — so
 * both read the word as written. The claims shorthand keeps its own rule
 * (`readsClaimsShorthand`): that one is Title 38's clinical reading, this
 * one is a per-title contractor reading, and the two tables share no word.
 */
export function contractorShorthand(
  scope: TitleScope | undefined,
  word: string,
): string | undefined {
  if (scope === undefined || scope === 'all') return undefined;
  // A MAP lookup, not a property read: the query word "constructor" is a
  // property of every object, and a plain read would find it there.
  const entry = CONTRACTOR_SHORTHAND.get(word);
  if (entry === undefined) return undefined;
  return entry.titles.includes(scope) ? entry.phrase : undefined;
}
