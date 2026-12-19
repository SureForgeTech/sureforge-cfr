# Hosted pilot rehearsal — 2026-12-18

A reproducible **local** rehearsal of a read-only, no-account hosted
preview of the Titan web app, on the current build. No accounts,
domains, billing, telemetry, external publishing, or production
infrastructure were set up. This refresh supersedes the Title-38-only
rehearsal of 2026-10-21 for the multi-title build; it does not replace
the full-corpus measurements tracked in #307.

## What was measured

- **Build:** `46752dd` (`main` after PR #400; the snapshot builder is
  #400's fixture builder). Server: `cfr-free serve` (dist build),
  loopback only.
- **Snapshot:** the pinned multi-title fixture index from #358's
  builder (`test/fixtures/retrieval/build-multititle-index.ts`),
  seeded with 6 synthetic sections across Titles 38/12/32/48, then
  exported as a standalone file, with minimal browse structures seeded
  per title. Index issue date `2026-01-01`; Title 38 corpus receipt
  `b84cff8628f28f8dd9bbfacb74e8b80fa7859b5d71ef321a4a2449c528b95abf`.
  **This is a fixture-scale snapshot (6 sections), not a corpus copy** —
  sizes and timings below prove the serving path, not production
  capacity. Full-corpus size/timing numbers remain #307's live step.
- **Snapshot file size:** 40,960 bytes (SQLite page floor at this
  scale; dominated by fixed schema/FTS pages, not content).

Process: build the snapshot with the builder, then seed per-title
browse structures into its meta (`title.12.structure_json` and
`title.38.structure_json`: minimal title→chapter→part→section node
trees matching the fixture sections — the builder alone stores only
`structure_json: '{}'` per title entries, and `service.browse`
requires a parseable per-title structure, without which browse
answers 404). Point `CFR_INDEX_PATH` at it with
`CFR_TITLES=38,12,32,48` and `CFR_AUTO_SYNC=0`, start `serve`, wait
for `/health`, then take median-of-5 timings per read.

| Read                                       | Median | Response                |
| ------------------------------------------ | -----: | ----------------------- |
| Startup → `/health` ready                  | 354 ms | 200 (wall, spawn→ready) |
| `GET /health`                              | 2.9 ms | 200, 1,254 B            |
| `GET /api/v1/search?q=boundary&title=12`   | 6.2 ms | 200                     |
| `GET /api/v1/sections/48%20CFR%2052.219-9` | 1.1 ms | 200                     |
| `GET /api/v1/browse?title=12`              | 3.7 ms | 200                     |
| `GET /` (app shell)                        | 0.6 ms | 200, 6,718 B            |
| `GET /ui.js`                               | 3.0 ms | 200, 69,518 B           |
| `GET /metrics`                             | 1.9 ms | 200, 3,029 B            |

Timings are loopback medians on the rehearsal machine at fixture
scale. They will grow with corpus size; treat them as smoke evidence
that the read paths are single-digit-ms at this scale, nothing more.

## Routes the preview needs

Browser-facing (GET only, from `src/titan/http-server.ts`):

- `/`, `/ui.js`, `/ui.css`, `/ui-titles.json` — the app shell, script,
  styles, and indexed-title choices for the selectors.
- `/api/v1/search`, `/api/v1/sections/<citation>`, `/api/v1/browse` —
  the reader's three reads (search, provision, browse tree).
- `/api/v1/redline`, `/api/v1/diff` — point-in-time comparisons; these
  fetch upstream eCFR documents on demand, so a hosted preview must
  either allow that egress or expect honest upstream errors.
- `/health`, `/metrics`, `/api/v1` (index), `/openapi.yaml` — operator
  and contract surfaces.
- `/playground` and `/api/v1/vibe/combine` exist on the same server;
  the pilot can leave them unlinked (they are not part of the reader
  journey above). Nothing in the preview needs local-only file
  operations: no export/download-to-disk, no MCP stdio, no sync
  endpoint. Served state is the snapshot file plus its WAL sidecars
  (`-wal`/`-shm`) while the server runs it read-write.

## Stale-data and refresh-failure rehearsal

Two fixture mutations of a snapshot copy, served with
`CFR_AUTO_SYNC=0`:

1. **Stale title:** Title 48's `synced_at` aged to 2000-01-01.
   `/health` reported top-level `status: "stale"`,
   `titles[title=48].stale: true` with its issue date and receipt
   intact, other titles `stale: false` — and search in Title 48 still
   answered (200). The preview keeps serving last-good data and names
   the stale title instead of failing or silently presenting it as
   current.
2. **Offline startup:** with auto-sync off the server starts on the
   saved snapshot alone; nothing is fetched. (With auto-sync on and
   an unreachable upstream, startup refresh failures degrade the same
   way — serve existing, warn — per `ensureIndex`; that path was not
   re-measured here because the Sandbox cannot reach eCFR.)

## How publishing last-good data per title would work

- **Per-title last-good is structural:** sync commits each title in
  its own transaction (SPEC §3); a failed title refresh leaves that
  title's previous rows and receipt untouched while other titles
  advance. Freshness is per title in `/health` (`stale` per title,
  plus issue date and corpus receipt per title).
- **Publish step:** build the next snapshot offline (sync into a
  fresh index file, or `cfr-free export` a standalone copy — export
  copies are the immutable-snapshot format `verify` and snapshot
  comparison read). Stop the serving process (or start the next one
  on the new path — the doc's alternative), then atomically replace
  the served file, clearing any stale `-wal`/`-shm` sidecars from the
  previous snapshot, and restart. Never publish a live WAL database
  directory by copying files individually, and never rename over the
  file while the old process still holds it open.
- **Rollback:** keep the previous snapshot file; rolling back is
  repointing `CFR_INDEX_PATH` at it and restarting. Its per-title
  receipts in `/health` will differ — that difference is the rollback
  evidence.

## Launch and rollback checks

Launch (all must hold before announcing):

1. `GET /health` → `status` is `ready` (or an explicitly accepted
   `stale` with named titles), `missingTitles` empty for the intended
   title set, per-title receipts present.
2. One search, one section read, and one browse per intended title
   return 200 with the expected title/citation.
3. The shell at `/` loads its title choices from `/ui-titles.json`
   matching the snapshot's titles (no selector offering unindexed
   titles).
4. Kill-restart: server restarts against the same snapshot and
   returns to ready without a resync.

Rollback (any one triggers):

1. `/health` reports a title `stale` beyond the operator's accepted
   age, or a receipt differs from the published snapshot's.
2. Any launch read above fails or returns the wrong authority.
3. Startup does not reach ready within the operator's timeout.

Rollback action: repoint at the previous snapshot, restart, re-run
checks 1–2, and record the receipt difference on the rollout issue.

## Path from the hosted page to the local package

The hosted preview is a viewer over a published snapshot. The
self-serve path is the local package: `npm install -g cfr-free` (or
`npx -y cfr-free …`), then `cfr-free sync` builds the reader's own
index and `cfr-free serve` / `cfr-free mcp` expose the same reads
locally with full history. The pilot page should link the docs'
first-run guide rather than embedding install instructions.

## Assumptions and still-unknowns

- Assumes a static host that can run the Node server process (or
  equivalent) with a persistent snapshot file; object-store-only
  hosting without a writable/mountable snapshot path is **not**
  rehearsed and likely does not fit the current file-based store.
- Full-corpus snapshot size, sync wall time, and read timings at
  49-title scale: unknown until #307's live run.
- Concurrent-reader load behaviour beyond loopback smoke: unknown.
- Upstream egress policy for diff/redline on the host: operator
  decision (see routes above).

## Go / no-go checklist for the operator

- [ ] Snapshot built from a recorded commit; issue date + per-title
      receipts recorded from `/health`.
- [ ] Launch checks 1–4 pass on the exact snapshot to be published.
- [ ] Previous snapshot retained for rollback, with its receipt noted.
- [ ] Stale behaviour accepted by name (which titles may be stale,
      for how long) or launch waits for `ready`.
- [ ] Diff/redline egress decision made (allow upstream fetches or
      accept their error surface).
- [ ] No accounts, billing, telemetry, or analytics added for the
      pilot; feedback path is the repo issues.
- [ ] Rollback trigger and owner named before announcing.
