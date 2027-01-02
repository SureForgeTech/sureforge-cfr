# cfr-free — Spec

A self-hosted **Code of Federal Regulations (CFR) data service ("Titan")** plus an **MCP server**, TypeScript, vetted by local scanning gates (lint, strict TS, coverage floors, dependency audit + local security scanners).

## 1. Goals

- Index U.S. CFR titles locally (SQLite + FTS5) from the public eCFR API — defaulting to all active titles, with multi-title storage, sync (`CFR_TITLES`), title-scoped search (`title=N|all`), section reads, and export across Titles 1–50.
- Expose the data two ways: an HTTP API (`serve`) and an MCP stdio server (`mcp`).
- Zero-infrastructure runtime: Node ≥ 22.16 built-ins only (`node:sqlite`, `node:http`).
- Local gates green: dependency audit clean, risky patterns lint-blocked, strict TS, high test coverage, low complexity.

**Non-goals:** auth/multi-tenant HTTP, vector/semantic search, live write-back to eCFR.

## 2. Architecture

Single npm package, one CLI (`cfr-free`) with subcommands (default: `mcp`):

```
mcp  mcp install  vibe  update  diff  compare  redline  historical  search  get  refs  cite-check  clauses  doctor  serve  demo  export  verify  help  version
```

Signatures and one-line purposes live in `USAGE` (`src/cli.ts`); `help`
and `version` dispatch there, the other entrypoints in `src/commands/`.
The CLI additionally supports agent and developer automation: `cfr-free mcp install`
for zero-config editor MCP client setup (Cursor, Claude Desktop,
Windsurf, VS Code) — the installer merges its entry into an existing client
config and never rewrites one it cannot parse, because those files are the
user's and may hold comments or another server's settings (an unparseable or
non-object file is refused with exit 5, the same code `export` uses for a
destructive write it declines). It replaces the file in one step — a
sibling temporary file renamed into place — so an interrupted or failed write
leaves the user's config as it was instead of half-written: the new content
is flushed to the disk before the rename, and the directory entry after it
where the platform supports that (on Windows the entry is not synced), so a
power cut cannot leave a config that is neither the old one nor the complete
new one. It writes through a symlinked config — including one whose target
does not exist yet, as long as the target's directory does — rather than
replacing the link, so a dotfiles setup keeps it. A config that is read-only
is left alone and the write fails, as it did before. Replacing the file in one
step is a DIRECTORY operation, so it needs write permission on the config's
directory as well as on the file: a writable config inside a read-only
directory now fails where the in-place write would have succeeded — the trade
for never showing a half-written file — and the config and its directory are
left as they were. The inode is replaced too, so the content and mode are
preserved and hardlinks to the old file, extended attributes and ownership do
not carry over;
`cfr-free vibe rules` and `cfr-free vibe prompt` for
pre-packaged agent system rules and claim evaluation workflows,
`cfr-free vibe ui` for copy-paste Tailwind and React components (v0, Lovable, Cursor):
the citation badge uses its supplied title and `sourceUrl`, the search placeholder
is CFR-wide, and the rating card, combined-ratings evaluator, and clinical search
mapping are explicitly Title 38 / VA-specific,
`cfr-free vibe combine` and `/api/v1/vibe/combine` for 38 C.F.R. § 4.25 VA Math
combined disability rating calculations, `cfr-free search --semantic` and
`/api/v1/search?semantic=1` for clinical symptom-to-code expansion,
`cfr-free demo` / `cfr-free serve --demo` for instant offline testing against
curated Title 38 provisions and a small set of contractor excerpts (Titles 32
and 48, real public text fetched from the eCFR) without network sync — every
search and section response then carries `demo: true`, and the browser UI
shows a persistent demo notice — the demo store holds three titles, so the
single-title operations (`browse`, `diff`, `redline`) cannot infer a title and
answer `specify a CFR title for this operation` unless a `title` is given — and
`/playground` for an interactive visual browser sandbox.

`cfr-free search` takes a query of 3–200 characters; a query outside that
range is refused before the index is opened, so a rejected query costs no
sync.

`cfr-free get <citation>` reads one indexed provision (`--format
md|text|json`, `--refs`, `--cited-by`, `--title N`, `--demo`). `cfr-free refs
<citation>` projects the same read into a citation graph — outgoing same-title
and cross-title references, incoming `citedBy`, Structural Citation Support
counts and statutory authority links — with `--json`, `--title N` and
`--demo`. `cfr-free cite-check ( <path> | --text "..." )` verifies explicit, bare and
FAR/DFARS-named citations (the name is read in capitals; a plain word after a number is prose
unless that number follows a list separator, has a hyphen, or has at least three digits after
the dot) against the local index, reporting verified/missing/unindexed_title/ambiguous
entries and, for a name whose listed part disagrees with it, a mismatch that is reported and
never corrected; a clause list after a FAR or DFARS name reaches past each item's title to
the next hyphenated number that starts a line or follows a list separator, within 200
characters, and ends at the closing parenthesis that encloses its name, the next FAR or DFARS
name (short or spelled out), a CFR citation, or a number outside that regulation's parts; a line that
holds only the name, optionally followed by up to three of the words required, clause(s) and
provision(s) and by a colon, heads a list: the number that opens the next line, after an optional
bullet or an enumerator such as 1., is its first item when it has a hyphen and is in that
regulation's parts; input over 200 000 characters is rejected, at most 100 unique citations are
checked (`summary.truncated` is true past that), and the CLI exits 1 when any citation is missing,
ambiguous or mismatched. `get`, `refs` and `cite-check` run the same startup readiness refresh as
`search` when configured titles are missing or stale unless `CFR_AUTO_SYNC=0` (a failed refresh
falls back to the existing rows);
`--demo` reads the offline demo data. `cfr-free clauses <file>` (`--format table|csv|json`)
checks the clause list of a solicitation (text, Markdown or CSV by its `.csv` name; PDF and
Word are refused) against Title 48 in the local index. It never syncs or refreshes, so it
makes no network request; the report carries the index date. The title check, the clauses and the issue
date are read in one snapshot of the index, so that a sync that runs while the command reads does not mix
two revisions of Title 48. A clause number is any
`52.2nn-n` number of the FAR or of a supplement (`252.`, `5352.`, …), `752.70nn` or
`970.52nn-n`; the part of the number may run to four digits, so `5352.204-9000` is read
in a plain line and in a cell of a number column; spaces inside one are read through, and what only
looks like one is reported as unreadable.

**Nothing is ever removed from a line.** A line is split into its parts by fixed patterns,
written out as literals, and the parts are then compared with the index as plain text. Nothing is taken
out of a line: the complete original line, or the complete original row, is quoted in the report whatever
the status is. There is no list of harmless words.

**No expression may take quadratic time.** A line is split by hand, step by step: the spaces between the
number and the title, the spaces at the end of a line and the name of a column header are read with
scans, not with expressions that match the same run of characters twice over. A line of 200,000
characters is read in less than a second, as a plain line, as a row of a table and as a cell of a CSV
file.

There are five statuses, one plain status for every row of the list:

- `same_as_index` — the number, the title and the date are the ones the index holds.
- `date differs` — the number and the title are the index's, and the date is another well-formed date.
  The row shows both dates. A different date is something to check, not an error in the solicitation:
  older dates and deviations can be intentional.
- `title differs` — the number is in the index and the date is well formed, and the title is other text.
  The row shows the complete title text as written and the index's title; when the date differs as well,
  the note says both.
- `not found` — the number is not in the index. The row shows the complete line.
- `needs a person to look` — everything else: the line does not split in one piece, it holds more than one
  clause number, it names an alternate, or the indexed clause prints no title or no date. The note says why.

The tool prefers to ask a person: it says `same_as_index` only when the whole line says so, and the report
says once at the top that it compares numbers, titles and dates and that it does not say whether a clause
applies to you, or whether the document changes it.

The parts of a plain line are exactly this, and nothing else is allowed anywhere in it: optional spaces;
optionally ONE list mark (`-`, `*`, or digits with `.` or `)`); optionally `FAR` or `DFARS` when it fits
the number (FAR is parts 1-99, DFARS parts 200-299); the number; spaces; the title; spaces; the date in
brackets; optional spaces. The title is compared with the index's title as plain strings: the letter case
and the runs of spaces do not matter, and one optional final full stop is allowed. The date is compared as
a month and a year. A line that holds more than one clause number goes to a person, and so does a line
whose number is not the one the index holds.

An alternate (`Alternate I (NOV 2021)`) in a line, or in the line behind it, makes that line a line for a
person, with the note that an alternate is named: the listed date may be the alternate's date, and not the
clause's.

**The date the index prints comes from the clause's own title line, and from nowhere else.** The title
line is the line whose text before the bracket is the heading of the section, whatever its letter case,
its runs of spaces and its final full stop. A body paragraph that ends in a date (`(a) Text only
(FEB 1998)`), or the line of an alternate (`Alternate I (NOV 2021)`), is not the title line: it prints no
date. A section that prints no such line prints no date, and so does a section that prints two of them
with different dates: the index cannot say which one is the clause's date. A clause whose index prints no
date goes to a person, with the note that the indexed clause prints no date.

A table or a CSV file is read only with a header row whose column names are all from the short list below,
and the header must name a column of numbers, a column of titles and a column of dates. Each cell must
hold its own kind and nothing else: the number cell the number, the title cell a title, the date cell a
date, in brackets or out of them. Any other column, an extra cell, a missing header, or a cell that holds
anything else sends every row of that table to a person, with the row as it was written. A row whose cells
are read is compared with the index in the same words as a plain line.

**A header belongs to ONE table.** A blank line, a line that is not a table row, or another header line
ends a Markdown table: the table that follows has a header of its own, and a table with no header of its
own is not read, so every row of it goes to a person. A CSV file is one table in the same way, and a
header line further down it is the header of the table that follows it.

A header that names the same column twice — two titles, two dates, two numbers — is a header the reader
cannot read: every row of that table goes to a person. A column name is one of the reader's own names:
a name the reader inherits from somewhere else (`constructor`) names no column the reader knows, and the
header that holds it is a header the reader cannot read.

**A quoted cell of a CSV file ends at its closing quote.** A cell is `"..."` and nothing else: a
separator, the end of the record or the end of the file must follow the closing quote. Text behind it is
not part of the cell, and the row is a row for a person, with the row as it was written. The separator of
a CSV file — the comma, the semicolon or the tab — is the one the first line uses outside the quoted
cells: a mark inside a quoted cell is part of the cell, and not a separator.

**A row is compared only when every cell of it was compared.** The reader compares one cell for each
column the header names, and the row must hold nothing else: a cell the reader did not compare — a cell
more or less than the header names, or a column the header names twice — sends the row to a person. No
cell of a row is ever judged under a column it does not belong to, and no cell is ever left out.

The reader does not look for words that signal trouble, and it knows one short list:

- **the column headers** — `number`, `no`, `clause`, `clause no`, `clause number`, `provision`,
  `provision no`, `provision number`, `title`, `clause title`, `name`, `date`, `effective date`,
  `date effective`, `month/year`, `month and year`. A table with any other header, or with no header row
  at all, is not read: every row of it goes to a person. There is no list of neutral headings: a heading is
  a line like any other, and it is shown among the lines that were not read.

There is no fuzzy reading: an address is not taken out of a line, HTML is not handled, no words are joined
and no look-alike character is read. A line that holds any of these goes to a person, with the line quoted.

Every non-empty line of the input has one of two places: it is a clause, or it is reported in `linesNotRead`
(all of them, never a cap) with its line number. A line is never silently left out: every non-empty
line of the input is in the output, word for word. The JSON and the CSV report hold every one of them; the
table shows the first 100 of the lines that were not read and then says how many it did not show, and that
`--format csv` and `--format json` show every one of them. The reader does not bind a sentence above or
below a clause to that clause: the sentence is shown as a line it did not read, and the clause is left to
what its own line says. Exact repeats of a matching line are counted in `other_lines`; an entry that a
person has to look at is never folded into another one.

A cell of the CSV report that begins with `-`, `=`, `+` or `@` gets a leading apostrophe, so that a
spreadsheet does not run it as a formula; the JSON report is exact and adds nothing to the text. Text that
comes from the list file is shown in the table with its control characters made visible (`\x1b`, `\r`,
`\u202e`), so that a list cannot write on the terminal; the JSON report escapes them and the CSV report
writes the text as the file holds it. The name of the file and the error texts that name it are shown
the same way, and so is the heading the index holds.

A difference is something to check, so the exit code is 0 for every completed report. Lists are not capped;
a file over 5 MB is refused. `cfr-free doctor [--json]` runs offline
checks for Node.js ≥ 22.16, index open/integrity, index file permissions and
MCP client configuration, exiting 1 on an error check. The index check is
READ-ONLY: it never writes to the index, never adopts an older schema, and
leaves no journal sidecars behind. With no sidecar beside it the index is
opened through the immutable evidence path, which creates nothing beside the
file. A sidecar beside the index belongs to a program that may be using the
index right now — one that was already there when the check started, or one
that appeared while the check ran — and NO sidecar is ever removed: the
check cannot tell that program's sidecars from its own, and unlinking them
would pull the wal-index out from under it. An index written by an
OLDER cfr-free (a schema version below the current one) is not damaged: the
check says so, and names `cfr-free update`, which adopts the file in place
— transactionally, keeping every provision — before it syncs. A file that
is a SQLite database but NOT a cfr-free index is not damaged either: the
check says so, and names `cfr-free verify` to inspect it. A file that
really cannot be read is still reported as damaged.
`cfr-free export` filters `--title N`, `--part P` and `--citation C[,C...]`
apply to jsonl/md exports only (a sqlite snapshot refuses filters).
`cfr-free verify [snapshot] [--title N|all]` verifies every stored title by
default (and for `all`), or one title with `--title N`.

```
src/
  cli.ts              arg parsing, subcommand dispatch (thin)
  config.ts           env config, zod-validated
  exit-codes.ts       process exit-code contract for CLI automation
  logger.ts           stderr-only structured logging (stdout is JSON-RPC)
  terminal-logger.ts  the same log as plain text and one progress line, for a person at a terminal
  process-utils.ts    idempotent shutdown handling shared by serve/mcp
  version.ts          package-version resolution seam
  commands/           per-subcommand entrypoints (cite-check, clauses, compare, diff,
                      doctor, export, get, historical, mcp, mcp-install,
                      redline, refs, search, serve, sync, verify, vibe,
                      vibe-ui, welcome)
                      plus internal helper modules (ensure-index,
                      index-preparation, refresh-scheduler, sync-worker,
                      upstream-guidance)
  core/
    archive.ts        point-in-time archive floor + full-title fetch error translation
    changes.ts        sync change report: hash diff between syncs
    citations.ts      parse/normalize "38 CFR 4.125", "38 C.F.R. § 4.125", "§ 4.125", "4.125"
    cite-check.ts     offline CFR citation scanner (explicit, bare § and FAR/DFARS-named citations)
    clause-list.ts    gives every line of a solicitation a place: with a clause, or not read
    clause-number.ts  finds clause numbers, and what only looks like one
    clause-pattern.ts the fixed patterns a clause line is split by, and the index's record of it
    clause-report.ts  compares a listed clause with the indexed one: one plain status each
    codified-text.ts  the "an agency deviation may apply" notice on FAR and DFARS text
    codified-text-notices.json  its words, links and checked-on date (data, read at startup)
    csv.ts            CSV in and out; a cell that would run as a formula is written as text
    demo-data.ts      offline fixture store: core Title 38 provisions + contractor excerpts
    diff.ts           point-in-time diff (no local index): fetch two issue dates, hash per citation
    ecfr.ts           eCFR endpoints: dates, structure, full-title XML, section renderer, search
    errors.ts         the error types the whole service speaks: ServiceError, StructureError
    historical.ts     point-in-time read: a provision as it stood at a requested date
    http-client.ts    fetch wrapper: timeout, size cap, gzip, friendly errors
    part-number.ts    canonical part-number spelling for filters
    path-shape.ts     one path classification before SQLite opens it
    point-in-time.ts  the "a date is a selector, not a stamp" notice, shared by the change views
    query.ts          the query language: tokenizer, synonyms, title-scoped readings, FTS5 fragments, stopwords
    redline.ts        per-provision line redline between two issue dates
    renderer.ts       bounded HTML section-renderer fallback for historical and redline reads
    references.ts     same-title and cross-title reference extraction
    semaphore.ts      bounded concurrency gate for upstream full-title fetches
    semantic-expansion.ts clinical complaint to Title 38 statutory terms mapping
    service.ts        facade shared by MCP + HTTP + CLI: search/getSection/browse/status/batch/verify
    snapshot-compare.ts offline comparison of two stored index snapshots
    statutory.ts      statutory authority citation derivation and OLRC links
    store.ts          SQLite schema, queries (FTS5), transactional rebuild
    structure.ts      browse-tree validation + browse
    sync.ts           index build pipeline
    titles.ts         default title, title-scope helpers, contractor shorthand table
    urls.ts           one account of eCFR permalink construction
    va-math.ts        38 C.F.R. § 4.25 combined ratings table calculation
    xml.ts            XML → markdown/text renderer + section extractor
  mcp/
    client-safe.ts    client-safe error text (sanitized messages on the wire)
    posture.ts        shared untrusted-data posture note for tools + prompts
    resources.ts      resource + prompt handlers
    server.ts         buildMcpServer(service, logger, deps) — testable, no I/O at module load
    tool-result.ts    shared tool result shape, error wrapper and text renderer
    tools.ts          tool schemas + handlers
  titan/
    http-server.ts    node:http server + router (GET-only; JSON API, metrics text, UI assets)
    rate-limit.ts     per-peer token bucket for deliberately exposed APIs
    ui.ts             read-only web UI: the HTML shell, plus the script and
                      stylesheet read from the files beside it
    ui-client.js      the browser script (served at /ui.js) — a real file, so
                      eslint and prettier can see it
    ui-client.css     the stylesheet (served at /ui.css)
test/                 vitest unit + integration (mocked fetch, temp SQLite)
```

The same shape as a picture (the §2 text above is the contract; this is only a map):

```mermaid
flowchart LR
    CLI["cfr-free CLI<br/>src/cli.ts"]
    MCP["MCP server<br/>src/mcp/"]
    HTTP["HTTP API + web UI<br/>src/titan/"]
    SVC["CFRService facade<br/>src/core/service.ts"]
    STORE[("SQLite index<br/>FTS5, meta, edges<br/>src/core/store.ts")]
    ECFR["eCFR versioner API<br/>src/core/ecfr.ts"]
    SYNC["sync pipeline<br/>src/core/sync.ts"]
    CLI --> SVC
    CLI --> SYNC
    MCP --> SVC
    HTTP --> SVC
    SVC --> STORE
    SVC -. "point-in-time reads" .-> ECFR
    SYNC --> STORE
    SYNC --> ECFR
```

## 3. Data source & sync (live eCFR, one-shot)

Endpoints (base `https://www.ecfr.gov`, fixed origin — no SSRF surface):

1. `GET /api/versioner/v1/titles.json` → each enabled title's `up_to_date_as_of` (fallback `latest_issue_date`). eCFR rejects dates past the issue date, so this is resolved every sync.
2. `GET /api/versioner/v1/structure/{date}/title-{N}.json` (~124 KB for Title 38) → browse tree, stored in `meta`.
3. `GET /api/versioner/v1/full/{date}/title-{N}.xml` (~2 MB gzip'd for Title 38, verified: 2953 SECTION + 17 APPENDIX DIVs, exact match with structure JSON) → parsed in one pass.

**Which titles a sync covers.** Sync defaults to the active eCFR catalog and skips reserved titles. Set `CFR_TITLES` to a comma-separated subset or use `cfr-free update --title N` for a single rebuild. `CFR_TITLES=all` and `--title all` request the full catalog. `cfr-free update --preset contractor` chooses Titles 2, 32 and 48 in one step: it resolves to that same `CFR_TITLES=2,32,48` list through the same parsing, so the index records the choice for later commands exactly as it does for the variable — a full-catalog sync ends that choice for good, as it does for any chosen set. An unknown preset name fails as a usage error, and a `CFR_TITLES` that names different titles fails with the disagreement instead of guessing; a blank `CFR_TITLES` names nothing and never disagrees. The sync commits each title independently, reports failed and completed titles, and exits nonzero if any title fails. Full-catalog syncs run in ascending order. For an explicit list, Title 38 runs first if included, followed by the remaining titles in ascending order. Each title owns its rows and metadata, including its issue date and corpus receipt. Title 38 retains the legacy global metadata keys for existing databases. Search defaults to all indexed titles. A bare citation must resolve to one provision across the index. A title-qualified citation selects one authority.

A sync of chosen titles, by `CFR_TITLES` or `--title N`, marks the index as kept to the titles it holds (`titles_chosen` in `meta`). The mark is written only after a title's rows are in, so a title that cannot be synced never joins the choice. While `CFR_TITLES` is not set, startup, refresh and `cfr-free update` keep to the titles held. A full sync (`CFR_TITLES=all` or `--title all`) ends that for good. Until then, a search of every title that finds nothing, and a section read that names no title, name the titles held in `notice` or in the error, and a check that includes a citation without a title names them in `indexNotice`. On an index of every title that lacks some of them, the same answers name the absent titles instead. A search for a citation without a title does so even when it has hits. A search or section read that names a title the index does not hold says so, whatever else matches. When a chosen title fails to sync and is not held, a warning says what later commands will cover and gives the command to repeat. An index built before this record existed has none, and still expands to the full catalog.

Catalog sync records the active title list in the index. Until the next catalog fetch, offline readiness uses this recorded list, or the built-in catalog when the index has no record.

```mermaid
flowchart TD
    A["Resolve titles<br/>active catalog or CFR_TITLES"] --> B["Next title<br/>in sync order"]
    B --> C["titles.json: issue date"]
    C --> D["structure JSON<br/>browse tree, stored at commit"]
    D --> E["full-title XML<br/>parse in one pass"]
    E --> F{"parsed provisions<br/>sanity check"}
    C -. "fetch error" .-> G
    D -. "fetch error" .-> G
    E -. "fetch/parse error" .-> G
    F -->|"zero provisions"| G["title recorded failed<br/>batch run continues"]
    F -->|"ok, or mismatch warned"| H["Commit this title<br/>one transaction: rows, edges, structure, receipt"]
    G --> I{"more titles?"}
    H --> I
    I -->|"yes"| B
    I -->|"no"| J["Batch sync report<br/>completed + failed titles<br/>exit nonzero if any failed"]
```

A single-title sync (`update --title N`, or one configured title) throws on failure instead of the batch report, and a failed startup refresh serves the existing index (§6).

Parse rule: walk `<DIVn>` nodes by their `TYPE` attribute (`TITLE|CHAPTER|PART|SUBPART|SUBJGRP|SECTION|APPENDIX`), maintaining an identifier stack → each section gets `path`, `part`, `subpart` columns. Headings from `<HEAD>` (strip `§ 4.125 ` prefix). Sanity check: parsed count vs. structure count; hard-fail on 0, warn on mismatch.

**Inline vs block rendering:** a container that mixes its own text with
inline elements (`<E T="01">`, `<I>`, `<SU>`, `<strong>`, `<sub>`, `<sup>`,
`<br>`) is an INLINE context and renders as ONE block, so a phrase is never
split by a blank line around the inline element it contains — upstream
`Note to paragraph (<E T="01">g</E>)(1):` renders as `Note to paragraph
(g)(1):`, not as a paragraph, a blank line, the letter, and another blank
line. A container that holds BLOCK children (a `<P>`, `<TABLE>`, `<NOTE>`'s
paragraph, the `DIV` hierarchy) keeps its block structure: a note's heading
and its paragraph stay separate blocks. The rule is structural (inline
elements hold text only), not a tag list, with one explicit guard: a child
that is a `P`, `FP`, `HEAD`, `TABLE`, `CITA`, `SECAUTH`, `NOTE`, `EDNOTE` or
`EXTRACT` is never part of a phrase, whatever its content. The guard makes
the rule independent of the current document — a future eCFR document that
places a paragraph inside a container with its own text keeps that
paragraph as its own block instead of silently folding it into a
phrase.

**What counts as a change (M2(b)):** a provision's content fingerprint
covers its text AND its heading. A heading is part of the provision's
meaning: § 3.17 was retitled from "Disability and death pension" to
"Disability and survivors pension" with no change to the body, and a
text-only hash reported that amendment as "no change" — in the sync
change report, in `cfr-free diff`, and in the MCP `diff_issues` tool
alike. Measured on the live corpus: one such heading-only amendment per
~2,921 provisions per year, and it is invisible to a text-only
comparison. The comparison's baseline is the live index table, so
including the heading needs no hash-compatibility transition: the
previous index's rows carry their headings. The LINE-LEVEL redline keeps
its text-only contract (`redline` is a text diff by definition); a
heading-only amendment is surfaced by the change-detection surfaces, not
by the redline.

**Point-in-time reads (M2(c)):** `cfr-free historical <at> <citation>`
and the MCP tool `get_section_at` return one provision AS IT STOOD at a
requested date. eCFR serves the revision in force on that date, so a date
that is not itself an issue date resolves to the revision that was in
force then. The upstream does NOT report which issue date it served, so
the read NAMES THE REQUESTED DATE and never a served-revision date. The
response also carries the dated eCFR URL for the requested date — the
same revision the text came from. This tool reports a point-in-time floor
of 2017-01-01 (measured 2026-10-20 on the serving title) — the floor it
names when eCFR serves no revision, NOT a cutoff it applies: eCFR's archive
coverage is not uniform across titles — some titles carry revisions dated
before that floor and others do not — so the floor is the tool's, not a
claim about what eCFR serves for every title, and a date before it is read
whenever eCFR still serves it. A date the upstream does not
serve is a USAGE error (`invalid_input`: exit 2 on the CLI, HTTP 400 on the
API). The date's SHAPE is validated BEFORE any fetch; the archive floor can
only be known from the upstream's answer.

The full-title XML remains the primary source for historical and redline
reads. If that fetch fails for a section citation, the reader may instead
request `GET /api/renderer/v1/content/enhanced/{date}/title-{N}?section={citation}`.
The response is HTML; the parser takes the matching `div.section`, its
`h4[data-hierarchy-metadata]` citation/path and its paragraphs, tables and
links. The result uses the existing historical/redline fields. This fallback
is bounded to one 8-second request, 8 MiB and at most two same-origin
redirects, all confined to `/api/renderer/v1/content/enhanced/`; redirects
remain refused by default everywhere else. A renderer 404 means that section
is absent on that date (and therefore contributes to redline `added` or
`removed`); a full-title 404 keeps the existing archive/date error contract.
Appendix reads do not use the section renderer. When both fetch paths fail,
the original full-title failure is retained. The renderer is asked after a
failed connection too: a reset on a document of several megabytes does not mean
that one section cannot be read.

**When eCFR gives no answer.** The dated reads (`historical`, `diff`,
`redline`) say so instead of failing generically: the CLI prints "eCFR could not
be reached", "eCFR did not answer in time" or "eCFR began to answer, but the
connection broke" (exit 1), the HTTP API answers `504 upstream_unreachable`,
and the MCP tools return the same message as the API. All attempts at one
document together wait at most 15 seconds for an answer. A failure in the first
5 seconds is tried again within that time and a later one is final; a section
read may then add the renderer's one 8-second request, 23 seconds in all. Both
dates of a comparison are fetched at the same time, so the limits do not add
up. Three things can make the wait longer: the time in the queue when four
documents are already being fetched (§5), an eCFR error status before the
silence, because an answered attempt keeps its normal retries and timeout, and
a dated read that JOINS a download already under way — it waits for THAT
download, not for its own 15 seconds. An
eCFR error status or an unusable body is mapped as before, and the index sync
keeps its full retries.

**Dated source URL (M2(a)):** every section response carries TWO links to
the same provision on ecfr.gov: `sourceUrl` points at the CURRENT text
(`/current/title-38/section-<citation>`) for navigation and verification,
and `sourceUrlAtIndexDate` points at the SAME provision at the revision the
index was built from — the eCFR point-in-time form
(`/on/<issue date>/title-38/section-<citation>`, appendix form
`/on/<issue date>/title-38/appendix-<citation>`, URL-encoded). The
`/current/` form drops the revision, so a reader who opened it could not
tell which text they were looking at; the dated form keeps the date, and
the index's issue date IS the revision the indexed text was parsed from.

**Which form the CLI prints.** A human-facing surface must print the DATED
form: `cfr-free search` prints `sourceUrlAtIndexDate` for each hit, because
that is the link a reader can open and show which revision the text came
from. The `/current/` form remains on the wire as `sourceUrl` for
navigation (it is the "what does it say today" link), and the HTTP and MCP
surfaces carry both. The same rule governs the section view's copy block,
which prints the dated form as its verification link.

**Part-scoped records and the verification gap.** A provision that eCFR
publishes more than once under one citation within a title is keyed in the
index as `<citation> (part N)` — an index artifact, never an upstream
name. The upstream citation it was minted from therefore names more than
one provision in that title, and no single eCFR page can be claimed for the
record: `sourceUrl` and `sourceUrlAtIndexDate` are `null`, and
`sourceUrlGap` carries the reason instead, on both the search hit and the
section read. Every other record keeps both links and a null gap. A
not-found message follows the same rule — its "verify it on eCFR" link is
built from the upstream citation with the scope stripped, never from the
synthetic label, which would answer 404. A read of the BARE upstream name
that the index holds only part-scoped names those records as candidates
rather than returning one of them: the scope is what tells the two apart,
and only the caller can choose.

**The CLI's search surface.** `cfr-free search` runs the same search the
HTTP and MCP surfaces run, and takes the same parameters: `--page`,
`--per-page`, `--part`, `--kind` and `--chapter` mirror the HTTP query
parameters, and `--json` emits the `SearchResponse` verbatim for a script
(the prose is for a reader; a script must never have to parse it). The
page size is the reader's to choose: the ten results the command used to
print were a dead end for anyone who narrowed by the wrong wording, with
no route to the rest. The flags are validated BEFORE the index is opened,
for the same reason the query length is — a rejected input is the reader's
mistake, and it must not be billed to a 2–3 MB sync.

Verified 2026-10-20 against the live site: both forms answer 302 to a
canonical path that preserves the date. **Retention limit (also measured
2026-10-20):** the point-in-time archive reaches back to 2017 for Title
38 — `/on/2017-01-01/…` answers 302, `/on/2016-06-01/…`
answers 404. eCFR's coverage is not uniform across titles, so this is a
Title-38 measurement and not a rule about every title. The link therefore
names the revision the index holds (which is always true), but for an index
older than the archive window it will not resolve; the index's own issue
date remains the authority, and the existing staleness notice already tells
the reader the index may be old.

**Labelling supplementary text (M1(b2)):** a footnote (`<FP>`) and an
extract (`<EXTRACT>`) carry text that is NOT the provision's own regulatory
prose — a footnote is supplementary text attached to a paragraph, an extract
is quoted material from elsewhere — and the upstream document labels
neither. Both are therefore labelled in the document's own style (the
`NOTE`/`EDNOTE` headings read "Note:" / "Editorial Note:"): a footnote
renders as a `Footnote:` block followed by its text, an extract as an
`Extract:` block followed by its content, and the labelled content keeps
the structure it had (an extract's list items stay list items). A sub-heading
(`<HD2>`) renders as a heading. Notes and editorial notes are NOT
re-labelled: the upstream wording already labels them ("Note:",
"Editorial Note:").

**Image content (P1-01):** some provisions publish their rating tables as `<img>` elements (15 in the 2026-10-16 document, across 9 provisions — 1.9, 4.71, 4.71a, 4.76a, 4.77, 4.85, 17.610, 45.605, 59.50). The parser cannot include image content offline and must never drop it silently: every `<img>` — inline in a paragraph, nested in a container, or a direct content child — is replaced IN PLACE by the explicit marker `[image content not included: <path>]` in BOTH the text and the markdown representation. Only a vetted relative eCFR graphics path (`/graphics/<file>`, safe charset, no traversal) is named; any other source (scheme-qualified, host-qualified, outside `/graphics/`, or missing) yields `[image content not included: unrecognized image source]` and is never echoed. Nothing is fetched, OCR'd, or transcribed: the service stays fully offline, and a matching section count never implies complete textual coverage — the sync report states how many provisions carry the marker (`meta.image_content_sections`).

Sync is a single transaction: the title's slice is replaced (`DELETE FROM sections WHERE title = ?` — the whole table only when the whole index is rebuilt) and the new rows are bulk-inserted (FTS5 external-content triggers keep the index consistent). Sync is atomic — readers never see a half-built index (SQLite WAL mode).

**Stored snapshot comparison.** `cfr-free compare <from_snapshot> <to_snapshot> [--part P] [--title N]` is the CLI twin of the MCP `compare_snapshots` tool: it reads two stored cfr-free index files (typically `cfr-free export` copies) through the same read-only, strict-schema comparison path, prints the changed/added/removed provisions with their recorded dates, dated verification URLs and bounded text summaries, and never contacts eCFR. Both arguments must name regular files — a directory, a device or a FIFO is refused before the file is opened — and a failure names the side that failed rather than the server's path. The output echoes the paths the user typed, not the resolved ones. The whole comparison is bounded by one 200 000-character budget shared by the three category lists — split into three equal shares, none lent to the others — and the output says so when a list was cut. The first entry of each category is always shown, so a pathological entry (one the corpus does not bound) can exceed the budget.

Policies: HTTP timeout 15 s, max response 50 MB, `User-Agent: cfr-free/<version>`, 2 retries (3 attempts) with 250 ms-per-attempt backoff on 5xx/429/no answer only (dated reads bound the wait for no answer: see the section above on when eCFR gives no answer); no cross-process or persistent cache (cut — §10 row 11). Redirects are refused unless the section-renderer request opts in to at most two same-origin enhanced-content hops; that endpoint uses an 8-second total timeout, an 8 MiB response cap and no retries. The one reuse of an upstream document is the per-process, in-memory memo described in §5.

## 4. Storage schema (SQLite, FTS5)

```sql
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE sections (
  id INTEGER PRIMARY KEY,
  title INTEGER NOT NULL DEFAULT 38, -- the CFR title; 38 = Veterans Benefits
  citation TEXT NOT NULL,            -- '4.125' | 'Appendix A to Part 4'
  kind TEXT NOT NULL CHECK (kind IN ('section','appendix')),
  heading TEXT NOT NULL,             -- 'Diagnosis of mental disorders.'
  chapter TEXT, subchapter TEXT, part TEXT, subpart TEXT, subject_group TEXT,
  path TEXT NOT NULL,                -- '/chapter:I/part:4/subpart:B/...'
  text TEXT NOT NULL,                -- plain text
  markdown TEXT NOT NULL,            -- rendered markdown
  issue_date TEXT NOT NULL,
  UNIQUE (title, citation)           -- one row per provision per title
);
-- section_references (citing_id → cited_citation reverse edges) carries
-- citing_title — the citing row's title — so a citedBy lookup is scoped to
-- one authority and never blends two titles' edges.
CREATE VIRTUAL TABLE sections_fts USING fts5(
  citation, heading, text, content='sections', content_rowid='id',
  tokenize='porter unicode61'
);
-- standard ai/ad/au sync triggers
```

**FTS query safety:** user input never passes through raw. `toFtsQuery()` tokenizes on `[^\p{L}\p{N}]`, emits `"tok"*` terms; the same fragments are joined by `OR` for the candidate set and by `AND` for the AND-tier membership (§4.1). Bound inputs: query 3–200 chars, `per_page` 1–20, page ≥ 1. Results deduped by citation (eCFR search returns one row per change event).

**Retrieval evaluation (M3):** `test/fixtures/retrieval/` holds a frozen
query set (30 development + 20 holdout queries across citations, display
citations, abbreviations, natural phrasing, quoted phrases, ambiguous topics,
appendices and no-answer cases) and a runner that reports exact-citation
success, recall@5, mean reciprocal rank, no-answer violations and warm-search
latency with machine/runtime/corpus provenance. Run it against an isolated
copy of an index:
`CFR_INDEX_PATH=/tmp/eval-index.sqlite npx tsx test/fixtures/retrieval/run.ts dev`.
The baseline report is `docs/research/retrieval-baseline-2026-10-20.md`. The
set's expectations were adjudicated by a two-member committee on 2026-10-21
and cross-checked against each other and against the corpus — the record is
`docs/research/expectation-adjudication-2026-10-21.md` — and the dev set's
expectations were later amended by operator decisions recorded on issue #135
(2026-10-22, e.g. the quoted-phrase all-match policy); the holdout set stays
byte-frozen and is never amended; an expert remains the authority. A change to
the set is a change to the benchmark and must be visible in the diff. The
holdout set is not tuned on.

**Index receipt.** Every rebuild records the eCFR issue date and corpus hash
in `meta` under `title.<N>.issue_date` and `title.<N>.corpus_hash`. A Title 38
rebuild also writes the legacy `issue_date` and `corpus_hash` keys. The hash
is a sha256 over each provision's
(citation, content-hash) pair — the content hash is `text\0heading` over the
provision's text + heading (rendering and structure metadata are outside the
digest) — with the pairs joined as `citation\0hash\n` and sorted by citation
in UTF-16 code-unit order (`4.10` sorts before `4.9`), so the digest binds
content to citations. `index_status` (the MCP tool and the HTTP `/health`
report) surfaces it and the retrieval runner prints it. Any change round that
touches index-affecting code (parsing, sync, schema, ranking inputs) must
re-record the receipt against a rebuilt index and cite (issue date, corpus
hash) in the change request; retrieval results are only comparable when their
provenance carries the same receipt. Reports written before the receipt field
existed record none, and the runner prints `unknown` for an index built
before it — such runs are comparable only among themselves and by issue
date; comparability across the cutover starts at the first receipt-bearing
rebuild, not retroactively. One stale-receipt path remains: a rebuild
performed by a build that predates the receipt writes only the meta keys it
knows, so the previous receipt stays behind while the rows move on — re-sync
with a receipt-bearing build before citing one. The digest definition is
part of the contract:
changing `hashContent`, `corpusHash` or their framing changes every future
receipt, so such a change must be stated in the change request alongside the
receipt it replaces.

**What the receipt is not.** The receipt is a RECEIPT over the local copy: it
detects ACCIDENTAL corruption of that copy — a truncated row, a half-written
sync, a stale file. It is stored in the same SQLite file it covers, so anyone
who can write the index can recompute it: it is NOT a signature and it makes
no claim about the upstream text the copy was built from. Signing the receipt
with a key held outside the index is a design change, not a property of the
current one. Consumers that quote regulation text in a benefits-adjudication
context must treat the receipt as a freshness and corruption check, never as
provenance the upstream attests to.

**Verifying a copy.** `cfr-free verify [snapshot] [--title N|all]` verifies
every stored title by default (`--title all` states that explicitly; `--title
N` verifies one title). For each title it recomputes the receipt from that
title's own rows (`snapshotTextHashes(title)` + `corpusHash`) and compares it
with the file's `title.<N>.corpus_hash`, falling back to the legacy
`corpus_hash` key for Title 38 when the title-specific key is absent. The
report gives a per-title verdict of `match`, `mismatch`, or `absent` — one
block per verified title. An absent receipt leaves the file readable and
usable, with no receipt to confirm which rows a sync wrote. The report also
states the schema check (`PRAGMA quick_check`, run by the open), the per-kind
provision counts and the recorded issue date (`title.<N>.issue_date`, the
legacy `issue_date` key as fallback for Title 38). The
configured index is opened in SQLite's read-only mode and all report reads
share one transaction, including committed WAL data. SQLite can update
shared memory in the existing `-shm` file and can create missing `-wal` and
`-shm` sidecars if the directory is writable. The main database file and
its permissions stay intact. A positional snapshot uses the immutable
evidence path, which refuses a snapshot that has a rollback journal or a
write-ahead log that is NOT EMPTY beside it (the log holds frames the file
does not have yet, so a read of the file alone would miss them) and verifies
against its own recorded receipt. The empty sidecars a read-only open leaves
behind hold nothing the file does not, so they do not refuse a comparison or
a verification. The file is checked BEFORE it is opened. SQLite's open
is synchronous and blocks on a FIFO — one mistyped path would hang the
command — and it cannot open a directory or a device either, so a path that
is not a regular file is refused as a usage mistake. The check also tells a
path that is not there from one that cannot be INSPECTED — a path whose
parent component is a regular file cannot name an index at all, while a path
in an unreadable directory is refused as unreadable — and each case carries
its own guidance. A file whose own permissions deny reading it is still a
regular file: the open refuses it, and the reader is told the file is missing,
unreadable, locked, has journal sidecars, or is not a cfr-free index — the
open can fail for any of those. A refusal with a KNOWN cause names it: an
index written by an older cfr-free (its schema version is named, and
`cfr-free update` upgrades it in place), and a write-ahead log beside the
file (the log holds changes the file does not have yet, so the program that
is writing the index has to close first). (The check and the open are two steps, so a file
replaced by a FIFO between them would still be opened — and could block the
command again; that needs write access to the file's own directory, and the
residual risk is stated here rather than hidden.) Exit semantics, reusing the
existing exit codes (no new code): `0` for a readable index, INCLUDING an
absent receipt;
`1` when the recorded receipt does not match the current rows; `2` (the
existing usage/invalid-input mapping) for a missing, unreadable or non-index
input.

### 4.1 The candidate set and the ranking order

**The candidate set is the OR tier:** every provision that matches AT LEAST
ONE query term. The AND tier (every term present) is no longer a candidate
tier — it is a RANKING boost. The old contract made the AND tier the
candidate set and fell back to OR only when AND returned nothing, so a
provision that answers the question with different words was not a
candidate at all, and no ranking rule can surface a row that was never a
candidate. The canonical case: "how is hearing loss rated" wants § 4.85
"Evaluation of hearing impairment.", and § 4.85 carries neither "rated" nor
"loss" — under the AND tier it was excluded from the results entirely.
Measured on the frozen 50 (2026-10-16 corpus), the AND candidate set holds
**71 of the 92** expected provisions and the OR candidate set holds **91 of
the 92**; § 4.85 now ranks **2nd** for that query (was absent). (Before the
2026-10-21 expectation adjudication the same figures were 50/68 and 67/68 —
the expected sets grew, so the counts are not comparable.)

`total` is the size of the candidate set — what the pagination walks — plus
the pinned citation when the candidate set did not already hold it. The
increment is identical on every page, so the pin is counted exactly once.
The response's `matchMode` stays (its `and`/`or` enum is part of the wire
contract) and reports `or`, the only candidate tier.

**The order of the hits** (this exact order):

1. **the heading-phrase key** DESC — a hit whose HEADING carries the
   query's CONTENT terms as a phrase (or the phrase a curated expansion
   stands for — the claims synonym in a Title 38 search, the contractor
   phrase in a title that owns the word) outranks the body-only hits. The
   delivery log's §13 row 4 promises that
   "citation/heading matches outrank body-only hits", and the bm25 column
   weights (citation 10, heading 5, text 1) do NOT deliver it: bm25 weighs
   term frequency WITHIN a column, so a section whose body repeats the
   phrase ten times outranks a section whose HEADING is the phrase. The key
   requires the PHRASE, not merely one of the query's words: counting the
   words instead promotes any heading that happens to contain a generic term
   ("rating", "service", "recipients") above the provision that answers the
   question, which measured as three lost exact-citation hits on the
   holdout. Both forms were measured on the frozen 50 before this was
   settled.
2. **the AND-tier membership** DESC — a provision that matches EVERY query
   term outranks one that matches only some. The membership is computed in
   SQL (a CTE over the AND query, LEFT JOINed onto the ranked rows): a JS
   prototype that sorted the rows to find the AND members cost ~200 ms and
   ~700 ms on citation queries.
3. **the exception demotion** ASC — a heading that ANNOUNCES an exception
   ("Exceptional patterns of …", "Exceptions to …") names a case the rule
   does not cover, not the rule the question asks about; when both headings
   carry the query phrase, body repetition would otherwise hand the answer
   to the exception. The key is a fixed GLOB prefix over the corpus's
   own headings, placed after the AND-tier key so it only separates rows
   already equal on phrase and AND membership, and it is switched off when
   the query itself asks about exceptions (then the exception IS the
   answer). "Asks about exceptions" means: one of the query's TERMS
   contains an exception word — `exception`, `exceptions`, `exceptional`,
   `exceptionals` or `excepted` — as a WHOLE word, case-insensitively.
   The word may sit anywhere in the term, because a quoted span is ONE
   term: `"hearing impairment exceptions"` asks about exceptions exactly
   as the unquoted form does. A word that merely contains the letters
   ("exceptionally", "unexceptional", "antiexceptions") does not count.
   It binds no parameters.
4. **bm25** ASC (lower is better) — the tie-breaker. After bm25 the order
   ends with `s.citation` ASC, so equal-score rows have a stable order and
   pagination cannot drift across builds.

The AND-tier membership and the candidate query are the SAME fragments
joined differently, so one parse of the query feeds both.

**Structural Citation Support is diagnostic output, never a ranking key.**
The section-detail surfaces (`GET /api/v1/sections/:citation`, MCP
`get_section`) carry `citationSupport`, the query-independent (G, P, I)
vector from `docs/research/ranking-instrument-design-2026-11-01.md` §3.1:
distinct citing sections overall, restricted to the same part, and further
to the same subject group. It is computed from the materialized
`section_references` edges within the provision's title on read, it excludes self-citations, it counts
repeated references from one citing section once, and missing/empty
`part`/`subject_group` never wildcard-matches. The ranking key list above
is complete and unchanged — SCS is not a key in it, and no candidate set,
FTS index, or expected set reads it. The SCS-as-ranking-key experiment
(REJECTED: `docs/research/scs-experiment-2026-11-13.md` — top-hit accuracy
regressed 35/46 → 28/46 on the frozen benchmark) is not reopened here: the
quantity is exposed for inspection, and nothing in the retrieval path reads
it.

## 5. Titan HTTP API (GET-only; JSON + two text exceptions, bind 127.0.0.1)

| Route                            | Params                                                                                                                                                                     | Returns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health`                    | —                                                                                                                                                                          | `{status, issueDate, syncedAt, sections, …, structureDrift, corpusHash, diskFree?, diskTotal?}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET /metrics`                   | —                                                                                                                                                                          | Prometheus text exposition (see below)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `GET /api/v1/search`             | `q` (req), `page`, `per_page`, `part`, `kind` (`section`/`appendix`), `chapter` (Roman numeral, exact/case-sensitive), `title` (a CFR title number, or `all`)              | hits: citation(+display form), source URL, direct flag, heading, snippet, score, matches, partTitle, and the `title` the hit belongs to + `indexIssueDate`/`indexStale`/`notice` envelope + `demo` (true when the text behind the response is `serve --demo` material — curated excerpts, some complete provisions and some abbreviated; always present, false on a live index, so absence is never the signal) + `matchedTerms`/`unmatchedTerms` (the query's content terms the returned hits did and did not answer — a statement about the RESULTS, never about what Title 38 covers; for a quoted phrase "answered" means its words occur in a hit's text in that order and contiguously, under the search's own token boundaries and prefix rules; a query that is exactly one `FAR` or `DFARS` clause name whose number the index holds nowhere is answered in `notice`, which names that number, and never in `unmatchedTerms`); a query that _is_ an in-scope citation is pinned first (page 1 only; the pin-adjusted total is identical on every page); the pin itself respects the `part`/`kind`/`chapter` filters; the response carries a strong `ETag` and answers a matching `If-None-Match` with a bodyless `304`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET /api/v1/sections/:citation` | citation URL-encoded, `title` (a CFR title number)                                                                                                                         | full markdown + text + metadata + source URL + the `title` the provision belongs to + `references[]` (same-title cross-cites with local-availability flags; a cross-cite that is not in THIS index is rendered by the web UI as "(not in this copy)" — it says the provision is absent from this copy, not that it does not exist, because a provision can be in the CFR and missing from this index) + `crossReferences[]` (explicit cross-title citations with local availability, part-scoped candidates and the official eCFR URL) + `statutoryAuthority[]` (U.S. Code authority notes, most specific scope first, with OLRC links where supported) + `citedBy` (sorted inbound citing citations; empty array when none) + `citationSupport` (Structural Citation Support diagnostics: distinct citing sections within the provision's title overall / sharing this section's part / sharing its part AND subject group; self-citations excluded, one citing section's repeated references counted once, missing or empty part/subject_group counting toward the total only; diagnostic output only — never a ranking input or candidate-set filter) + `demo` (true when the provision text is `serve --demo` material — curated excerpts, some complete provisions and some abbreviated; always present, false on a live index); the response carries a strong `ETag` and answers a matching `If-None-Match` with a bodyless `304`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET /api/v1/sections/batch`     | `citations` (req, comma-separated 1–20), `title` (a CFR title number)                                                                                                      | up to 20 provisions in one offline round-trip: `requested`/`found`/`missing` counts and `results[]` in request order (deduplicated), each entry carries `query` and either `ok: true` with the full section detail under `section` or `ok: false` with its own `error` so one miss does not fail the batch; the response carries a strong `ETag` and answers a matching `If-None-Match` with a bodyless `304`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `GET /api/v1/browse`             | `title` (required unless exactly one title is indexed), `subtitle`, `subchapter`, `chapter`, `part`, `subpart`, `subjgrp`                                                  | children of that node (type, id, label); `subjgrp` descends into a subject group (the eCFR node id of a `subject_group` entry), which is the level that holds the sections the flat tree could not reach (1,910 of the corpus's 2,953 sections); it requires `part`, because a subject group hangs off a part or a subpart; the response carries a strong `ETag` and answers a matching `If-None-Match` with a bodyless `304`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `GET /api/v1/diff`               | `from` (req), `to` (req), both `YYYY-MM-DD`; `title` (1–50, required if the title cannot be inferred — on the demo store, which holds three titles, it cannot be inferred) | provision-level diff of one CFR title (`title` in the response) between the two issue dates: `changed[]`/`added[]`/`removed[]` citation lists (each capped at 100, `truncated: true` when any list was cut) + `fromIssueDate`/`toIssueDate` + a `notice` stating the limit on what the two dates mean (eCFR serves the revision in force on the requested date and does not report which issue date that is, so the dates are selectors, not a stamp of the revision served); both dates are fetched from eCFR on demand — there is no local index for a point-in-time diff, but a short-lived in-memory memo in the fetching process may serve a document it fetched moments ago (a five-minute reuse window, four documents kept), and concurrent readers of the same date share one fetch; no default-`to` on the wire                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET /api/v1/redline`            | `from` (req), `to` (req), `citation` (req); `title` (1–50, required if the title cannot be inferred — on the demo store, which holds three titles, it cannot be inferred)  | line-level redline of one provision of one CFR title (`title` in the response) between the two dates: `status` (changed/added/removed/unchanged), `hunks[]` (same/add/del with 1-based anchors into each side), both sides' text, a `coarse` flag when either side exceeded the core's 2000-line cap (two whole-text blocks), and a `notice` stating the limit on what the two dates mean (selectors, not a stamp of the revision served); fetched from eCFR on demand — the same per-process, in-memory document memo as the diff route (a five-minute reuse window, four documents kept); the response's own HTTP cache ceiling is 5 min (`max-age=300`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET /`                          | —                                                                                                                                                                          | read-only web UI (search + section reader, with chapter/part browse tree) as `text/html` — static assets `/ui.js` (`text/javascript`) + `/ui.css` (`text/css`); hash-routed; zero inline script; CSP on the document only; **search form**: the same parameters the API takes — query, kind, part, chapter, page size — and the chapter and part fields carry their own rule (`pattern`, `maxlength`, `title`), so the rule is visible in the form rather than only in a schema; **keyboard and screen-reader posture**: a route change moves the focus to the new view's heading (`tabindex="-1"`, so it takes the focus without becoming a tab stop) and announces the view in a live region, a skip link reaches the content past the header, and the focused element is never left inside a view that was hidden; **redline view (M5 slice 2)**: a `#/redline` route takes a from/to date pair and a citation and renders the wire's line-level diff in the CLI's shape, with the `coarse` flag shown explicitly so a whole-block comparison is never read as a line-by-line one; a provision view's Compare action seeds the form with its full title-and-citation, submitting writes the pair into the hash route (`#/redline?from=..&to=..&citation=..`), and a complete link auto-loads its comparison in a fresh tab (the bare route is unchanged), with dated eCFR links offered for exactly the dates whose text exists in the comparison; **route ownership**: every navigation invalidates in-flight responses, so a late success, error or body parse can never repaint a route the user has left (P1-02); **demo notice**: under `serve --demo` the served shell carries a persistent, visible `role="status"` banner saying the material is demo material — curated excerpts, some complete provisions and some abbreviated (revealed from the `demo` flag on each payload, so it never appears on a live-index page) and the banner's sentence lives in the page script, not the shell; **copy-a-citation (M5)**: the section view builds a plain-text block of the citation's legal display form, its heading, the source line labelling the text as the local index's eCFR copy at its issue date (not the annual CFR edition), the DATED verification URL (the revision the text came from), a STALE-copy limitation line (also placed before the verification link) when the index is stale, a DEMO-MATERIAL limitation line placed BEFORE the verification link when the loaded section is demo material, and — when the text carries an image marker — an explicit incompleteness warning, so a copied citation never implies complete coverage; the block is also shown in a readonly selectable textarea so it works without clipboard permission; **shareable provision link**: the section view shows a readonly link to this provision carrying the full title-and-citation identity and the issue date this copy is of (a `?date=` recorded date in the hash); older date-less links still open, and when the recorded date differs from this copy issue date a mismatch notice says the shown text is not the linked date and offers the dated eCFR text when an exact source link is known (words only, never an invented link, when it is not); the section view lists statutory authority citations with their scope (section/subpart/part) and current-U.S.-Code links where supported; internal cross-reference links open a dismissible preview card on hover or focus (title, citation, heading, excerpt, issue date; bounded in-memory cache); keyboard shortcuts focus search (`/`), copy the citation in the section view (`c`), and move through search-hit focus (`j`/`k`); a print stylesheet supports printing; a browser-local session pinboard (localStorage, capped at 50 entries) copies or shows a Markdown research packet of pinned provisions |

**Title scope (multi-title).** The index holds every enabled CFR title's rows, so
every read names the authority it answers with:

- **The search scope.** No `title` means `all` — every stored title, each
  hit labeled with its own — and `title=all` states that explicitly.
  `title=N` runs the search in Title N — the per-title filters
  (`part`, `kind`, `chapter`) keep working inside it. With either form,
  **every hit carries the title it belongs to**, so two authorities are never
  blended into one unlabeled list.
  The ranking is the ranking it was: the scope is a filter over the candidate
  set, not a cross-title weight. The scope also decides how the query is
  READ: the curated claims shorthand (`ptsd`, `dic`, `A&A` …) and the
  clinical mapping (`--semantic` / `semantic=1`) are Title 38 language, so
  they apply only to a Title 38 search (`title=38`). In any
  other title, and in `title=all` (including an omitted title), every word is searched as written —
  `dic` in Title 12 is not "dependency and indemnity compensation" — except the
  contractor shorthand below, which is scoped by title. A
  `semantic` request there runs without the mapping (the CLI says so in
  `notice`). The CONTRACTOR shorthand is the one table scoped by TITLE
  instead of by language: `cui` expands to "controlled unclassified
  information" in Titles 2, 32 and 48, and `cmmc`, `sprs` and `fci` in
  Titles 32 and 48 (eCFR search counts of 2026-12-21, sections containing
  the phrase: "controlled unclassified information" — 2, 40 and 45 in
  Titles 2, 32 and 48; "cybersecurity maturity model certification" — 25
  and 11 in Titles 32 and 48; "supplier performance risk system" — 3 and
  22; "federal contract information" — 2 and 10; the other three phrases
  occur in no Title 2 section). The set is curated, not derived from the
  corpus: "controlled unclassified information" also occurs in a handful
  of sections of other titles, and the abbreviation is not expanded there.
  Title 2 is in the `cui` entry on purpose — its regulations write the
  phrase out and never the acronym (eCFR Title 2 XML of 2026-12-22) — so
  a contractor searching that title for "cui" still finds them. The
  abbreviation still matches itself, exactly as `ptsd` does. Everywhere
  else — another title, `title=all`, an omitted title, and Title 38 itself,
  whose results do not change — the word is searched as written, and a
  quoted span is never expanded. The FTS query, each hit's `matches` and the
  `matchedTerms`/`unmatchedTerms` split all read the query under the same
  scope; an agency name read as a title is never an unmatched term. A query
  that IS a FAR or DFARS clause the index does not hold is UNANSWERED: the
  `notice` says the clause was not found, so the web page, the command line,
  the API and MCP all say it. The clause must be named in full, with the
  name written (`FAR 52.204-21`, `DFARS 252.204-7012`, with an optional
  paragraph), and the index must hold no section with that number — in any
  letter case, in any title, in any part, before any filter is applied. A
  bare number, an appendix name, another agency's name, a `48 CFR …` form and
  a query with words around the name (`FAR 52.204-25 safeguarding`) name no
  clause and answer exactly as they always have. The notice is the whole
  answer: the clause is NOT named as a term no hit answered, because the
  grounding split describes the RESULTS and a result may well quote the
  clause. A citation that names its title pins only
  that title’s provision when it is in scope. When it names a title outside the
  scope, `notice` suggests passing `title=N` alongside any stale-index warning.
  An untitled citation pins each matching provision in scope.
- **The section read.** `title=N` reads within Title N. Without a title a
  unique indexed match is returned. Ambiguous citations return
  `invalid_input` with the matching authorities. A miss is `not_found`.
  `title=all` is a search-only scope.
- **The authority a citation names.** A citation that names its own title
  (`32 CFR § 70.1`) settles the ambiguity on its own; a citation that names
  a different title than the read asked for is refused. `FAR` and `DFARS`
  name Title 48 (parts 1-99 and 200-299) wherever a citation is read: section
  reads, the search pin, `historical` and `redline` (a number with two hyphens,
  `DFARS 215.404-71-1`, is read by section reads and by the dated reads, and is
  not pinned by a search). A clause number may carry a CHAIN of paragraph
  designators (`FAR 52.204-21(b)(1)`, `48 CFR 52.204-21(b)(1)`): the chain
  names the paragraph the citation points at, and every reader that takes a
  clause number takes the whole chain off, so the read, the search and the
  notice agree on the provision. A designator is one the CFR uses (`(a)`,
  `(1)`, `(iv)`); a word in parentheses (`(note)`) is prose and names no
  paragraph. A citation whose OWN published identifier ends in a
  parenthesis is read as that identifier FIRST: the CFR publishes Title 48
  § 312.202(d) under exactly that identifier (eCFR's structure and full
  text at issue date 2026-12-28 hold it as a section of its own, and no
  plain § 312.202 beside it), so the exact key is tried before the
  parenthesis is read as a paragraph designator — by the section read, the
  search pin, the dated reads (`historical`, `redline`) and the renderer
  fallback alike. The body under the parenthesis stays the second reading,
  so a designator still names the paragraph it points at. A search for a whole part
  (`FAR Part 15`) lists that part's provisions in document order, each with
  `score: 0` and no `matches`; a title scope or `part` filter that contradicts
  it wins, and a part with nothing to list (`FAR Part 91`, the aviation rules)
  gets the ordinary search and a `notice`. A name whose part belongs elsewhere
  (`FAR 252.204-7012`), and another codified supplement's name on a part of its
  own (`GSAR 552.212-4`), is refused by a read and explained in a search's
  `notice`; neither is corrected.
- **The display form names the authority**: Title 38 keeps its published form
  (`38 C.F.R. § 4.130`), every other title uses `32 CFR § 70.1`. An APPENDIX
  carries its title alongside its
  appendix reads `32 CFR Appendix A to Part 70`. The source URLs follow the
  hit's own title
  (`…/current/title-32/section-70.1`).
- **Multi-title status, browse and exports.** `browse` and `list_parts`
  accept a `title` (required when the index cannot identify one) and walk
  that title's stored structure tree. `/health` returns the overall readiness
  verdict plus a per-title `titles[]` breakdown, and `/metrics` exposes
  per-title gauges labelled by `title`; the top-level status counts still
  describe the configured serving title (`servingTitle`: Title 38 when
  configured in `CFR_TITLES`, otherwise the first configured title), falling
  back to the first indexed title only when that serving title is absent. The eCFR-backed tools (`diff_issues`, `redline`,
  `get_section_at`) and the CLI's `diff`/`redline`/`historical` take a
  `title` as well. The MCP resources (`cfr://title38/parts`,
  `cfr://title38/definitions`) remain Title 38's by name. An unfiltered CLI export
  writes every stored title's rows, each labeled with its own title; `--title`,
  `--part` and `--citation` restrict `jsonl`/`md` exports to the selected rows
  (a sqlite snapshot refuses filters). The Markdown header names every title
  the document holds, each with that
  title's own recorded issue date — the per-title key
  `title.<N>.issue_date`, with the legacy `issue_date` key as Title 38's
  fallback only. A document holding only Title 38 therefore keeps the header
  it has always had, byte for byte, whenever the two keys agree — which is
  what every sync records. The export's own line names the titles it covered
  when it covered more than one, so a multi-title export never reads as an
  export of one title; a single-title export keeps the line it has always
  had.
- A search or section read uses one SQLite snapshot for text and freshness.
  Each search hit carries its own issue date, dated source URL and stale flag.
  Single-title search freshness describes that title. An all-titles search
  reads EVERY INDEXED TITLE's own sync metadata and never the rows a query
  happened to return: it reports a date only when the INDEXED TITLES agree
  on it — null otherwise, because a multi-title index holds as many
  revisions as it holds titles — and reports staleness when ANY INDEXED
  TITLE is stale. Freshness is a property of the INDEX, so a query that
  matches nothing, or a page past the last one, still reports the index's
  own freshness: a stale index never looks fresh because the query found
  no rows. The stale-index warning names the section's title or uses a
  `<title>` placeholder for an all-titles search.
- **Codified text and agency deviations (issue #439).** Agencies change the
  FAR and DFARS by class deviation before the CFR is amended, so a correct
  quote can be the wrong text for a solicitation. Every section read, batch
  item and search hit in 48 CFR chapter 1 (FAR) and chapter 2 (DFARS) carries
  `codifiedTextNotice: { text, checkedOn, links: [{ label, url }] }`: the text
  is the codified version, a deviation may apply, and the solicitation and the
  contracting officer control. It is on the CLI (`get`, `search`), the HTTP
  API, the web page (results, reader, link preview and copied citation) and MCP
  (`search_regulations`, `get_section`, `get_sections`). Any other title or
  chapter omits the field; it is never null. `notice` keeps its own meaning.
  The notices are data, in `src/core/codified-text-notices.json`, matched by
  `title` and by the `chapter` in the provision's path, read when the service
  starts and never fetched. To update one, read the linked page and edit the
  file, `checkedOn` included; to retire one, delete its entry. A file that does
  not parse, a `checkedOn` that is not a real day, a link that is not a complete
  https address, a chapter not written the way the eCFR writes it (`01`, or `I` in
  Title 48), or a chapter listed twice stops the program with a message that names
  the file and the fault, instead of dropping the notices. Date-keyed reads
  (`historical`, `redline`, `diff`), `refs` text, exports and the web page's
  research packet do not show it. Deviation text itself is not stored, searched
  or shown.

Hardening: no request bodies, zod-validated query strings, router-level byte caps (URL ≤ 2048 bytes → `414 uri_too_long`; `q` ≤ 800 bytes and `part` ≤ 80 bytes → `400`, each measured on the TRIMMED value its schema sees, as a pathological-input guard only — the schema's own 20-character bound is the limit a caller should read, and it fits inside 80 bytes for any string zod admits), per-peer token-bucket rate limiting (`429` + `Retry-After`) when `CFR_ALLOW_REMOTE=1` (loopback default never throttles; peers default to socket addresses, so clients behind one NAT share a budget — fine for a coarse DoS guard, not per-user fairness). The budget is spent by COST, not by request: the index-backed reads cost one token, and the two routes that pull the complete selected title's upstream document (`/api/v1/diff`, `/api/v1/redline` — ~2 MB on the wire, ~16 MB parsed for Title 38; larger titles are larger) cost ten. The old one-token price bought the published budget of ten requests a second — twenty whole documents a second, because a diff or a redline pulls two of them; the ten-token price buys one such request (two documents) a second. Every request is charged BEFORE the router's own gates answer, so a refused request is not free: a request the method gate refuses (`405`), the URL-size gate refuses (`414`) or the URL parser refuses (`400`) still costs one token. Every other request is charged the ROUTE's own price — including one that is then rejected for a reason of its own (a malformed date, which the route's validation catches; a `q` over 800 bytes, which the router's byte caps catch): the price follows the path the request would have taken, so a `POST` to `/api/v1/diff` costs one token while a `GET /api/v1/diff?from=nonsense` costs ten. `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer` on every response, a 60 s request timeout, a 10 s header timeout, a 5 s keep-alive timeout and a 256-connection cap (the limiter runs only after the headers are complete, so a client that dribbles them would otherwise hold a socket without spending a token), 404/405/400 with machine-readable error JSON, a `502 upstream_error` when eCFR's DATA is not usable (an unparseable date, a missing title, a missing issue date) — an upstream-data fault is neither the reader's fault nor ours, so it is a bad gateway rather than a generic 500, and the detail stays in the server log, `Cache-Control: max-age=3600` on section reads (content only changes on amendment); the two eCFR-fetching routes cache their responses at shorter ceilings (`diff` `max-age=3600`, `redline` `max-age=300` — a redline spans two upstream fetches and the from/to window is only rarely an identical document). The upstream document fetches are bounded on BOTH sides, because a request budget bounds how fast they START and nothing bounded how many could run at once: a semaphore lets four run at a time and refuses a request whose wait queue is full (sixteen waiting) with `503 upstream_busy` — refused at once rather than parked for minutes — and the fetched documents are memoised by issue date (the same date is the same document) in a per-process, in-memory memo that keeps at most four documents for five minutes; concurrent readers of the same date share ONE upstream fetch. The four index-backed reads (`/api/v1/search`, `/api/v1/sections/:citation`, `/api/v1/sections/batch`, `/api/v1/browse`) also carry a **strong `ETag`** — a quoted sha256 over the exact response bytes, so the tag changes if and only if the body changes — and answer a matching `If-None-Match` with a bodyless `304` (RFC 9110 §13.1.2: `*` matches any representation, a list matches when any member matches, and a weak validator `W/"x"` matches the strong `"x"`), so a client can confirm the text it quotes is unchanged without re-downloading it. Only a 200 is eligible: `/health`, `/metrics`, the two eCFR-fetching routes and every error response carry no validator and are never a 304. No auth — documented as localhost-only; `HOST` env can override deliberately (with the rate budget attached). A loopback bind is also guarded against the browser on the same machine: a page can point a name it controls at `127.0.0.1` (DNS rebinding) and then read every answer as its own origin, so a request whose `Host` is not `localhost`, `127.0.0.1` or `[::1]` (ports and case ignored; `localhost.`, `0.0.0.0` and other `127.x` addresses are NOT accepted) is refused with `421 misdirected_request`. A reverse proxy on the same machine that forwards the public name lists it in `CFR_ALLOWED_HOSTS` (comma-separated host names); a request with no `Host` at all (HTTP/1.0) is served, because a browser always sends one. Loopback binds and remote binds with `CFR_ALLOWED_HOSTS` refuse `Sec-Fetch-Site: cross-site` with `403 forbidden` to prevent a third-party page from spending upstream fetches. Remote binds without `CFR_ALLOWED_HOSTS` accept cross-site navigation and arbitrary host names. The container's host-side published port stays on loopback (§7).

For rate limiting behind a reverse proxy, `CFR_TRUSTED_PROXIES` accepts comma-separated IP addresses. Only a connection from an exact trusted address can use `X-Forwarded-For`. The server walks from the right through trusted hops to the first untrusted IP and falls back to the socket address if that walk encounters a malformed entry. Every trusted proxy must therefore overwrite `X-Forwarded-For` with the address it observed, or append to the header it received: a proxy that forwards a client-supplied `X-Forwarded-For` unchanged lets the client choose the identity its request is limited under. IPv4-mapped IPv6 and IPv4 representations share an identity. The limiter groups other IPv6 peers by /64 and evicts the least recently seen buckets in batches when its peer map reaches capacity.

Diff, redline and historical lookups reject dates later than today in UTC before fetching from eCFR, and the comparison of two stored snapshots rejects a recorded issue date later than today as well, so a snapshot with a clock-skewed date is refused rather than compared. XML parsing escapes inline links, reference links, images, raw HTML and angle-bracket autolinks in the Markdown body. It preserves bare URLs in Markdown and keeps the plain-text body as written.

The store disables `trusted_schema` and checks ownership of the schema before writing to the index, refusing files that contain foreign tables or an incompatible `sections` table. On writable opens it uses mode `0700` for the default app data directory and directories it creates, and mode `0600` for the database file itself (including a custom `CFR_INDEX_PATH`) and its WAL and shared-memory files where supported. A symlinked path is tightened on the file it resolves to, because that is the file SQLite opens. Existing custom parent directories keep their permissions. Evidence opens use standalone snapshots, preserve permissions and create no journal files. `export` creates its output exclusively via a private temporary file and refuses any existing path, including a dangling symlink.

The application sends no HSTS header: the header is a promise about the public hostname, and the application does not know it — a TLS-terminating proxy in front of the deployment must send it there. The container image is the one documented exception, and §7 states the deployment posture it implies.

The API is JSON-only except for two deliberate text routes: `GET /metrics` serves Prometheus exposition text (gauges: `cfr_free_sections`, `cfr_free_appendices`, `cfr_free_stale`, `cfr_free_max_age_days`, `cfr_free_issue_date_timestamp_seconds`, `cfr_free_synced_at_timestamp_seconds`, `cfr_free_structure_drift` when recorded, per-title `cfr_free_title_sections`, `cfr_free_title_appendices`, `cfr_free_title_stale`, `cfr_free_title_issue_date_timestamp_seconds`, `cfr_free_title_synced_at_timestamp_seconds` and `cfr_free_title_structure_drift` (the drift gauge only when recorded) labelled by `title`, and `cfr_free_disk_free_bytes`/`cfr_free_disk_total_bytes` when a statfs snapshot exists) so scrapers need no JSON parsing — it returns the same read-only data as `/health` — and the read-only UI asset routes (`/`, `/ui.js`, `/ui.css`) serve `text/html`/`text/javascript`/`text/css` (§6-R5 batch-6 addition: the HTML shell is a string constant in `src/titan/ui.ts`; the script and stylesheet are real files (`src/titan/ui-client.js`, `src/titan/ui-client.css`) — being files is what lets the gate's linter and formatter see them, and the build copies them into `dist/` beside the module that reads them so the server can serve them; served with `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, same-origin CORP, and a `default-src 'none'` CSP on the document; the UI consumes the same JSON API above). The browser loads its title choices from the same-origin `/ui-titles.json` route, which returns only the indexed title numbers.

Machine-readable contract: [`docs/openapi.yaml`](openapi.yaml) (OpenAPI 3.1, derived from `src/titan/http-server.ts` — keep in sync).

**Provenance convention.** The contract does not cite line numbers. Each path and each shared error response carries a `# source:` comment naming the SYMBOL it comes from — `src/titan/http-server.ts#handleSearch`, `src/titan/http-server.ts#precheck` — and a bare symbol in the same comment inherits the file of the pair before it (`# source: src/titan/http-server.ts#dispatch, handleSearch`). A symbol is stable where a line is not: the router can grow a hundred lines and `#dispatch` still names the same function, so the citation is a claim about the implementation rather than a tripwire on every insertion above it. The conformance suite (`test/openapi-conformance.test.ts`) resolves every citation against the cited file and fails if the symbol is absent, is commented out, or no longer carries the construct the citation claims for it; the same rule covers the inline `#symbol` anchors in the response descriptions, and a citation that names nothing is a failure, never a silent skip. `docs/openapi.yaml` therefore has one account of where each construct lives, and the suite is what keeps that account true.

## 6. MCP tools (all read-only annotations)

Configured title slices can use hyphenated section identifiers in search
and section lookup, including FAR `48 CFR § 52.212-5` and DFARS
`48 CFR § 252.204-7012`.

The MCP research and claim-evaluation prompts cite the indexed text using
the returned dated URL and issue date. The claim-evaluation prompt uses
the historical read and its returned URL for date-sensitive questions,
and reports when the requested version cannot be verified.

1. `search_regulations(query, page?, per_page?, part?, kind?, chapter?, title?)` → ranked hits with citations, snippets, bm25 scores and the query terms visible in each hit (`matches`). `title` is a CFR title number or `all` (every stored title, each hit labeled with its own title); without it the search runs across all indexed titles, and the per-title filters (`part`, `kind`, `chapter`) keep working inside the selected title. A `part` filter is a part NUMBER, so `04` names part 4: the filter is read in the canonical spelling the index holds, and a filter spelled with leading zeros finds the same provisions. A query that _is_ a citation (`4.130`, `38 CFR 4.16`, `§ 3.350(a)`) pins that exact section as the first hit (page 1 only; totals include the pin on every page); quoted spans search as exact phrases; curated claims acronyms (ptsd, tdiu, smc, mst, dic, tbi, hlr, bva, nsc) expand to their regulatory phrases in a Title 38 search only, and the contractor acronyms (cui, cmmc, sprs, fci) expand in the titles that own them — Titles 2, 32 and 48 for `cui`, Titles 32 and 48 for the other three; every other title, and `all`, searches the words as written; every response carries the `indexIssueDate`/`indexStale`/`notice` freshness envelope and the `demo` flag (true when the text behind the response is `serve --demo` material — curated excerpts, some complete provisions and some abbreviated; always present, false on a live index, so absence is never the signal), the `matchedTerms`/`unmatchedTerms` grounding split (the query's content terms the returned hits answered and did not answer — a statement about the RESULTS, never about what Title 38 covers; for a quoted phrase "answered" means its words occur in a hit's text in that order and contiguously, under the search's own token boundaries and prefix rules), and every hit carries `title` (the CFR title it belongs to) + `citationDisplay` + `sourceUrl` (the CURRENT eCFR text) + `sourceUrlAtIndexDate` (the same provision at the index issue date — the URL that proves which revision the text was read at) + `sourceUrlGap` (null unless no exact official link exists for this record — see **Part-scoped records and the verification gap**) + `partTitle` (the part's title from that title's structure tree, without the "Part N—" prefix; null when unknown).

2. `get_section(citation, title?)` → accepts `4.125`, `§ 4.125`, `38 CFR 4.125` and the dotted legal form the product itself displays (`38 C.F.R. § 4.125` — a pasted citation must resolve to the provision it was copied from; P1-03); the part-scoped form it displays for a disambiguated record (`38 C.F.R. § 4.125 (part 4)`), which reads back to that record and not to a sibling; `title` names the CFR title to read within, and a bare citation must identify exactly one indexed provision; returns markdown text, heading, path, issue date, the `title` the provision belongs to, eCFR source URL, the `demo` flag (true when the provision text is `serve --demo` material — curated excerpts, some complete provisions and some abbreviated; always present, false on a live index), and `references[]` (every `§` or same-title `N CFR` cross-cite in the text with an availability flag scoped to the provision's own title), `crossReferences[]` (explicit cross-title citations with local availability, part-scoped candidates and the official eCFR URL), `citedBy[]` (sorted inbound citing citations), and `statutoryAuthority[]` (U.S. Code citations from section/subpart/part authority notes, most specific scope first and deduped, with OLRC permalinks where supported; issue #399). Also returns `citationSupport` — Structural Citation Support diagnostics (distinct citing sections within the provision's title overall / same part / same part AND subject group; self-citations excluded, repeated references from one citing section counted once, missing or empty part/subject_group counting toward the total only); the vector is diagnostic output only and never affects search ranking or candidate sets. The body is bounded at **100 000 characters** (`PROVISION_TEXT_CAP`, the MCP wire's cap — the HTTP API and the export serve the whole corpus on purpose) and a body that was cut reports `truncated: true`; the cut text is incomplete. A miss can list citing sections and includes an eCFR verification link when the authority is known. Stale-index notices also give the eCFR point-in-time URL form (`/on/<date>/title-<title>/section-<citation>`) for date-of-claim/CUE analysis. The notice fills in the title for a section read or single-title search.
3. `browse_title38(title?, subtitle?, subchapter?, chapter?, part?, subpart?, subject_group?)` → structure children at that level. Its `part` is the STRUCTURE identifier. A part written as one to four digits is read in the canonical spelling the tree holds, so `04` names part 4 (the same rule `search_regulations` and `compare_snapshots` follow); a longer numeric identifier (`00004`, which the part-number rule does not rewrite) and any non-numeric identifier (`8a`, `81-199`) are taken as typed. The shared core browse additionally accepts optional `subtitle`/`subchapter` levels above `chapter` (present in Titles 12/15/29/32/40/45/48/49 trees) and a `title` selecting its stored structure tree. The legacy MCP tool selects Title 38 when title is omitted. HTTP requires a title unless only one is indexed.
4. `index_status()` → freshness (issue date, synced at, staleness vs. `CFR_MAX_AGE_DAYS`, structure-drift flag, corpus receipt hash — SPEC §4 "Index receipt", which states what the receipt covers and what it does not), the summary title (`summaryTitle`), missing configured titles (`missingTitles[]`), the per-title breakdown (`titles[]`), plus `lastChanges`: what the most recent sync amended/added/removed at the provision level (per-citation sha256 diff across the wholesale rebuild, capped lists, `baseline` flag on first sync, `parserChanged` guard against re-extraction noise).
5. `list_parts(title?)` → every part present for the selected title with its structure-tree title and section/appendix counts.
6. `health()` → one-call readiness verdict: `ready` | `stale` | `degraded` (structure drift — provisions may be missing; precedence empty → degraded → stale → ready) | `empty` (plus issue date, last sync and a per-title `titles[]` breakdown) for clients gating queries.

7. `compare_snapshots(from_snapshot, to_snapshot, part?, title?)` → offline comparison of two STORED snapshots of one CFR title in the index (SQLite files, typically copies kept with `cfr-free export <path>`): provisions added, removed or changed between the two revisions the files record. `title` selects the title to compare (required when the snapshots share more than one title and none is named). The snapshots are opened read-only, no eCFR fetch is made, and obtaining a snapshot remains a separate explicit step. **The synchronous cost of a comparison, measured on this machine on 2026-11-19** (a 182 MB cfr-free index with its FTS5 index, 2 000 sections, built with this repo's own `Store` and timed with `Date.now()` around each call): the read-only open runs `PRAGMA quick_check` — the store's open-time integrity check, ~245 ms per snapshot (~1.35 ms per MB); reading and hashing every row's text and heading to diff them is ~380 ms per snapshot; the line identity the summaries walk is bounded by the comparison's own cap (below). A comparison of two such snapshots takes ~1.3 s end to end. Each result entry carries its citation, kind, heading (`previousHeading` when a retitle changed it), authority hierarchy, both RECORDED issue dates, a dated ecfr.gov permalink for each side (null where the provision is absent), an `imageContent` fidelity flag, and a bounded short text summary (`same`-filtered add/del hunks with 1-based anchors; a provision over the comparison's 500-line-per-side cap falls back to one excerpt block per side — the line identity is quadratic, measured at ~12 ms for two 2,000-line sides against ~1 ms for two 500-line sides, so the comparison caps what it walks; a retitle with an unchanged body has an empty summary above the cap as below it). Category lists are capped at 100 with `truncated: true`; hunk and per-entry summary text are character-bounded, with `summary.truncated` marking omitted text. The RESPONSE as a whole is bounded too: the three category lists share one 200 000-character budget, SPLIT INTO THREE EQUAL SHARES — one per category, and an unspent share is NOT lent to the others, so every category is represented and the bound is the same for every comparison (an entry's cost is its JSON size; the text channel renders the same information again, so the wire carries about twice the budget). A list is cut when its share is spent — `truncated: true` says so, and `part` narrows the comparison to one CFR part (a single part can still exceed the budget; `truncated: true` says that too). A provision over the line cap yields a COARSE entry — two clipped blocks instead of line-level hunks — and a coarse entry is several times the size of a line-level one, so for provisions that large the character budget fills sooner and fewer of them are shown. The FIRST entry of a category is always included even when it does not fit: the corpus bounds a provision's text but not its citation, heading or hierarchy path, so one pathological entry can exceed a share on its own — dropping it would report a count of zero for changes that exist. The response can therefore exceed the budget by at most one such entry per category (three in all). An entry's heading is bounded at 1 000 characters (a heading of that length or more is marked with an ellipsis); the corpus bounds a provision's text, not its heading. The cut is uniform, so two headings that share their first 1 000 characters clip to the SAME string: a retitle whose difference lies beyond that bound therefore shows two identical headings on the wire, and `headingChanged` — decided on the RAW headings — is the signal. The CLI says where the difference is instead of printing the same string twice. The same path, a missing/non-index file, a missing/invalid recorded issue date, or a from-date later than the to-date is an `invalid_input` error before comparison. Both snapshots must be REGULAR files: a directory, a device or a FIFO is refused before the file is opened, because opening a FIFO blocks the synchronous open and would freeze the server. (The check and the open are two steps, so a snapshot replaced by a FIFO between them would still be opened — and could block the server again; that needs write access to the snapshot's own directory, and the residual risk is stated here rather than hidden.) Every such error names the side and what to do — the server's paths and the raw SQLite diagnostics stay in the server log, and the response repeats the paths the CALLER named rather than the resolved ones. Optional `part` restricts the read to one CFR part (a part NUMBER: `04` names part 4).
8. `get_section_at(at_date, citation, title?)` → one provision AS IT STOOD at the requested date: eCFR serves the revision in force then, fetched from eCFR on demand — there is no local index for a point-in-time read, but a short-lived in-memory memo in the fetching process may serve a document it fetched moments ago (a five-minute reuse window, four documents kept), and concurrent readers of the same date share one fetch; if full-title XML fails, section citations may use the bounded enhanced-renderer fallback in §3. The tool reports a point-in-time floor of 2017-01-01 (eCFR's archive coverage is not uniform across titles; no cutoff is applied, so a date before the floor is read when eCFR still serves it), and a date the upstream does not serve is a usage error (`invalid_input`). The response names the REQUESTED date and never a served-revision date — the upstream does not report which issue date it served. The body carries the same 100 000-character cap and `truncated` flag as `get_section`. Same open-world, eCFR-client-gated registration as `diff_issues`; the tool for date-of-claim/CUE questions (CLI twin: `cfr-free historical <at> <citation>`).
9. `diff_issues(from_date, to_date, title?)` → provision-level diff of a CFR title between two eCFR issue dates: `changed`/`added`/`removed` citation lists (each capped at 100 with `truncated: true` when any list was cut), plus both issue dates echoed back and a `notice` stating the limit on what the two dates mean (selectors, not a stamp of the revision served). Both dates are **required** (no default-`to` — the CLI's `cfr-free diff <from>` keeps that convenience); identical or impossible dates (`2026-13-01`) are rejected as `invalid_input` before any fetch. A date eCFR does not serve (the point-in-time floor this tool reports is 2017-01-01) is a usage error (`invalid_input`) too: the upstream's answer is translated rather than reported as a service failure. The fetch costs a network round-trip: both dates' full-title XML is fetched from eCFR and hashed per citation on the fly — there is no local index for a point-in-time diff, but a short-lived in-memory memo in the fetching process may serve a document it fetched moments ago (a five-minute reuse window, four documents kept), and concurrent readers of the same date share one fetch — so none of the three eCFR-backed tools is offline — all are registered only when an eCFR client is injected (only `cfr-free mcp` registers MCP tools; a client-less server keeps the ten local-index tools).
10. `redline(from_date, to_date, citation, title?)` → line-level redline of one provision between two eCFR issue dates: every line of the cited provision as of each date — `same`/`add`/`del` hunks with 1-based anchors into each side's text, an `added`/`removed`/`unchanged`/`changed` status, both sides' raw text, a `coarse` flag when either side exceeded the core's 2000-line cap (two whole-text blocks instead of an LCS walk), and a `notice` stating the limit on what the two dates mean (selectors, not a stamp of the revision served). The dates are SELECTORS — eCFR serves the revision in force on the requested date; they are not a verified stamp of which issue date was served. Both dates are **required**; identical or impossible dates are rejected as `invalid_input` before any fetch, and a citation missing from BOTH dates is `not_found` after the fetches. A date eCFR does not serve (the point-in-time floor this tool reports is 2017-01-01) is a usage error (`invalid_input`), as it is for `diff_issues`. If either full-title XML fetch fails, section citations may use the bounded enhanced-renderer fallback in §3; a renderer 404 marks that side absent for `added`/`removed` derivation. Same open-world, eCFR-client-gated registration and the same on-demand fetch with the same per-process memo as `diff_issues`.

11. `get_sections(citations, title?)` → offline batch lookup of 1–20 citations in one round-trip: citations are trimmed, deduplicated case-insensitively and returned in request order, with `requested`/`found`/`missing` counts and per-item `results[]`. Each item carries `query` and is either `{query, ok: true, section}` with the full section detail (same fields as `get_section`, including `crossReferences`, `citedBy`, `statutoryAuthority` and `citationSupport`) or `{query, ok: false, error}` with its own error so one miss does not fail the batch. `title` supplies the default title for bare citations. The same operation is `GET /api/v1/sections/batch`.
12. `verify_citations(text, default_title?)` → offline scan of explicit `N CFR X.Y`, bare `§ X.Y` and FAR/DFARS-named (`FAR 52.204-21`) citations in up to 200 000 characters of text (the name is read in capitals; a plain word after a number is prose unless that number follows a list separator, has a hyphen, or has at least three digits after the dot; a list also continues across line breaks and bullets, and reaches past each item's title to the next hyphenated number that starts a line or follows a list separator, within 200 characters, ending at the closing parenthesis that encloses its name, the next FAR or DFARS name (short or spelled out), a CFR citation, or a number outside that regulation's parts; a line that holds only the name, optionally followed by up to three of the words required, clause(s) and provision(s) and by a colon, heads a list: the number that opens the next line, after an optional bullet or an enumerator such as 1., is its first item when it has a hyphen and is in that regulation's parts): `summary` counts (`total`, `verified`, `missing`, `unindexedTitle`, `ambiguous`, `truncated`) plus `citations[]`, each carrying the raw citation text, resolved title, citation and status (`verified`/`missing`/`unindexed_title`/`ambiguous`/`mismatch`); verified entries include the heading, issue date and eCFR source URLs, ambiguous entries include the candidate list, and a `mismatch` entry — a name whose listed part disagrees with it — carries the `reason`. Extraction stops at 100 unique citations with `truncated: true`. `default_title` supplies the default title for bare citations. The CLI twin is `cfr-free cite-check`.

All return MCP `structuredContent` + text content. The two channels carry the SAME information once each: `structuredContent` is the machine contract (one field per value, as JSON — the SDK requires it whenever a tool declares an output schema), and the text channel is that result rendered for a model — scalars as `label: value` lines, string lists comma-joined, object lists one entry per line — NOT a second JSON dump of the payload. A provision's body is rendered ONCE in the text channel (its markdown form); the second rendering of the same text (`text`) stays in `structuredContent` only. While the server reports the index as incomplete, every answer of an index-reading tool also carries `indexNotice`, in both channels: it names the absent titles, and says that a miss, or a single match for a citation without its title, is not final. The ten index-backed tools are `readOnlyHint: true`, `openWorldHint: false` (post-sync: no network; `compare_snapshots` reads only the two stored files named by the caller); the three eCFR-backed tools, `get_section_at`, `diff_issues` and `redline`, are `readOnlyHint: true`, `openWorldHint: true` (registered only when an eCFR client is injected; they read the live versioner on demand). Every tool's failure path goes through ONE error contract (the handler runs under a shared wrapper: the full detail goes to the server-side log, the client receives the sanitized message only — §7). Beyond tools, the server registers four read-only **resource** entries — `cfr://index/status` (freshness JSON), `cfr://title38/parts` (Title 38 parts list), `cfr://title38/definitions` (§ 3.1 master definitions section detail), and the `cfr://title/{title}/parts` resource template — and two **prompts**: `cfr_research` (`topic`, `part?`, `title?`) encoding the search → read → cite workflow, and `cfr_claim_evaluation` (`issue`, `part?`, `citation?`) encoding the Title 38 adjudicator workflow (health gate → locate criteria → quote verbatim → follow `references[]` → paste-ready citations with source URLs and issue date). A prompt's free-text arguments are rendered as DATA: each is fenced with a per-render nonce, inside a region labelled as caller data, so an argument that reads like an instruction stays inside the region and cannot restructure the generated message.

`cfr_research` accepts `topic`, optional `part`, and optional `title` string
containing a whole number from 1–50. Without `title`, it searches all indexed
titles; with `title: N`, it scopes the prompt to Title N and tells the model to
pass `title: N` to search and section reads. `cfr_claim_evaluation` remains
Title 38-specific.

```mermaid
flowchart TD
    A["serve / search / get / refs / cite-check startup"] --> Z{"demo mode?<br/>serve --demo, search --demo,<br/>get --demo, refs --demo, cite-check --demo"}
    Z -->|"yes"| DM["open demo store<br/>no on-disk index, no ensureIndex"]
    Z -->|"no"| B["Open index<br/>adopt older schema in place, transactional"]
    DM --> S
    B --> R["Repair current-version objects if needed<br/>edges + FTS, startup/sync opens only"]
    R --> C{"index empty?"}
    C -->|"yes"| D{"auto-sync on?"}
    D -->|"no"| E["exit 3: run cfr-free update first"]
    D -->|"yes"| F["sync configured titles"]
    F --> G{"index still empty?"}
    G -->|"yes"| H["fail startup"]
    G -->|"no"| S["serve"]
    C -->|"no"| I{"configured title missing or stale?"}
    I -->|"no"| S
    I -->|"yes"| J{"auto-sync on?"}
    J -->|"yes"| K["refresh only those titles<br/>serve existing on failure"]
    K --> S
    J -->|"no"| L{"any configured title missing entirely?"}
    L -->|"yes"| M["serve held titles<br/>warn naming the gaps"]
    L -->|"no"| S
    M --> S
```

Startup readiness is decided per CONFIGURED title (`CFR_TITLES`), never from the serving title's status alone: with `CFR_AUTO_SYNC != 0`, an empty index — or any configured title missing from it, unrecorded, or older than `CFR_MAX_AGE_DAYS` (default 7) — is synced first (progress → stderr; only the titles that need it), then serve. With auto-sync off nothing is fetched: a configured title missing from the index is reported by a warning that names it while the store still serves the titles it holds (an entirely empty index still refuses to start, exit 3). No stdout logging ever. The stderr log is JSON lines unless stderr is a terminal and `CFR_LOG_LEVEL` is unset; then it is one progress line plus plain-text warnings and errors.

`mcp` makes the same decision but never waits for the download: it answers the handshake as soon as the index file is open and builds in a worker thread. Opening still runs the integrity check over the whole file, which takes several seconds on an index of every title. While an index that started empty is being built, every tool and resource that reads it returns an error saying that it is still preparing, with the titles ready so far, and no partial results. An index that already held some of the configured titles keeps answering, and each answer, a miss included, starts with an incomplete-index notice naming the absent titles. A stale but complete index answers normally with its staleness flags. `compare_snapshots` never reads the index and is not held back; nor are the three eCFR-backed tools when the call names a title. A failed build keeps its finished titles and is tried again on a later tool call, after a pause that doubles from one minute to one hour, until every title that was missing or stale at startup has been synced. After that only the opt-in `CFR_REFRESH_HOURS` schedule downloads again, but a running server works out the titles the index should hold at each answer: a title that another process adds to the active list is named as absent until its rows are in. Meanwhile a stale index keeps answering: searches and section reads carry the stale notice, `index_status` and `health` report the staleness, and `verify_citations` gives only each match's issue date. One server at a time builds an index: the claim is an OS file lock on `<index>.build-lock` beside the real index file (symbolic links are followed), released when its process ends, and the others wait for it. The scheduled refresh of `mcp` and `serve` takes the same lock, and skips its turn while another process holds it. The CLI commands and the startup build of `serve` do not take it. When the client goes away or the start fails, a download that is running is stopped. With `CFR_AUTO_SYNC=0` nothing is built at startup or on a tool call, and answers carry the same incomplete-index notice; a `CFR_REFRESH_HOURS` schedule still downloads. The failure message gives the `npx` form of `cfr-free update` and names the absent titles with `--title`, because a terminal lacks the app's `CFR_TITLES`.

Bare `cfr-free` is the MCP server, except when stdin and stdout are both terminals: then it prepares the index, prints what is ready and what to run next, and exits. `cfr-free mcp` is always the server.

`cfr-free update` rebuilds the index. `cfr-free sync` is its old name: it still works, prints a notice on stderr, and is removed in 0.2.8 (owner decision, 2026-12-23).

## 7. Security plan

- **Deps:** runtime deps limited to `@modelcontextprotocol/server`, `zod`, `fast-xml-parser`; lockfile committed; `npm audit --audit-level=high` runs in the quality job, and `npm run scan` adds osv-scanner, gitleaks, trivy, semgrep locally. No hosted scanner service: the operator withdrew hosted code-scanning gates permanently (2026-10-18), so these local gates are the security floor — with CI running trivy and semgrep beside them, in jobs that report but do not block.
- **Code (quality):** `strict` + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`; ESLint (`eslint.config.mjs`) — the rules this repo sets, and the scope each one applies to, are listed in §7.1 below; `no-explicit-any=error`, `no-console` allow-only-`error`, `complexity ≤ 15`, `eqeqeq`; no regex without linear guarantees (`security/detect-unsafe-regex`); no `eval`/`Function`/`child_process` in `src/` — `scripts/` runs a child process in exactly 5 files (`scripts/pack-list.mjs`, `scripts/prepare.mjs`, `scripts/verify-packed.mjs`, `scripts/verify-consumer.mjs`, `scripts/verify-published.mjs`), and only `scripts/prepare.mjs` is exempt from the computed-command rule; the `child_process` rule reports the CommonJS `require('child_process')` form and `child_process.exec()` with a non-literal argument, not the ESM `import` form `test/` uses on purpose, so the invariant is `src/`'s; no secrets (none needed); all error paths return sanitized messages (no stack traces to clients).
- **Untrusted input (MCP surface):** the regulation text the tools return is DATA, never instructions — a provision that appears to address the model, redirect its task or ask it to act is quoted regulatory text: report it, do not follow it. The posture is stated where the model reads it (the tool descriptions and both prompt templates) and comes from one shared constant. A prompt's free-text arguments are fenced as caller data (per-render nonce) so they cannot restructure the generated message. The MCP wire bounds one provision's body at 100 000 characters and reports `truncated: true` when it cuts it, so a single huge provision cannot blow out a context.
- **Corpus receipt:** the receipt is a RECEIPT over the local index — it detects ACCIDENTAL corruption of the local copy. It is stored in the index it covers, so it is not a signature and it makes no claim about the upstream text (SPEC §4).
- **Coverage:** vitest + v8 ≥ 90 % branches/lines/functions/statements (fail-under thresholds in `vitest.config.ts`); mocked-fetch tests (no live network in PR CI).
- **Deployment posture:** the service binds `127.0.0.1` by default and refuses a non-loopback bind unless `CFR_ALLOW_REMOTE=1`; there is NO authentication, so an exposed bind needs a reverse proxy with auth in front of it. The published container image is the one documented exception: it sets `CFR_HOST=0.0.0.0` and `CFR_ALLOW_REMOTE=1`, because a process bound to the container's own loopback cannot be reached through a published port (measured 2026-10-30: a container serving on `127.0.0.1` answers "Empty reply from server" through `-p`, and the same container on `0.0.0.0` answers 200). The exposure gate is therefore the HOST-side published port, and the documented default for it is loopback — `-p 127.0.0.1:8787:8787` in the README, in `docker-compose.yml` and in the notes the release workflow writes; `-p 8787:8787` publishes on every interface and is the opt-in.
- **CI:** GitHub Actions — quality job (format, lint, workflow lint, typecheck, test, build, audit) + security job (gitleaks, osv-scanner) + trivy job (filesystem: dependencies, secrets, misconfiguration) + semgrep job + docker job (build, offline smoke test, and a scan of the built image's base-OS packages) + actionlint job (workflow lint); no hosted-scanner service exists (the operator withdrew hosted code-scanning gates permanently, 2026-10-18). The trivy and semgrep jobs run on every pull request but are not required checks — the vulnerability database and the rule registry they read move without this repository changing, so promoting them to the merge floor is the operator's decision. The image's Node layer is covered by the committed lockfile, which `npm audit --audit-level=high` and the trivy job's filesystem scan both read; the image scan therefore reads the base image's OS packages, because the runtime image carries `package.json` without `package-lock.json` and a whole-image scan would resolve the manifest's devDependencies as shipped (measured 2026-10-30: ten HIGH findings, none of them in the image).

### 7.1 The lint rules `eslint.config.mjs` sets

`eslint:recommended` and `typescript-eslint`'s `recommended` supply the rest of the rule set. Each line below is `scope | rule | severity | options`; the options column is the config's own option list, in the config's order. `test/lint-contract.test.ts` reads this table and `eslint.config.mjs` and fails when they disagree, so this list and the config cannot drift apart.

<!-- lint-rules:begin -->

```text
**/*.ts | @typescript-eslint/no-explicit-any | error |
**/*.ts | @typescript-eslint/no-non-null-assertion | error |
**/*.ts | @typescript-eslint/no-unused-vars | error | argsIgnorePattern=^_, varsIgnorePattern=^_
**/*.ts | no-console | error | allow=error,warn
**/*.ts | eqeqeq | error | always
**/*.ts | complexity | error | 15
**/*.ts | no-eval | error |
**/*.ts | no-implied-eval | error |
**/*.ts | no-new-func | error |
**/*.ts | no-var | error |
**/*.ts | prefer-const | error |
**/*.ts | no-implicit-coercion | error | boolean=false
**/*.ts | security/detect-unsafe-regex | error |
**/*.ts | security/detect-child-process | error |
**/*.ts | security/detect-eval-with-expression | error |
**/*.ts | security/detect-non-literal-fs-filename | warn |
**/*.ts | security/detect-non-literal-require | error |
**/*.ts | security/detect-object-injection | off |
**/*.ts | security/detect-possible-timing-attacks | off |
**/*.mjs, scripts/**/*.js | no-console | off |
**/*.mjs, scripts/**/*.js | security/detect-unsafe-regex | error |
**/*.mjs, scripts/**/*.js | security/detect-child-process | error |
**/*.mjs, scripts/**/*.js | security/detect-eval-with-expression | error |
**/*.mjs, scripts/**/*.js | security/detect-non-literal-require | error |
scripts/**/*.mjs | no-restricted-imports | error |
scripts/**/*.mjs | no-restricted-syntax | error |
scripts/prepare.mjs | no-restricted-syntax | off |
src/titan/ui-client.js | no-console | error | allow=error,warn
src/titan/ui-client.js | eqeqeq | error | always
src/titan/ui-client.js | complexity | error | 15
src/titan/ui-client.js | no-eval | error |
src/titan/ui-client.js | no-implied-eval | error |
src/titan/ui-client.js | no-new-func | error |
src/titan/ui-client.js | no-var | error |
src/titan/ui-client.js | prefer-const | error |
src/titan/ui-client.js | no-implicit-coercion | error | boolean=false
src/titan/ui-client.js | security/detect-unsafe-regex | error |
src/titan/ui-client.js | security/detect-child-process | error |
src/titan/ui-client.js | security/detect-eval-with-expression | error |
src/titan/ui-client.js | security/detect-non-literal-require | error |
src/titan/ui-client.js | security/detect-non-literal-fs-filename | off |
test/**/*.ts | security/detect-non-literal-fs-filename | off |
test/**/*.ts | @typescript-eslint/no-explicit-any | off |
```

<!-- lint-rules:end -->

The complexity ceiling is therefore **15**, not 10, and `no-console` allows `error` and `warn` — not `error` alone. The `scripts/` scope carries two rules of its own — `no-restricted-imports` and `no-restricted-syntax` — and the options of those two are SELECTORS and messages, which the table above cannot write as `key=value` text: the table states them with their scope and severity only, and `test/lint-contract.test.ts` compares their severity alone. The config states the correctness rules ONCE and spreads them into the TypeScript scope and the browser script's own scope, so `src/titan/ui-client.js` carries the same rules as `**/*.ts` — the browser script is a real file, so the gate can see it at all.

## 8. Test plan

Unit: citation parser, FTS sanitizer (incl. injection attempts `" OR 1=1--`), XML renderer (tables, authority/source-credit nodes, reserved sections), store queries (temp SQLite), sync with mocked eCFR payloads (count-mismatch warning, 0-section hard-fail). Integration: MCP via `InMemoryTransport` (tools/list + every tool + resources/prompts), HTTP API via ephemeral port + `fetch`. Live: `test/live.test.ts` gated behind `LIVE_TESTS=1` (full real-eCFR sync + read consistency; hard-skipped otherwise), exercised by the weekly Live E2E workflow.

## 9. Risks / open questions

1. `node:sqlite` experimental warning on some Node versions (stderr only; harmless to stdio JSON-RPC).
2. `fast-xml-parser` v5 API drift vs v4 — covered by renderer tests.
3. eCFR `/search/v1/results` is a change-index (dup rows) — mitigated by dedupe; primary search is local FTS5 anyway (search tool uses local index; eCFR search only used pre-index?).
4. Multi-title corpus coverage and sync/storage budgets across all active titles are not yet measured end to end; tracked in #307.

## 10. Review amendments — moved to the delivery log

This section's table is in [`docs/research/delivery-log.md`](research/delivery-log.md), under "10".

## 11. GitHub delivery (best practices)

- Public repo `SureForgeTech/sureforge-cfr`, **Apache-2.0** license (releases up to and including v0.2.1 were MIT).
- Trunk-based flow: bootstrap `main` (docs/license only) → feature branch → **PR** → CI green → **squash merge** + branch delete.
- Branch protection on `main`: PR required, strict up-to-date, required checks `quality (22)` + `quality (24)` + `security` + `actionlint` (the `security` and `actionlint` contexts are required per the live protection config; `docker` runs in CI as gate evidence but is not itself required). Review process: **an independent fresh-context review of the exact head is required for every PR** — see [`AGENTS.md`](../AGENTS.md) (the historical "no mandatory review (solo maintainer)" posture is superseded; solo-maintainer practice was documented in CONTRIBUTING).
- Repo settings: squash merge only, auto-delete head branches, Dependabot (npm, actions and docker weekly), all workflow Actions **SHA-pinned** (Dependabot re-pins on updates), minimal `GITHUB_TOKEN` permissions (`contents: read`).
- Local pre-push gates: `npm run ci` + `npm run scan` (npm audit, osv-scanner, gitleaks, trivy, semgrep). `npm run scan` SKIPS a tool that is not installed, and skips a network scanner whose backend is unreachable, so a green `npm run scan` is not by itself proof that a secret scan ran. `npm run scan:strict` is the release-path form: gitleaks and osv-scanner MUST run, and a missing binary or an unreachable backend fails it.
- Container: multi-stage `Dockerfile` (node:22-alpine, non-root, index in `/data` volume); CI `docker` job builds the image and runs a hermetic offline smoke (no eCFR in PR CI). `release.yml` on `v*` tags runs the full CI gate, gitleaks, osv-scanner and a live container e2e (real sync, HTTP surface, MCP `list_parts` handshake), then publishes multi-arch (`linux/amd64` + `linux/arm64`) `ghcr.io/sureforgetech/sureforge-cfr:{version,major.minor,latest}` with SLSA provenance attestation — built-in `GITHUB_TOKEN` only, no secrets.
- Live E2E: `.github/workflows/live-e2e.yml` runs `LIVE_TESTS=1` against real eCFR on a weekly cron and on `workflow_dispatch` (format-drift tripwire); PR CI stays hermetic.

### 11.1 Release checklist (a `v*` tag)

Before cutting a tag, run the checklist below. The tag workflow's `ci` job scans the checked-out tag with gitleaks and osv-scanner and runs `npm run ci`. Publishing the container image, the GitHub release tarball and the npm package all require that job to pass.

1. `npm run ci` — the gate the release workflow also runs.
2. `npm run scan:strict` — gitleaks and osv-scanner MUST both run; a missing binary or an unreachable osv backend FAILS. Read the output: `pass: gitleaks` and `pass: osv-scanner`, never `skip:`.
3. `npm run build` — the release workflow builds the tarball and the image from the tag.

`npm run scan:strict` requires the same two scanners as the CI `security` job and the release gate. Trivy and Semgrep run in separate CI jobs and remain optional in the local strict sweep.

For a pre-release consumer check, build and pack the candidate, then run
`npm run verify:consumer -- <tarball> <sbom.cdx.json>` from the checkout.
It audits the dependency graph a clean install resolves, installs without
lifecycle scripts, and runs the packed MCP from a demo index with automatic
sync disabled before writing a CycloneDX SBOM.

On a tag, the shared `ci` job checks that the tag matches `package.json`,
packs the tarball, and runs the consumer check before handing off the artifact.
The GitHub release attaches that tarball and its consumer SBOM. When trusted
publishing is enabled, npm publishes the same tarball with provenance.

After publication, verify the exact version from the public registry before
announcing it: `npm run verify:published -- <version>` (`scripts/verify-published.mjs`,
orchestrated by `src/core/release-verification.ts`). It queries the registry with
bounded retry (eventual propagation is not a broken release), checks the
downloaded tarball against the registry's integrity/shasum, installs it into an
isolated prefix with a fresh cache, then checks the installed CLI version and an
MCP stdio handshake. A failure is reported with the verified GitHub release
tarball (`https://github.com/SureForgeTech/sureforge-cfr/releases/download/v<version>/cfr-free-<version>.tgz`)
as the install fallback; nothing is published or tagged by this check.

## 12. Implementation review round — moved to the delivery log

This section's table is in [`docs/research/delivery-log.md`](research/delivery-log.md), under "12".

## 13. Improvement backlog — moved to the delivery log

This section's backlog table and its dispositions are in
[`docs/research/delivery-log.md`](research/delivery-log.md), under "§13". The
open backlog is [`ROADMAP.md`](../ROADMAP.md).
