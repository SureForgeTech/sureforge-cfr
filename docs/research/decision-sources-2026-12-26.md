# Decision sources for a clause-to-decision pilot (issue #442) — 2026-12-26

## The answer

**Recommended source: GAO bid-protest decisions.** They are where FAR and DFARS
clauses are construed most often, their reuse terms are the clearest of the three
candidates, and one decision is one official PDF at one stable link — so a pilot
can be a checked list of links instead of a new subsystem.

**The owner's answer, on [#138](https://github.com/SureForgeTech/sureforge-cfr/issues/138)
(2026-12-26):** _"yes, build the short list of GAO decision links."_ That approves
one source — **GAO bid-protest decisions** from gao.gov, link-only, at most 10
FAR/DFARS clauses, each entry labelled "GAO bid protest decision", with the
notice "Research aid, not legal advice. Later decisions may have changed this.
Read the official decision." — and it has been carried out as the short link list
in `docs/research/gao-decision-links-2026-12-26.md` (pull request #474).

Nothing beyond that link list is approved. The owner recorded that this
"approves nothing else outside the CFR: no decisions in search results, no
schema change and no bulk download", and that #442 still needs a person to open
every link and record the error count. Wiring decisions into search results
remains a separate ticket needing its own SPEC change and its own review.

## Why GAO

1. **It is the forum where the clauses get read.** A GAO protest is decided on
   the solicitation and award, so a decision about a clause almost always quotes
   or interprets it. "Which decisions cite this clause" is answerable for every
   clause in the pilot.
2. **The reuse terms are unambiguous.** GAO says its products and website content
   "are not protected by copyright law in the United States and may be copied
   and distributed in their entirety without permission from GAO", and asks that
   GAO be cited as the source of the information or material used. [G1]
3. **One decision, one link.** Each decision has a product page and a PDF under
   its docket number [G5] [G6]. A person can open and check every link, which
   is what #442 asks for.
4. **Privacy is handled before publication.** A decision that contains protected
   information is given only to the agency and to those admitted to a protective
   order, and "a public version omitting the protected information shall be
   prepared wherever possible" [E1] [H4]; the file a pilot links to is already
   redacted [G8]. The pilot links rather than republishes and inherits no privacy
   duty.
5. **Its weight fits in one sentence.** GAO decisions are advisory. GAO's own
   decision in _Leeward Construction Corporation_ says GAO decisions "are
   recommendations to procuring agencies, and, therefore, technically not binding
   on agencies", and that GAO's "decisions are not binding legal precedent" [G5].
   Its report to Congress says the same as to the courts: "GAO decisions are not
   binding on COFC" [G7].

## The candidates

Every source below was read on **2026-12-26**; the numbered links are in
[Sources read](#sources-read-on-2026-12-26). A cell that says _not checked_
names what was not read. Nothing here is filled in from memory.

| Point                      | GAO bid-protest decisions                                                                                                                                                                                                                                                                    | Federal Circuit and Court of Federal Claims opinions on GovInfo (USCOURTS)                                                                                                                                                                                                                        | ASBCA and CBCA decisions                                                                                                                                                                                                                                                                                                |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reuse terms                | Not copyright-protected in the US; may be copied and distributed in full without permission, though third-party copyrighted material inside GAO products may need the copyright holder's permission. Cite GAO as the source. [G1]                                                            | Generally public domain under 17 U.S.C. § 105, but third-party material inside a publication may still be protected. [H3]                                                                                                                                                                         | US Government work, generally public domain under 17 U.S.C. § 105 [U1]. No separate licence page for either board was found — **not checked**.                                                                                                                                                                          |
| Official access method     | Keyword search over published decisions plus the docket [G3]; each decision is a PDF and a product page [G5] [G6]. No bulk feed or API found in the pages read.                                                                                                                              | Search and browse, documented package and granule IDs and text-searchable opinions [H2], plus a documented public API and bulk data repository [H5].                                                                                                                                              | Per-board year indexes with decision tables and PDF files [A1] [B1]; nearly all ASBCA decisions from 2000 to the present are public at asbca.mil [A3]. No bulk feed or API found in the pages read.                                                                                                                     |
| Update pattern             | Decisions are listed by date on the recent-decisions page [G4]; the docket is updated once a day [G3].                                                                                                                                                                                       | GPO hosts the collection on behalf of the AOUSC [H1]; the content dates back, generally, to 2004 [H2], and the collection is consistent with the E-Government Act's requirement that the substance of written opinions issued after April 16, 2005 be available in a text-searchable format [H1]. | ASBCA publishes at least 10 days after the decision date, sometimes weeks later [A1]; CBCA posts a dated table by year [B1].                                                                                                                                                                                            |
| Corrections and removals   | **Not checked:** no page on gao.gov was found that states how a corrected or withdrawn bid-protest decision is published. Documented: a public version omitting the protected information is prepared wherever possible [E1]; GAO does not publish most decisions dismissing a protest [G3]. | GPO can remove an opinion only at the direction of the AOUSC; the collection page says exactly that. [H1]                                                                                                                                                                                         | ASBCA re-issues a decision as a three-judge precedential decision with "minor, non-substantive edits" [A4]. CBCA's table marks each item "Decision" or "Dismissal" [B1].                                                                                                                                                |
| Privacy risk               | Low if the pilot only links: the published PDF is already the redacted public version. [G8]                                                                                                                                                                                                  | Low for published opinions, which are public records, but party names and contract data can appear; link only.                                                                                                                                                                                    | Low if the pilot only links: an ASBCA decision is published marked "DOCUMENT FOR PUBLIC RELEASE" and "subject to an ASBCA Protective Order" [A4], and a CBCA opinion issued under protective order is "BEING PUBLICLY RELEASED IN REDACTED FORM" [B2].                                                                  |
| Weight the decisions carry | Advisory: not binding on the agency, and not binding legal precedent [G5]; as to the courts, GAO decisions are not binding on COFC [G7].                                                                                                                                                     | Binding law where the opinion is published precedent. Whether a Federal Circuit opinion is marked nonprecedential was **not checked** — the Federal Circuit's own site was not read — so a pilot must say which kind it holds.                                                                    | The decision of an agency board is final, and a contractor may appeal it to the U.S. Court of Appeals for the Federal Circuit [U2]; on a question of fact the decision is final and conclusive [U2]. A decision can be re-issued as a three-judge, precedential decision, so a pilot must say which kind it holds [A4]. |

## How decisions stay apart from CFR text and search results

- **A decision is not a provision.** Today the API fields `references` and
  `citedBy` are CFR-to-CFR edges, and the `refs` command prints them together
  with the cross-title `crossReferences` edges and the statutory-authority
  (U.S. Code) edges — `src/core/references.ts` extracts `§ 4.105` and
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

The short list of step 1 to step 3 is merged as pull request #474
(`docs/research/gao-decision-links-2026-12-26.md`). It is smaller than step 1
describes: it lists at most three decisions per clause, newest first, and says
that it is not complete. Step 4 — a person opens
every link and the error count is published — is still open.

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

Either way, the answer stays one source: GAO bid-protest decisions, links only.

## Sources read on 2026-12-26

- [G1] GAO, Copyright & Terms of Use — <https://www.gao.gov/copyright>
- [G3] GAO, Bid Protests: Search Decisions & Docket —
  <https://www.gao.gov/legal/bid-protests/search>
- [G4] GAO, Recent Bid Protest Decisions —
  <https://www.gao.gov/legal/bid-protests/recent>
- [G5] GAO, decision B-420504 (Leeward Construction Corporation) — product page
  <https://www.gao.gov/products/b-420504>; decision PDF
  <https://www.gao.gov/assets/b-420504.pdf>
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
- [H5] GovInfo, Developers (public API and bulk data repository) —
  <https://www.govinfo.gov/developers>
- [U1] 17 U.S.C. § 105, work of the United States Government (GovInfo) —
  <https://www.govinfo.gov/content/pkg/USCODE-2023-title17/html/USCODE-2023-title17-chap1-sec105.htm>
- [U2] 41 U.S.C. § 7107, judicial review of agency board decisions (GovInfo) —
  <https://www.govinfo.gov/content/pkg/USCODE-2024-title41/html/USCODE-2024-title41-subtitleIII-chap71-sec7107.htm>
- [E1] eCFR, 4 CFR part 21 — <https://www.ecfr.gov/current/title-4/part-21>
- [A1] ASBCA, Decisions (2023 index and publication note) —
  <https://www.asbca.mil/Decisions/decisions2023.html>
- [A3] ASBCA, Freedom of Information Act — <https://www.asbca.mil/FOIA/>
- [A4] ASBCA, Lockheed Martin Aeronautics decision (redacted public version) —
  <https://www.asbca.mil/Portals/143/Decisions/2023/20230119--63149%2063150%20Lockheed%20Martin%20Aeronaut_Redacted-1.pdf>
- [B1] CBCA, Contract Disputes Act Cases — <https://cbca.gov/decisions/cda-cases.html>
- [B2] CBCA, decision CBCA 7056 (publicly released in redacted form) —
  <https://www.cbca.gov/files/decisions/2023/SULLIVAN_06-28-23_7056__WASHINGTON_RIVER_PROTECTION_SOLUTIONS_LLC%20(DECISION).pdf>

**Reachability.** `www.govinfo.gov` and `www.ecfr.gov` were reached directly
from the sandbox. The sandbox shell could not reach `www.gao.gov`,
`www.asbca.mil`, `cbca.gov`, `www.cbc.va.gov` or `www.cafc.uscourts.gov`;
those pages were read through the session's web reader, which returned each
page's own text at the URL above. **Not read at all:** any GAO page stating how a
corrected or withdrawn bid-protest decision is published, any GAO page about a
bulk feed or API, any separate reuse-terms page for ASBCA or CBCA, and the
Federal Circuit's own site, which this comparison did not need.
