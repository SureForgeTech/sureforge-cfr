# Cross-title citation links: bounded design (issue #359)

Date: 2026-12-17
Status: design + offline fixture pin only (no runtime change in this packet)

## 1. Problem

Today `extractReferences(text, title)` (`src/core/references.ts`) drops inline citations
that name another title (`48 CFR 52.219-9` inside a Title 12 section). Only same-title
citations become `references[]` on a section read, and `available` only checks the citing
title (`store.hasSection(citation, row.title)`).

A researcher reading a banking rule that cites `48 CFR 52.219-9` (or a VA rule that cites
`5 CFR …` / `20 CFR …`) gets no link at all, even when that target title is indexed locally.
Meanwhile, a bare `§ 4.105` must stay local to the citing title: treating it as a
cross-title lookup would silently swap authorities.

## 2. Goals and non-goals

Goals:

- Follow an **explicit** cross-title citation (`N CFR X.Y`) to the right locally indexed
  provision, or explain precisely why it cannot be opened.
- Never fall back to the citing title for an explicit foreign title.
- Keep bare `§`-form references title-local.
- Distinguish a current-provision link from a historical-provision link so the UI never
  implies an unverified revision match.

Non-goals (kept out of this packet):

- No schema migration or persistent cross-title citation graph. The materialized
  `section_references` table stays same-title (citing-title scoped); reverse `citedBy` and
  `citationSupport` keep their current meaning.
- No change to search ranking or candidate sets.
- No live eCFR fetching on section read; local index only.

## 3. Reader-visible cases

| Case                            | Input in citing text (citing title T_c)                           | Local index                                                              | What the reader sees                                                                                                                                                                                                                                         |
| ------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Available target**            | `48 CFR 52.219-9` (T_c = 12)                                      | Title 48 § 52.219-9 indexed                                              | Link `{ title: 48, citation: "52.219-9", available: true }` opening `getSection("52.219-9", 48)` with heading, path, and dated local index URL (`…/on/<issueDate>/title-48/section-52.219-9`).                                                               |
| **Unindexed or missing target** | `5 CFR 2635.101` (T_c = 12)                                       | Title 5 absent (or section absent)                                       | Disabled link `{ title: 5, citation: "2635.101", available: false }`, explicitly labeled "not in the local index (Title 5)" plus the official eCFR link `https://www.ecfr.gov/current/title-5/section-2635.101`. Never presented as "not found in Title 12". |
| **Multiple parts / titles**     | `1.1` or `48 CFR 4.1` where more than one part holds the citation | Multiple parts in target title (or multiple titles for an untitled read) | Not silently opened to one part. The link stays unresolved with the candidate list (`Title 48, Part 4` / `Title 48, Part 5`) and asks the reader to pick a part (`title=N` plus part-qualified key).                                                         |
| **Bare section reference**      | `§ 4.105` or `§ 4.105` inside Title 12 text                       | Title 12 § 4.105 present; Title 48 § 4.105 also present                  | Scoped to the citing title (Title 12). A bare `§` reference never jumps to another title.                                                                                                                                                                    |

## 4. Smallest read-time implementation

1. **Extraction:** keep `extractReferences(text, title)` returning same-title citations for
   the materialized graph, and add a read-time helper (e.g.
   `extractCrossTitleReferences(text, citingTitle)`) that captures the explicit
   `(\d{1,2})\s+C\.?F\.?R\.?\s*(?:§\s*)?(${SECTION_ITEM})` pairs where `namedTitle !== citingTitle`,
   returning `{ title, citation }[]` deduplicated and capped alongside the existing 50-item cap.
   Use the same flat bounded regex style (no runtime-built RegExp) to stay ReDoS-safe.
2. **Availability check (three-way, reusing existing store reads):**
   - Exact key present (`store.hasSection(citation, targetTitle)`) → `available: true`.
   - No exact key, but `store.partScopedSiblings(citation)` has rows in `targetTitle`
     (the keys `resolveDuplicateCitations` mints, e.g. `4.1 (part 4)`) →
     `available: false`, `candidates: [...]` so the UI offers the part choices rather
     than a false "not in the local index". (An exact-only `hasSection` check would
     misclassify part-disambiguated rows as absent.)
   - Neither exact nor part-scoped rows in `targetTitle` → `available: false` (missing).
3. **Open action:** reuse `service.getSection(citation, targetTitle)` (or
   `getSection(`${targetTitle} CFR ${citation}`)`), which already enforces
   title-vs-argument conflict checks and unique-title resolution.
4. **Presentation:** add a sibling `crossReferences[]` field on `SectionDetail` with
   `{ citation, title, available, candidates? }` so existing same-title `references[]`
   (`{ citation, available }`) consumers remain backward compatible.

## 5. Current vs. historical provisions

- **Current provision read (`getSection`):** the link points into the local index's
  current rows. Its verification link is `sourceUrlAtIndexDate`
  (`…/on/<row.issueDate>/title-<T>/section-<cite>`), which is the local index's issue date,
  not a live fetch.
- **Historical provision read (`get_section_at` / `historical`):** today
  `historicalSection` receives only `{ ecfr, logger }` (no `Store`) and returns no
  `references[]` at all. If cross-title links are later added to that surface, they must
  be computed at the presentation layer from the already-fetched text using the same pure
  extractor (or by injecting a read-only store into the presentation path). eCFR
  point-in-time reads serve the revision in force on the requested date, and the local
  index has no per-date snapshot of other titles, so any such link must be labeled as a
  **current local-index link** (or a dated eCFR selector URL for the requested date,
  labeled as a selector, not a verified stamp). It must never imply that the locally
  indexed target text was the revision in force on the historical date.

## 6. Offline fixture pin

`test/cross-title-links.test.ts` pins these cases offline against `CFRService` and
`extractReferences` using a fixed fixture issue date (`2026-01-01`):

- available foreign target opens with its own title and dated URL;
- explicit foreign title never resolves to the citing title (both an unindexed title,
  `5 CFR 2635.101`, and a missing section in an indexed title, `48 CFR 2635.101`);
- bare `§` reference stays title-local (`citing.references` marks `52.219-9` available in
  Title 12, and Title 12's `52.219-9` records `citedBy: ["1026.17"]`, while Title 48's
  `52.219-9` records no inbound edge);
- part-disambiguated target (`48 CFR 4.1` vs stored `4.1 (part 4)` / `4.1 (part 5)`) is
  pinned as `hasSection === false`, `partScopedSiblings` naming both parts, and
  `getSection("48 CFR 4.1")` refusing with the part-scoped guidance;
- untitled ambiguous citation across titles is refused with explicit title choices;
- `sourceUrlAtIndexDate` carries the fixture issue date.
