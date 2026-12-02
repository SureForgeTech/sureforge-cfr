# Handoff: "next five features" series (cfr-next5-series)

**Status:** complete — every pull request of the series is merged into `main`.
**Next step:** nothing pending for this series. The two documented follow-ups
below belong to future work and are recorded in PR #262's body.

## Goal

Ship the "next five features" series: offline snapshot comparison in the CLI,
per-title sync scope, receipt-based verification, citation-support diagnostics,
title-scoped wire surfaces, and the default-title corrections that followed the
wire work. Six pull requests in total.

## What was delivered

| PR   | Title                                                                    | Reviewed head → merged head | Merged (UTC)         | Squash commit on `main` |
| ---- | ------------------------------------------------------------------------ | --------------------------- | -------------------- | ----------------------- |
| #253 | feat(cli): compare stored snapshots offline                              | `eefb61ae` → `f823ba8d`     | 2026-11-18T22:15:11Z | `629123bb`              |
| #255 | feat(sync): sync each configured CFR title into its own scope            | `d7986daf`                  | 2026-11-18T21:46:55Z | `df62e601`              |
| #256 | feat(cli): verify an index or snapshot against its corpus receipt        | `4b071dd4` → `3cd51d4b`     | 2026-11-18T22:37:50Z | `5fdcdf63`              |
| #257 | feat(sections): expose structural citation support diagnostics           | `b887ad96` → `ad1bff4f`     | 2026-11-18T22:17:24Z | `032978ac`              |
| #258 | feat(wire): scope search and section reads to one CFR title              | `c7fb693a` → `3d483ddc`     | 2026-11-19T00:19:36Z | `d5d3ac43`              |
| #262 | fix(titles): one account of the default title; cover the multi-title pin | `d8f0986`                   | 2026-11-19T06:05:33Z | `623221f8`              |

Where the merged head differs from the reviewed head: #253's and #257's merged
heads are clean merges of `main` into the branch, which keep the review; #256's
decisive verdict covers its merged head `3cd51d4b`, which added tests after the
earlier reviewed head.

#253, #255, #256 and #257 were merged by the operator. #258 was merged after
the operator's fixes on the branch (`a7085992`, `ced1ae47`, `3d483ddc`). #262
was merged after four review rounds on successive heads.

## Reviews

- #253, #255, #256, #257: independent reviews on the exact heads, no unresolved
  P0 or P1.
- #258: four blocking reviews on successive heads, each carrying one P1 —
  cross-title pinning in the scoped search read (`c7fb693a`), the untitled-read
  fallback (`a7085992`), the web UI copy block naming Title 38 for another
  title's provision (`ced1ae47`), and reference extraction dropping a
  citation's own title (`3d483ddc`). The operator fixed the first three on the
  branch; a fifth review at the merged head, with no further code change,
  approved with no P0 or P1 findings.
- #262: four rounds on successive heads (`5782c25` → `71da311` → `83bbdc6` →
  `d8f0986`), the last approving with no findings.

## Checks

- Local gate `npm run ci` (format check, lint, actionlint, typecheck, coverage
  tests, build, `scan:audit`) exited 0 on every merged head. The series' final
  run on `d8f0986`: 57 files passed / 1 skipped, 1,208 tests passed / 1
  skipped; statements 96.77 %, branches 90.35 %, functions 98.10 %, lines
  98.11 %.
- GitHub CI was green on every merged head (`quality (22)`, `quality (24)`,
  `security`, `actionlint`), and the `docker` job was green on every merged
  head as well.

## Left open (documented, not blocking)

- The citation parser recognises three-digit part numbers (Title 38), so a
  Title 12 citation such as `12 CFR 1026.1` is not parsed yet — recorded in
  #262's body as the follow-up for the first second title.
- The Markdown export's document header still reads "Title 38" for a file that
  can hold other titles' rows — pre-existing, out of scope, recorded in #262.

## Decisions

- The repository's merge floor (independent fresh-context review of the exact
  head plus green required checks) was met for every pull request; the
  organisation's required-review count did not replace it.
- The session's raw working artifacts (CI logs, patches, run record, review
  packet) are kept on the archive branch `wip/cfr-next5-series` as the
  recovery copy of that session's working state. That branch is an archive,
  not a change to merge; this note is the only part of the session published
  on `main`.
