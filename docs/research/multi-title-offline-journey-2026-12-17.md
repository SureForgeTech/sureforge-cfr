# Offline multi-title researcher journey (issue #360)

Date: 2026-12-17
Base: `0ac8488` (after #377 all-active defaults, #375 CLI `--title`, #364 cross-title conformance)

## Goal

Show that a researcher can go from a query to a shareable, verifiable citation using a saved local SQLite index and **zero network calls**, after the repository switched its default sync/search scope to all active titles (#377).

## Why an explicit title scope is required offline

Since #377, `cfr-free search` / `serve` treat **all active eCFR titles** as the configured scope when `CFR_TITLES` is unset. On startup, `ensureIndex` checks readiness for every configured title; a saved index holding only Titles 38, 12, and 48 is missing the other 46 configured titles, so with the default `CFR_AUTO_SYNC=1` startup attempts to fetch them from eCFR.

For an offline saved index, pin the titles it holds and disable auto-sync:

```bash
export CFR_INDEX_PATH=./evidence-copy.sqlite
export CFR_TITLES=38,12,48
export CFR_AUTO_SYNC=0
```

## Automated journey (`test/multi-title-journey.test.ts`)

The test builds a pinned 3-title index dated `2026-01-01` (Title 38 § 4.125, Title 12 Part 1026 § 1026.17, Title 48 Part 52 § 52.219-9, and a part-disambiguated duplicate `4.1 (part 4)` in Title 48) with real per-title corpus receipts, then exercises the public entry points:

1. **CLI find → export → verify:**
   - `cfr-free search subcontracting --json` returns the Title 48 hit (`title: 48`, `citation: "52.219-9"`).
   - `cfr-free export ./evidence-copy.sqlite` writes a standalone snapshot.
   - `cfr-free verify ./evidence-copy.sqlite --title all` exits 0 with `corpus receipt: match` for Titles 38, 12, and 48.
2. **Web app open + copy dated citation:**
   - `GET /` serves the shell with the `#search-title` selector, and `GET /ui.js` serves the script that composes `#citation-block` (`Verify at the indexed revision: …`). The DOM/copy behavior itself is pinned by the VM harness in `test/ui.test.ts` (`UI copy-a-citation`).
   - `GET /api/v1/search?q=52.219-9` returns the Title 48 hit.
   - `GET /api/v1/sections/48%20CFR%2052.219-9` returns `title: 48`, `citation: "52.219-9"`, `issueDate: "2026-01-01"`, heading `"Small business subcontracting program."`, and the dated permalink `https://www.ecfr.gov/on/2026-01-01/title-48/section-52.219-9` — the exact fields `fillCitationBlock` renders as `48 C.F.R. § 52.219-9 — Small business subcontracting program. (issue date 2026-01-01)` plus `Verify at the indexed revision: https://www.ecfr.gov/on/2026-01-01/title-48/section-52.219-9`.
3. **Missing or stale evidence stays visible:**
   - The part-disambiguated duplicate `48 CFR 4.1 (part 4)` reports `sourceUrl: null` with a `sourceUrlGap` explaining that no exact official link exists.
   - `48 CFR 2635.101` fails with a Title-48-scoped not-found error rather than resolving to another title.
   - When Title 48's `synced_at` ages past `CFR_MAX_AGE_DAYS`, the section read sets `indexStale: true` with a `notice`. `service.health()` (and the MCP `health` tool) reports per-title `titles[title=48].status: "stale"` while Title 38 stays `"ready"`; HTTP `GET /health` spreads `service.status()`, so its `titles[]` entries carry `stale: true` (no per-title `status` field) and the top-level `status` is `"stale"`.
4. **Offline startup guard:** with Title 48 aged past `CFR_MAX_AGE_DAYS`, `ensureIndex` with `CFR_AUTO_SYNC=0` starts `'fresh'` (complete-but-stale contract) without ever constructing an eCFR client; with `CFR_AUTO_SYNC=1` the same stale title does trigger the sync client factory (degrading to `'stale'` when the offline sync fails).

## Repeat with networking disabled

Online prerequisite (once, before disconnecting): `npm ci`.

Offline run:

```bash
npx vitest run test/multi-title-journey.test.ts test/ui.test.ts
```

Expected outcome: both files pass (4 journey tests + the UI suite), with no outbound network calls. The journey seeds its own temporary 3-title store under the OS temp directory and deletes it afterward; no `./evidence-copy.sqlite` file is left in the working tree. To inspect a snapshot manually offline, first run `cfr-free export ./evidence-copy.sqlite` against an existing local index, then set `CFR_INDEX_PATH=./evidence-copy.sqlite`, `CFR_TITLES=38,12,48`, and `CFR_AUTO_SYNC=0`.

Live 49-title corpus measurements (#307, #358) and live web workflow measurement (#372) require eCFR network access and are tracked separately for a non-Sandbox environment.
