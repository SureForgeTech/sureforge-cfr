# M8 decision: corpus and platform expansion (issue #138) — 2026-12-22

## Decision

**Defer.** No expansion beyond the CFR is implemented or authorized by this
record: no observed task needed material outside the CFR, there is no
user-demand evidence in the repository's demand channel (GitHub issues and
discussions), and there is no operator scope approval. Per #138's acceptance criteria,
recording a defer means no scraping, ingestion, schema migration or
authentication work happens under this ticket.

One half of M8 is already decided and delivered: indexing other **CFR
titles** was approved in November, and a sync now covers all active titles by
default (`CFR_TITLES`). Title 38 stays the default serving surface
(`ROADMAP.md` keeps that specialization). This brief covers what remains:
material **outside** the CFR.

## Demand evidence (checked 2026-12-22)

The repository's demand channel is GitHub issues and discussions, as
`ROADMAP.md` records after the practitioner study was dropped (2026-11-13).

- Issues requesting non-CFR material: none from a user. **#336** (closed) is
  a vendor offering an API for regulations, statutes and case law, and the
  operator-authored scope notes on **#359** and **#399** point statutes back
  to this decision; neither is a user request.
- Discussions: none exist (discussions are not enabled on the repository).
- No recorded task in #372's five-task benchmark or #358's retrieval sets
  needed a statute, a manual or a decision that the CFR text plus its
  authority notes could not supply.

That is the whole evidence base. It supports "no demand observed", not "no
demand exists" — a small public repository simply has little signal.

## Candidates and what adopting one would take

Every candidate below is a **different kind of authority** and must stay
labeled as such; mixing statutes, manuals and decisions into one unlabeled
answer is an explicit non-goal of #138 and of `ROADMAP.md`.

| Candidate                 | Authoritative source                                                                                        | Access / reuse                                                         | Update model                                                    | What it adds over the CFR                                                                                           | Main risks                                                                                                                                                                |
| ------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| U.S. Code (statutes)      | OLRC, `uscode.house.gov` (checked reachable 2026-12-22)                                                     | U.S. Government work, public domain (17 U.S.C. § 105)                  | Annual edition plus supplements; release points during the year | Statute text behind the authority notes the reader already shows (today only linked externally through `uscUrlFor`) | Amendment dates and edition/supplement identity; a statute section number (`5 U.S.C. 552`) is not a CFR citation, so it needs its own namespace and store keys            |
| M21-1 adjudication manual | VA KnowVA knowledge base (the former `benefits.va.gov/WARMS/M21_1.asp` redirects there; checked 2026-12-22) | Public U.S. Government work                                            | Revised continuously, versioned manual sections                 | The VA's own adjudication procedure next to the regulation it applies                                               | It is _guidance_, not law: quoting it as authority would misstate its weight; its hierarchical manual citations (e.g. IV.ii.2.B) must never be misparsed as CFR citations |
| BVA decisions (case law)  | `bva.va.gov` (checked reachable 2026-12-22)                                                                 | Public decisions; single-judge decisions are generally nonprecedential | Large rolling volume                                            | Worked examples of regulations applied                                                                              | Volume and storage, claimant privacy (redaction), nonprecedential weight, docket-number identity unrelated to CFR citations                                               |

The reachability checks above are HTTP checks made today; they say the hosts
answer, not that a particular dataset or license term is unchanged.
Maintenance cost is the combination of each row's update model and risks:
statutes need edition/supplement tracking, the manual needs continuous
re-sync and a guidance label, and decisions need volume storage, redaction
and nonprecedential labeling.

## What a measurable pilot would need before any implementation

1. A real task where a CFR-only answer fails or costs a manual copy step,
   recorded on an issue.
2. Operator scope approval for that one source, with the authority label and
   the reuse terms verified on the day.
3. A fixture-first slice with fidelity tests for that source's own identity
   (never resolving a statute or manual number to a same-number CFR section),
   plus the schema decision it implies (index tables keyed by source, or a
   separate file per source).

## Revisit triggers

- Repeated user requests (two or more, on GitHub) where the CFR answer is
  demonstrably incomplete.
- An operator decision to approve one source for a pilot.
- A concrete integration that already supplies the source under verified
  terms (#336 is the only such offer so far).

## Proposed SPEC change

None now. A SPEC change is proposed only with an operator-approved pilot, in
the same reviewed diff as its implementation.
