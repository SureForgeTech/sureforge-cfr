# Decision sources for a clause-to-decision pilot (issue #442) — 2026-12-26

## The answer

**Recommended source: GAO bid-protest decisions.** They are where FAR and DFARS
clauses are construed most often, their reuse terms are the clearest of the three
candidates, and one decision is one official PDF at one stable link — so a pilot
can be a checked list of links instead of a new subsystem.

**The question for the owner, to post on #138:**

> Do you approve one source for a pilot under #442: **GAO bid-protest decisions**
> from gao.gov, link-only, at most 10 FAR/DFARS clauses, each entry labelled
> "GAO bid protest decision", with the notice "Research aid, not legal advice.
> Later decisions may have changed this. Read the official decision."?
> **Yes or no.**
>
> If no: name one of the other two candidates in the table below, and this note is
> reworked around it.

A "yes" approves one source, one pilot and one notice. It is not a decision to
ship decisions in search results; that needs its own ticket and its own SPEC
change.

## Why GAO

1. **It is the forum where the clauses get read.** A GAO protest is decided on
   the solicitation and award, so a decision about a clause almost always quotes
   or interprets it. "Which decisions cite this clause" is answerable for every
   clause in the pilot.
2. **The reuse terms are unambiguous.** GAO says its products and website content
   "are not protected by copyright law in the United States and may be copied
   and distributed in their entirety without permission from GAO", and asks only
   that GAO be cited as the source. [G1]
3. **One decision, one link.** Each decision is a PDF under the docket number
   [G6] with a product page [G5]. A person can open and check every link, which
   is what #442 asks for.
4. **Privacy is handled before publication.** GAO publishes the public version of
   a decision and omits protected information [E1] [H4]; the file a pilot links
   to is already redacted [G8]. The pilot links rather than republishes and
   inherits no privacy duty.
5. **Its weight fits in one sentence.** GAO decisions bind the protested agency
   in that case and are not binding precedent elsewhere — GAO's own report to
   Congress says so [G7].

## The candidates

Every source below was read on **2026-12-26**; the numbered links are in
[Sources read](#sources-read-on-2026-12-26). A cell that says _not checked_
names what was not read. Nothing here is filled in from memory.

| Point                      | GAO bid-protest decisions                                                                                                                                                                                                             | Federal Circuit and Court of Federal Claims opinions on GovInfo (USCOURTS)                                                                                | ASBCA and CBCA decisions                                                                                                                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reuse terms                | Not copyright-protected in the US; may be copied and distributed in full without permission. Cite GAO as the source. [G1]                                                                                                             | Generally public domain under 17 U.S.C. § 105, but third-party material inside a publication may still be protected. [H3]                                 | US Government work, generally public domain. No separate licence page for either board was found — **not checked**.                                                                                            |
| Official access method     | Keyword search over published decisions plus the docket [G3]; each decision is a PDF and a product page [G5] [G6]. No bulk feed or API found.                                                                                         | Search and browse plus documented package and granule IDs, a public API and bulk data; opinions are text-searchable. [H2]                                 | Per-board year indexes with decision tables and PDF files [A1] [B1]. No bulk feed or API found.                                                                                                                |
| Update pattern             | Decisions appear as issued; the recent-decisions list shows several a day and the docket is updated once a day. [G3] [G4]                                                                                                             | GPO hosts the collection for the Administrative Office of the U.S. Courts; holdings run from April 2004, text-searchable under the E-Government Act. [H1] | ASBCA publishes at least 10 days after the decision date, sometimes weeks later [A1]; CBCA posts a dated table by year [B1].                                                                                   |
| Corrections and removals   | **Not checked:** no page on gao.gov was found that states how a corrected or withdrawn bid-protest decision is published. Documented: the public version omits protected information [E1]; GAO does not publish most dismissals [G3]. | GPO can remove an opinion only at the direction of the AOUSC; the collection page says exactly that. [H1]                                                 | ASBCA re-issues a decision as a three-judge precedential decision with "minor, non-substantive edits" [A4]; otherwise a corrected file is posted. CBCA's table marks each item "Decision" or "Dismissal" [B1]. |
| Privacy risk               | Low if the pilot only links: the published PDF is already the redacted public version. [G8]                                                                                                                                           | Low for published opinions, which are public records, but party names and contract data can appear; link only.                                            | Low if the pilot only links: both boards publish redacted versions marked "DOCUMENT FOR PUBLIC RELEASE" and subject to a protective order. [A4] [A3]                                                           |
| Weight the decisions carry | Binding on the protested agency in that case only; not binding precedent elsewhere. [G7]                                                                                                                                              | Binding law where the opinion is published precedent. A Federal Circuit opinion marked nonprecedential is not, so a pilot must say which kind it holds.   | Final and binding on the parties in that dispute, appealable to the Court of Federal Claims. ASBCA decisions are precedential only when issued as a three-judge decision, so a pilot must say which. [A4]      |

## How decisions stay apart from CFR text and search results

- **A decision is not a provision.** Today `refs` and `citedBy` are CFR-to-CFR
  edges — `src/core/references.ts` extracts `§ 4.105` and
  `48 CFR 52.219-9` shapes from regulatory text. Nothing there points at a
  decision, and the pilot must not reuse those fields for one.
- **A separate store.** Decision entries live in their own file or table, keyed by
  forum plus docket number (GAO B-417105, ASBCA No. 63149, CBCA No. 8722). Those
  keys are not CFR-shaped, so a decision can never be mistaken for a section.
- **Separate surfaces.** A decision never appears as a regulation search hit, in
  `get` output, or inside a citation check. The provision page shows a separate
  "Decisions citing this clause (research aid)" block into the decision store,
  and every entry carries its forum label.
- **One kind of text only.** A pilot shows the citation, the forum, the date, the
  case name and the link. Nothing is copied out of a decision into a regulation
  record.

## What the pilot would not claim

- Not legal advice, and not a statement that a decision is still good law.
- No prediction of any outcome, and no summary, digest, headnote or paraphrase of
  what a decision held.
- No commercial research content of any kind — no headnotes, no star pagination,
  no editorial annotations, no private-reporter page numbers. Only the text the
  court, board or agency wrote.
- No claim that a decision is the law of the clause, or that the clause means what
  the decision said.
- The notice on every entry: "Research aid, not legal advice. Later decisions may
  have changed this. Read the official decision."

## The smallest pilot after a yes

Ten clauses, one source, one document. No code, no schema change, no SPEC
change, no crawl.

1. **Clauses.** The owner names 10 FAR/DFARS clauses, or a rule for picking them.
   For each clause the pilot records _every_ GAO decision found that cites it; a
   clause with none is recorded as "none found" rather than dropped.
2. **Finding them.** For each clause, run GAO's keyword search on the clause
   number, open each result and confirm in the decision text that the clause is
   cited. Record only what the text supports.
3. **One entry per decision.** Clause, case name, docket number, forum label
   ("GAO bid protest decision"), decision date, link to the official copy.
4. **Check every link.** A person opens every link and the error count is
   published with the pilot. A link that fails is removed, not left to rot.
5. **Corrections.** Before a new version is published, each recorded link is
   re-opened; if the decision was corrected or withdrawn, the entry is removed
   from the next index, as #442 asks.
6. **Delivery.** A checked link list in `docs/research/`, with the notice above
   and the link-check count. Wiring decisions into search is a separate ticket
   needing its own SPEC change and its own review.

This keeps #442's "design note first, no code" rule and #138's defer intact:
nothing is scraped, ingested, indexed or migrated.

## What would change the recommendation

- If the owner wants **binding precedent** rather than construction practice, the
  Federal Circuit's published opinions are the relevant source, and GovInfo is the
  only candidate with a documented API — a bigger pilot, with a
  precedential/nonprecedential distinction to carry.
- If the owner wants **machine-scale coverage** of many clauses, GovInfo's
  documented API and bulk data beat hand-run searches, and the pilot should be
  designed as a sync rather than a checked list.

Either way, the answer to the question above is one source and a yes or a no.

## Sources read on 2026-12-26

- [G1] GAO, Copyright & Terms of Use — <https://www.gao.gov/copyright>
- [G3] GAO, Bid Protests: Search Decisions & Docket —
  <https://www.gao.gov/legal/bid-protests/search>
- [G4] GAO, Recent Bid Protest Decisions —
  <https://www.gao.gov/legal/bid-protests/recent>
- [G5] GAO, decision product page B-420504 —
  <https://www.gao.gov/products/b-420504>
- [G6] GAO, decision PDF B-417105 — <https://www.gao.gov/assets/b-417105.pdf>
- [G7] GAO-16-270SP, Bid Protest Annual Report to Congress —
  <https://www.gao.gov/assets/gao-16-270sp.pdf>
- [G8] GAO, decision PDF B-401923 (public version under protective order) —
  <https://www.gao.gov/assets/b-401923.pdf>
- [H1] GovInfo, United States Courts Opinions collection —
  <https://www.govinfo.gov/app/collection/USCOURTS/>
- [H2] GovInfo, United States Courts Opinions help —
  <https://www.govinfo.gov/help/uscourts>
- [H3] GovInfo, About Us (public domain and copyright policy) —
  <https://www.govinfo.gov/about>
- [H4] 4 CFR 21.12, annual CFR print (GovInfo) —
  <https://www.govinfo.gov/content/pkg/CFR-2025-title4-vol1/pdf/CFR-2025-title4-vol1-sec21-12.pdf>
- [E1] eCFR, 4 CFR part 21 — <https://www.ecfr.gov/current/title-4/part-21>
- [A1] ASBCA, Decisions (2023 index and publication note) —
  <https://www.asbca.mil/Decisions/decisions2023.html>
- [A3] ASBCA, Freedom of Information Act — <https://www.asbca.mil/FOIA/>
- [A4] ASBCA, Lockheed Martin Aeronautics decision (redacted public version) —
  <https://www.asbca.mil/Portals/143/Decisions/2023/20230119--63149%2063150%20Lockheed%20Martin%20Aeronaut_Redacted-1.pdf>
- [B1] CBCA, Contract Disputes Act Cases — <https://cbca.gov/decisions/cda-cases.html>

**Reachability.** `www.govinfo.gov` and `www.ecfr.gov` were reached directly
from the sandbox. The sandbox shell could not reach `www.gao.gov`,
`www.asbca.mil`, `cbca.gov`, `www.cbc.va.gov` or `www.cafc.uscourts.gov`;
those pages were read through the session's web reader, which returned each
page's own text at the URL above. **Not read at all:** any GAO page stating how a
corrected or withdrawn bid-protest decision is published, any separate
reuse-terms page for ASBCA or CBCA, and the Federal Circuit's own site, which
this comparison did not need.
