# GAO bid-protest decision links for the #442 pilot — 2026-12-26

> Research aid, not legal advice. Later decisions may have changed this. Read the official decision.

## Scope

- **Source:** GAO bid-protest decisions on www.gao.gov. Links only.
- **Forum label on every entry:** `GAO bid protest decision`.
- **Clauses:** the ten FAR and DFARS clauses named in the owner's approval on
  issue #138 (comment of 2026-12-26).
- **Per clause:** at most three decisions, newest first.
- **One row per decision:** clause, case name, docket number, forum, decision
  date, link to the official copy on www.gao.gov, and a column for the link
  check that a person has not done yet.

## Confirmed decisions

| Clause | Case name | Docket number | Forum | Decision date | Official copy on www.gao.gov | Link opened by a person |
| ------ | --------- | ------------- | ----- | ------------- | ---------------------------- | ----------------------- |

Every row carries the forum label `GAO bid protest decision`.

No decision is confirmed in this version of the list. The table has no rows
because no GAO page could be read from the environment this run was made in:
no decision's own text was read, so no clause number was seen in it. Nothing
here was recorded from a search result, a snippet, or from memory. The
"Link opened by a person" column is empty for every entry, because there are
no entries.

## Clauses in this pilot

| Clause             | GAO decisions confirmed |
| ------------------ | ----------------------- |
| FAR 52.204-7       | None confirmed          |
| FAR 52.212-1       | None confirmed          |
| FAR 52.212-2       | None confirmed          |
| FAR 52.215-1       | None confirmed          |
| FAR 52.217-5       | None confirmed          |
| FAR 52.219-14      | None confirmed          |
| FAR 52.219-28      | None confirmed          |
| FAR 52.222-46      | None confirmed          |
| DFARS 252.204-7012 | None confirmed          |
| DFARS 252.204-7024 | None confirmed          |

All ten clauses have none confirmed, for the one reason given under
[How the decisions were found](#how-the-decisions-were-found).

## How the decisions were found

The method this pilot is approved to use, in the order it runs:

1. For each clause, run GAO's bid-protest search with the clause number:
   <https://www.gao.gov/legal/bid-protests/search>.
2. Open each result's official copy on www.gao.gov and read it.
3. Record a decision only where the clause number appears in that decision's
   own text. A search result, a snippet or recollection is not a record.
4. Keep the three newest confirmed decisions for the clause; keep fewer where
   fewer are confirmed; keep the clause with none confirmed.
5. Write the row from what the text supports: case name, docket number, forum,
   decision date, link.

What happened in this run: **no GAO page was read.** Every reader available
here failed before it returned a page:

| Reader                                                                              | Result                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The session's web reader, asked for <https://www.gao.gov/legal/bid-protests/search> | Refused before the request ran: `PERMISSION_CONFIRMATION_UNAVAILABLE: web_fetch requires the user's confirmation, but confirmation is not available right now.`                                  |
| The workspace egress allowlist, asked for <https://www.gao.gov/>                    | HTTP 403 with the body `{"error": "refused by the workspace allowlist"}`. The same refusal for `gao.gov`, `www.usgao.gov` and `http://www.gao.gov/`.                                             |
| The in-app Browser, asked for the same search page                                  | No browser to run: `Chrome executable not found: Chrome for Testing is unavailable (CHROME_FOR_TESTING_UNSUPPORTED: no Chrome for Testing build for linux-arm64) and no local Chrome was found`. |

Pages read on gao.gov in this run: **0**.

Pages that could not be read: the bid-protest search page, and for every
candidate decision its product page and its decision PDF, for all ten clauses.
No third-party or commercial copy of any decision was used, and no copy of a
decision was used as proof of anything.

## The list is short and not complete

This list is short and it is not complete. It holds at most three decisions
per clause, the newest ones that could be confirmed, and it does not hold
every GAO decision that cites the clause. In this run it holds no decisions at
all, because no GAO page could be read. A run from an environment that can
reach gao.gov should replace this list with confirmed entries and keep this
paragraph.

## Removing an entry when GAO corrects or withdraws a decision

- Before a new version of this list is published, every recorded link is
  re-opened.
- If the decision behind a link was corrected or withdrawn, that entry is
  removed from the next version of the list.
- A link that does not open is removed, not left in the list.
- The forum label and the notice stay on every entry that remains.

These steps come from issue #442 and from the design note in draft pull
request #473, "The smallest pilot after a yes". That design note recorded on
2026-12-26 that no GAO page stating how a corrected or withdrawn bid-protest
decision is published was found. That finding was not re-checked in this run,
because no GAO page could be read.

## Link check

No person has opened any link in this document. The "Link opened by a person"
column is empty for every entry, and no link has been checked.

- Links listed in this document: 0
- Links opened by a person: 0
- Error count (links that did not open): **0**, out of 0 links checked

After a person opens every link, record the error count on this line and fill
the "Link opened by a person" column.

## Sources

- [S1] Owner's approval of the pilot, comment on issue #138 of 2026-12-26 —
  <https://github.com/SureForgeTech/sureforge-cfr/issues/138#issuecomment-8100615454>
  (read in this run; it names the ten clauses, the forum label and the notice)
- [S2] Issue #442, "Pilot: link a clause to the official decisions that cite it"
  — <https://github.com/SureForgeTech/sureforge-cfr/issues/442> (read in this run)
- [S3] Draft pull request #473, "Part of #442: the design note on decision
  sources for the clause-to-decision pilot", design note
  `docs/research/decision-sources-2026-12-26.md` —
  <https://github.com/SureForgeTech/sureforge-cfr/pull/473> (read in this run)
- [G1] GAO, Bid Protests: Search Decisions & Docket —
  <https://www.gao.gov/legal/bid-protests/search> (**not read in this run**;
  refused by the workspace allowlist)

**Reachability.** `www.gao.gov` is outside this workspace's egress allowlist:
the allowlist answered every gao.gov request with HTTP 403 and the body
`{"error": "refused by the workspace allowlist"}`. `www.govinfo.gov` and
`www.ecfr.gov` were reachable from the sandbox in this run; `www.gao.gov`
was not. No GAO page was read, so nothing in this document rests on a GAO
page.
