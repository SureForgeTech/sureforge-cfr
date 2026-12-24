/**
 * The eCFR permalinks this service hands out.
 *
 * WHY THIS FILE EXISTS. CR-16 found the same URL shapes written twice — once
 * in `src/core/service.ts` and once in `src/core/historical.ts` — with
 * different variable names for the same thing. The permalink form is a
 * user-visible contract (`docs/SPEC.md` §6 promises `sourceUrlAtIndexDate` /
 * `sourceUrlAtRequestedDate`), so changing it takes two edits, and missing
 * one silently ships a different URL on one surface.
 *
 * The shapes live here now, once. Both callers use them.
 */

import { upstreamCitation } from './citations.js';
import { DEFAULT_TITLE } from './titles.js';

/** The kind of provision a permalink points at. */
export type PermalinkKind = 'section' | 'appendix';

/** The URL segment eCFR uses for each kind. */
function kindSegment(kind: PermalinkKind): string {
  return kind === 'appendix' ? 'appendix' : 'section';
}

/**
 * The permalink to the CURRENT text of a provision.
 *
 * An appendix has no stable anchor on eCFR's site, so it links to the
 * site's search for the appendix name; a section links to its own page.
 *
 * The citation is the UPSTREAM name: a part-scoped storage key such as
 * `4.125 (part 4)` names an index artifact, and a permalink built from it
 * answers 404. Both builders strip the scope here, once, so no caller can
 * pass a synthetic label into a URL (see `upstreamCitation`).
 *
 * The title is the provision's OWN title (default {@link DEFAULT_TITLE}):
 * eCFR serves every title under its own path, so a permalink that named
 * the wrong title would point at a different provision (or at nothing).
 */
export function sourceUrlFor(
  citation: string,
  kind: PermalinkKind,
  title: number = DEFAULT_TITLE,
): string {
  const encoded = encodeURIComponent(upstreamCitation(citation));
  if (kind === 'appendix') {
    return `https://www.ecfr.gov/search?searchTerm=${encoded}&titles=${title}`;
  }
  return `https://www.ecfr.gov/current/title-${title}/section-${encoded}`;
}

/**
 * Permalink to a U.S. Code section on the Office of the Law Revision
 * Counsel site (the current Code — the granule form names the section
 * directly, with no chapter path to guess). Returns null for titles
 * outside the current U.S. Code range (1-54): those stay source text
 * rather than a guessed destination.
 */
export function uscUrlFor(uscTitle: number, uscSection: string): string | null {
  if (!Number.isInteger(uscTitle) || uscTitle < 1 || uscTitle > 54) return null;
  // A hyphenated composite (`301-552` range, trailing `552-`) is not a
  // single section granule — kept as source text, never a guessed URL.
  if (uscSection.endsWith('-') || /^\d+-\d+$/.test(uscSection)) return null;
  return `https://uscode.house.gov/view.xhtml?req=granuleid:USC-prelim-title${uscTitle}-section${uscSection}&num=0&edition=prelim`;
}

/**
 * The permalink to a provision as it stood at a given issue date.
 *
 * eCFR serves every issue date of every title under `/on/<date>/title-N/…`,
 * so this shape is the same for both kinds. The citation is stripped of its
 * part scope for the same reason as {@link sourceUrlFor}.
 */
export function datedSourceUrlFor(
  citation: string,
  kind: PermalinkKind,
  issueDate: string,
  title: number = DEFAULT_TITLE,
): string {
  const encoded = encodeURIComponent(upstreamCitation(citation));
  return `https://www.ecfr.gov/on/${issueDate}/title-${title}/${kindSegment(kind)}-${encoded}`;
}

/**
 * Permalink to a PART of a title — the page eCFR serves for `Title 48
 * Part 15`.
 *
 * WHY A SEPARATE BUILDER. A part is not a provision: the `section-` shape
 * names one section, so a part permalink built with it would answer 404 —
 * or worse, a reader would be handed a link to a different provision than
 * the one being discussed. The part's own shape is `part-<number>`.
 *
 * The shape is verified against the live site: `…/current/title-48/part-15`
 * serves the part's own page, headed "48 CFR Part 15 — Contracting by
 * Negotiation (FAR Part 15)" (checked on ecfr.gov on 2026-12-23; the page
 * was current as of 2026-12-22).
 *
 * The part number is bound as a value, never as text the caller controls:
 * it is a number the index holds.
 */
export function partSourceUrlFor(part: string, title: number = DEFAULT_TITLE): string {
  return `https://www.ecfr.gov/current/title-${title}/part-${encodeURIComponent(part)}`;
}

/**
 * The same part as it stood at a given issue date.
 *
 * eCFR serves every issue date of every title under `/on/<date>/title-N/…`,
 * so the part keeps the same shape it has today.
 */
export function datedPartSourceUrlFor(
  part: string,
  issueDate: string,
  title: number = DEFAULT_TITLE,
): string {
  return `https://www.ecfr.gov/on/${issueDate}/title-${title}/part-${encodeURIComponent(part)}`;
}
