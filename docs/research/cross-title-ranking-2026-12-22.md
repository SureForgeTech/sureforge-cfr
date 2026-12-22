# Cross-title ranking re-analysis (issue #431) — 2026-12-22

The 2026-12-21 live four-title run recorded on #358 showed a `multititle`
score of exact 2/8 and recall@5 3/8, and the frozen Title 38 `dev` set
dropping to exact 19/29, recall@5 24/29 on the same index. This note
separates genuine ranking regressions from measurement artifacts before any
ranking change is considered.

## Index and commands

A fresh four-title index was synced on 2026-12-22 from eCFR (issue date
`2026-12-18`), and every title's corpus receipt matched under
`cfr-free verify --title all`:

| Title | Sections | Appendices |
| ----: | -------: | ---------: |
|    12 |    7,197 |        282 |
|    32 |    3,640 |        132 |
|    38 |    2,953 |         17 |
|    48 |   11,549 |         15 |

```bash
CFR_TITLES=12,32,38,48 CFR_INDEX_PATH=/tmp/cfr-live-multititle.sqlite node dist/cli.js sync
CFR_INDEX_PATH=/tmp/cfr-live-multititle.sqlite npx tsx test/fixtures/retrieval/run.ts dev
```

## Results on the same index

The frozen `dev` set, evaluated through `CFRService.search` and scored on
bare citation keys (29 answerable queries, 1 genuine no-answer):

| Scope                                        | Exact     | Recall@5  | MRR        | No-answer violations |
| -------------------------------------------- | --------- | --------- | ---------- | -------------------- |
| No title (all)                               | 19/29     | 24/29     | 0.7184     | 1/1                  |
| Title 38 selected                            | **23/29** | **28/29** | **0.8592** | 1/1                  |
| Recorded Title 38-only baseline (2026-10-21) | 21/29     | 28/29     | 0.8276     | 1/1                  |

With Title 38 selected, the set performs at or above its recorded baseline.
Every unscoped miss that disappeared under scoping was caused by the
documented all-titles semantics, not by a ranking defect:

- `SMC`, `A&A`: the curated claims shorthand expands only in a Title 38
  search (SPEC §4.1). Unscoped, the words are searched as written and match
  other titles; scoped, `SMC` reaches `3.350` and `A&A` reaches `3.504`.
- `va loan underwriting guidelines`: unscoped, Title 12 banking provisions
  outrank the Title 36 loan provisions; scoped, `36.4340` and `36.4206` are
  in the top five.
- `how is hearing loss rated`: scoped, `4.85` is the first hit.

The two sets that still miss under scoping (`table of amendments title 38`
appendix vocabulary, and the no-answer case) also miss on the Title 38-only
baseline, so they are not multi-title regressions.

The `multititle` set's live misses are fixture-calibrated expectations, not
ranking evidence: its expected provisions were chosen from a 6-section
synthetic fixture (for example `12:1026.17` for "open-end credit", while the
live § 1026.17 is not the provision that phrase describes). The no-answer
`tricare enrollment forms` expectation is stale for the same reason: Title 32
Part 199 genuinely contains TRICARE rules once Title 32 is indexed.

## Conclusion

No cross-title ranking regression was found: with the documented Title 38
workflow (Title 38 selected) the frozen set matches its baseline, and the
unscoped drop is the designed effect of the all-titles scope, not a ranking
change to make. Two residual limits remain, both pre-existing and recorded
rather than fixed here:

- The OR-tier candidate set returns hits for almost any query, so a
  no-answer query still answers 1/1 on both scopes (a SPEC §4.1 design
  property; changing it is a ranking-contract change that needs its own
  measured proposal).
- The `multititle` query set's expectations should be recalibrated against
  the live corpus before it is used as a ranking instrument.
