# Multi-title retrieval packet — offline results (2026-12-20)

The repeatable offline results packet for #358's offline half: the
`multititle` frozen set (PR #400) run against its pinned fixture index,
with per-query ranks, absent-answer behaviour, and corpus dates. The
live full-index run is **pending** (see the last section) — everything
below is a fixture measurement on synthetic sections, not a corpus
score.

## Method (rerun me)

```bash
npx tsx test/fixtures/retrieval/build-multititle-index.ts /tmp/multititle.sqlite
CFR_INDEX_PATH=/tmp/multititle.sqlite npx tsx test/fixtures/retrieval/run.ts multititle
```

Measured 2026-12-20 on `main` @ `42f0abd` (runner/builder from #400),
Node v22.23.5, linux/arm64. The fixture index holds 6 sections across
Titles 38/12/32/48 at issue date `2026-01-01`, with per-title corpus
receipts recorded in meta:

| Title | Sections | Corpus receipt (`title.<N>.corpus_hash`)                           |
| ----- | -------: | ------------------------------------------------------------------ |
| 12    |        2 | `b04159113d35bfc6a1c7882fd158d0a9dec21088c5e3536ff5eff596ef86a717` |
| 32    |        2 | `61b605272cc7ec88f435b38e2f39c4975bdfe7bfee91808ccedc64f0370acd47` |
| 38    |        1 | `b84cff8628f28f8dd9bbfacb74e8b80fa7859b5d71ef321a4a2449c528b95abf` |
| 48    |        1 | `9b3fb1d6aea97eec0e45a33ff2d3e6c57a5b732007c769df614b18e9c59aa1a7` |

(The runner's provenance line reports the legacy Title-38 receipt,
`b84cff…`, matching production semantics for the global key.)

## Results (this run)

Totals: **exact-citation success 8/8, recall@5 8/8, mean reciprocal
rank 1, no-answer violations 0/1** over 9 queries (8 answerable).

Per title (answerable denominators): Title 12 exact 3/3 recall 3/3 ·
Title 32 exact 3/3 recall 3/3 · Title 38 exact 1/1 recall 1/1 ·
Title 48 exact 1/1 recall 1/1.

Per query (rank 1 = top hit; all answerable queries ranked their
expected provision first):

| Query                                   | Scope               | Expected      | Rank                  |
| --------------------------------------- | ------------------- | ------------- | --------------------- |
| `1026.17`                               | title 12            | `12:1026.17`  | 1                     |
| `open-end credit boundary requirements` | title 12            | `12:1026.17`  | 1                     |
| `open-end credit`                       | title 12, part 1026 | `12:1026.17`  | 1                     |
| `70.1`                                  | title 32            | `32:70.1`     | 1                     |
| `discharge review procedures`           | title 32            | `32:70.1`     | 1                     |
| `small business subcontracting`         | title 48            | `48:52.219-9` | 1                     |
| `1.1`                                   | title 32            | `32:1.1`      | 1                     |
| `mental disorder diagnosis criteria`    | title 38            | `38:4.125`    | 1                     |
| `nonexistent zizzleplum topic`          | title 12            | — (absent)    | no hits, no violation |

Notes on what this does and does not prove:

- The cross-title lookalike resolves to the scoped authority under
  scope (`1.1` in Title 32 ranks `32:1.1` first, ahead of the Title 12
  duplicate that an unscoped search also returns).
- The absent-answer case returns zero hits in scope — no confident
  wrong answer on this fixture.
- With 6 sections carrying deliberately distinctive vocabulary, a
  clean sweep is the expected plumbing result. It proves the scoped
  runner path (scope pass-through, authority-keyed expectations,
  per-title aggregates, receipts) — it says nothing about ranking
  quality at corpus scale. The frozen Title 38 sets (dev/holdout/
  fresh) remain the ranking instrument; this set is the multi-title
  plumbing instrument.

## Live corpus run — PENDING (non-Sandbox)

Not measured here: the Sandbox cannot reach eCFR.gov (recorded on
#358's handoff: probe exit 124, `fetch failed`). The remaining step,
for a networked agent on a full local index:

```bash
CFR_INDEX_PATH=<full-index.sqlite> npx tsx test/fixtures/retrieval/run.ts multititle
CFR_INDEX_PATH=<full-index.sqlite> npx tsx test/fixtures/retrieval/run.ts dev
```

Record from that run: index issue date and per-title corpus receipts
(runner provenance + `/health` titles), per-title exact/recall@5,
absent-answer violations, and any query where the expected provision
misses the top 5 — only measured failures there justify a ranking
change, which stays a separate change per #358.
