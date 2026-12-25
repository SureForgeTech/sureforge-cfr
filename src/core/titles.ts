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
