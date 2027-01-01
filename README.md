# sureforge-cfr

[![CI](https://github.com/SureForgeTech/sureforge-cfr/actions/workflows/ci.yml/badge.svg)](https://github.com/SureForgeTech/sureforge-cfr/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](https://github.com/SureForgeTech/sureforge-cfr/blob/main/LICENSE)

**Search and read U.S. federal regulations on your own computer.** cfr-free
downloads the Code of Federal Regulations (CFR) from the government's public
[eCFR service](https://www.ecfr.gov/developers/documentation/api/v1) into one
local file. You can then search it from the command line, from an AI assistant
that supports MCP (such as Claude), or over a small HTTP API with a web page.
It needs no account, no API key and no cloud service, and it sends no
telemetry.

The repository is `sureforge-cfr`; the npm package and its command are called
`cfr-free`.

## Try it: a first search in one title

You need [Node.js](https://nodejs.org) 22.16 or newer. These commands use only
Title 4 (government accounts), which is small and downloads in seconds:

```bash
export CFR_TITLES=4                              # keep this set: see below
npx -y cfr-free update                           # download and index Title 4
npx -y cfr-free search "protest timeliness"
npx -y cfr-free get "4 CFR 21.2"                 # read one section
```

The first result is `4 CFR § 21.2 — Time for filing.`, with a dated link to the
official text. Name other titles with commas, for example `CFR_TITLES=4,38`.

**Keep `CFR_TITLES` set in every later command and in your AI app's settings.**
Version 0.2.6 uses all titles without it, and the next search starts downloading
the missing ones. From 0.2.7 on, cfr-free keeps to the titles it holds once one
you chose has downloaded with that version, unless all titles were ever asked
for. An index from 0.2.6 has no saved choice, so after an upgrade run
`npx -y cfr-free update --title 4` once before a plain `update`.

### Using all titles

`npx -y cfr-free update --title all` downloads all 49 active titles. So does a
plain `update` without `CFR_TITLES`, unless the index keeps to titles you chose.
One measured run (version 0.2.6, December 2026) took about 4 minutes and used
1.8 GB of disk; yours depends on your connection. **Do this before you connect
an AI app:** 0.2.6 does not answer the app until the first download has
finished, and the app may give up first.

### A contractor's setup in one step

`cfr-free update --preset contractor` chooses Titles 2, 32 and 48 — the
contractor set — in one step. It is the same choice `CFR_TITLES=2,32,48`
makes, through the same setting, so the index keeps those titles for every
later command exactly as it does for that variable — until every title has
been asked for (see below):

```bash
npx -y cfr-free update --preset contractor   # Titles 2, 32 and 48, remembered until a full sync
npx -y cfr-free search "basic safeguarding of covered contractor information systems"
```

`CFR_TITLES` keeps working unchanged. If both are set and name different
titles the command fails with a message naming both, instead of guessing;
an unknown preset name fails the same way.

The remembered choice ends for good once every title has been asked for:
`update --title all` (or `CFR_TITLES=all`) saves the full catalog, and from
then on later commands without `CFR_TITLES` cover every title again. A preset
run after that only refreshes three titles inside the wider index. Run the
preset before any full-catalog sync, or keep `CFR_TITLES=2,32,48` set in every
later command.

Ask your connected assistant, for example: _"What does FAR 52.204-21
require, and where does it say so?"_ Its answer should quote the
regulation text, cite the section, give the index date, and never state
that a company is compliant — the index says what the regulation says, not
whether any company meets it.

Next: [connect an AI app](#use-with-claude-mcp), or follow
[First 10 minutes](docs/first-ten-minutes.md).

## Limits

- **It is not legal advice**, and eCFR is not the official legal edition of the
  CFR. Check a citation against the official source before you rely on it.
- **Your copy ages.** Each answer shows the date of its text. Titles older than
  7 days (`CFR_MAX_AGE_DAYS`) are refreshed when a command or server starts,
  unless `CFR_AUTO_SYNC=0`, which the Docker Compose setup uses: there you run
  the update yourself. If a refresh fails, the old copy stays in use: search
  results and sections then carry a warning, but citation checks do not.
- **Some tables are pictures.** Where eCFR publishes an image, the text says so
  and the content is missing.
- **It covers the CFR only**: no statutes, court decisions or Federal Register
  notices.
- **The HTTP API has no login.** It listens only on your own computer unless you
  change that.

## What you get

- **Local full-text search** over every synced CFR title (sections and
  appendices across configured titles),
  powered by SQLite FTS5 (BM25-ranked with citation/heading weighting,
  relevance snippets, and the matched terms shown per hit).
- **Honest about images:** a few provisions publish their rating tables as
  eCFR images rather than text. Those provisions carry an explicit
  `[image content not included: <path>]` marker where the graphic belongs,
  so a missing table is never mistaken for complete text. Nothing is
  fetched or transcribed — the service stays fully offline.
- **Read-only web UI** (search, browse, section reads, line-level redlines,
  copy-a-citation) over the same JSON API — rating tables keep their
  structure, statutory authority links appear in the provision reader,
  internal cross-reference links preview on hover or focus, the whole UI is
  reachable from the keyboard (with `/`, `c`, and `j`/`k` shortcuts), a print
  stylesheet supports printing, and a browser-local pinboard exports a
  Markdown research packet.
- **MCP server** with thirteen read-only tools any MCP client can use: ten
  offline index-backed ones (`search_regulations`, `get_section`,
  `get_sections`, `verify_citations`, `browse_title38`, `browse_cfr`,
  `index_status`, `list_parts`, `health`, `compare_snapshots`) plus three
  that fetch the live eCFR versioner on demand (`get_section_at` (one
  provision as it stood at a date), `diff_issues`, `redline`).
- **HTTP JSON API** for scripts and apps: search, single and batch section
  reads, browse the CFR hierarchy, health check, Prometheus metrics.
- **Reading and citation checks:** `cfr-free get` reads one provision
  directly, `cfr-free refs` shows outgoing, cross-title, incoming and
  statutory citation links, `cfr-free cite-check` verifies citations in text
  or a file against the local index, `cfr-free clauses` checks the clause list
  of a solicitation, and `cfr-free doctor` runs offline
  readiness checks for Node, the index and MCP client configuration.
  `get`, `refs` and `cite-check` run the same startup readiness refresh as
  `search` when a configured title is missing or stale; with an already-populated
  index and `CFR_AUTO_SYNC=0` they read the local index without network
  access, and `--demo` reads offline demo data. A failed refresh falls back to
  the existing rows with a warning.
- **Measured retrieval**: a frozen query set and runner score the search
  over citations, abbreviations and plain-language questions — see
  `docs/research/retrieval-baseline-2026-10-20.md`.
- **Freshness tracking**: the index records the eCFR issue date it was built
  from and warns when it goes stale or drifts from the structure tree.
- **One store, several titles**: `CFR_TITLES` names the CFR titles a sync
  covers (all active titles by default, excluding reserved Title 35). Each title's provisions are stored
  under its own authority — a Title 32 sync never touches Title 38's rows — with
  per-title issue dates, structure and corpus receipts. Search (`title=N` or
  `title=all`), section reads (`title=N` or an explicit `<N> CFR …` citation),
  and exports cover every synced title. Search defaults to all indexed titles.
  A bare citation must identify one indexed provision. When two titles share
  a citation, include the title or use a title-qualified result.
- **Backup-friendly**: `cfr-free export <path> [jsonl|md]` writes a consistent
  snapshot of the index you can copy anywhere (sqlite default; `jsonl` and `md`
  for pipeline ingestion; those two formats also accept `--title`, `--part`
  and `--citation` filters, while a sqlite snapshot refuses filters). `cfr-free compare <from> <to>` and the
  `compare_snapshots` MCP tool compare two stored SQLite snapshots offline,
  reporting added, removed and changed provisions with dated source links
  and bounded text-change hunks.
- **Verifiable copies**: `cfr-free verify [snapshot]` checks that a local index
  or a stored snapshot opens cleanly and that the corpus receipt it records
  still describes each stored title's own rows — offline, and without touching
  the file it reads.

## Requirements

- Node.js **≥ 22.16** (uses the built-in `node:sqlite` with FTS5; Node 22.16 is
  the first release whose `node:sqlite` enables it)
- Network access only for `cfr-free update`, `cfr-free diff`,
  `cfr-free redline` and `cfr-free historical` (sync fetches every active title by default — scope it with
  `CFR_TITLES`; the two-date views fetch twice); the startup
  refresh — of an empty index, or of a configured title that is missing
  or stale — by `search`, `get`, `refs`, `cite-check`, `serve` and `mcp`
  (unless `CFR_AUTO_SYNC=0`); the opt-in periodic re-sync in `serve`
  and `mcp` when `CFR_REFRESH_HOURS` is set (default 0 = off);
  `serve`'s `/api/v1/diff` and `/api/v1/redline` routes; and `mcp`'s
  three eCFR-backed tools (`get_section_at`, `diff_issues`, `redline`),
  which fetch from eCFR on demand. Reads from a fresh index never
  touch the network.

## Quickstart

Five ways in, depending on what you have. The first needs nothing but
Docker; the second needs only npm; the third needs only Node and runs
the package straight from a release tarball (no compiler); the fourth
needs npm and a compiler; the fifth needs a checkout.

New here? [First 10 minutes](docs/first-ten-minutes.md) picks one of these
routes and walks it end to end: build the local index, search it, read a
provision and cite it.

### 1. Docker (nothing to install)

No public container image is available yet, so build one from a checkout:

```bash
git clone https://github.com/SureForgeTech/sureforge-cfr.git
cd sureforge-cfr
docker build -t cfr-free:local .
docker run -d --name cfr-free -p 127.0.0.1:8787:8787 -v cfr-data:/data \
  cfr-free:local
```

The first start downloads the regulations before the API answers: every active
title by default, or only those you name with `-e CFR_TITLES=4`. Follow it with
`docker logs -f cfr-free`. The API is then on
<http://127.0.0.1:8787>; the index persists in the `cfr-data` volume. Any
CLI command works the same way, e.g. `docker run --rm -v cfr-data:/data
cfr-free:local update` to refresh, or `… export
/data/backup.sqlite` to snapshot into the volume. Details under
[Docker](#docker) below.

**The API has no authentication.** The command above publishes it on loopback
only, so only this machine can reach it. Publishing it on every interface
takes `-p 8787:8787` instead — and then it needs your own auth in front.

### 2. From npm (no compiler, no Docker)

```bash
npm install -g cfr-free

# or, with no install at all:
npx -y cfr-free version         # prints the installed version
npx -y cfr-free update          # build the local index (every active title by default)
npx -y cfr-free serve           # HTTP API on http://127.0.0.1:8787
```

At a terminal, `cfr-free` on its own downloads the regulations the first time
(a few minutes and about 2 GB of disk space for every title), then shows what to do next. When its input or
output is not a terminal, as when an AI app starts it, it is the MCP server.

`update` is the new name of `sync` from 0.2.6 on; 0.2.5 and earlier only know
`sync`. The old name still works, with a notice, and is removed in 0.2.8.

The published tarball ships the compiled `dist/`, so this route needs
neither a compiler nor a checkout — it is the fastest way in.

### 3. From a release tarball (no compiler)

```bash
npx -y https://github.com/SureForgeTech/sureforge-cfr/releases/download/v0.2.6/cfr-free-0.2.6.tgz version  # -> 0.2.6
npx -y https://github.com/SureForgeTech/sureforge-cfr/releases/download/v0.2.6/cfr-free-0.2.6.tgz serve    # HTTP API on http://127.0.0.1:8787
```

Every GitHub release carries the package tarball at
`releases/download/<tag>/cfr-free-<version>.tgz`; for `v0.2.6` that
tarball holds the same contents the npm registry serves (verified
2026-12-23 by unpacking both and diffing the trees: identical).
`npx` installs the tarball directly from the URL — the `cfr-free`
package itself never comes from the registry, no compiler runs on
first use, and the version in the URL pins the release exactly.
`npx` does still fetch the package's runtime dependencies from npm
(they are not bundled). Verified on the `v0.2.6` release,
2026-12-23: the `version` command above prints `0.2.6` and `serve --demo`
answered `/health` with HTTP 200.
Swap the tag and filename together to pick another release.

### 4. From GitHub (no publish step)

```bash
npx -y github:SureForgeTech/sureforge-cfr version    # prints the compiled version
npx -y github:SureForgeTech/sureforge-cfr serve      # HTTP API on http://127.0.0.1:8787
```

`npx` fetches and compiles the project on first use, so the first run takes
a minute and needs a compiler (npm runs the project's `prepare` script when
it installs from a git URL, and that script runs `tsc`). The Docker route
above needs neither.

To use it as a dependency of your own project:

```bash
npm install github:SureForgeTech/sureforge-cfr
```

> **`npm install -g github:…` does not work.** npm leaves a `cfr-free` command
> that does not run, sometimes without reporting an error. Use `npx`, a
> project-local install, the npm route above or Docker instead.

### 5. From a source checkout

```bash
# requires Node >= 22.16
git clone https://github.com/SureForgeTech/sureforge-cfr.git
cd sureforge-cfr
npm ci                  # install the pinned dependencies
npm run build           # compile to dist/ (the CLI entry point is dist/cli.js)

node dist/cli.js version        # prints the tree's version (verifies the build)
node dist/cli.js update         # build the local index (every active title by default)
node dist/cli.js serve          # HTTP API on http://127.0.0.1:8787
# or
node dist/cli.js mcp            # MCP server on stdio (default command)

node dist/cli.js export ./backup.sqlite   # consistent snapshot of the local index

node dist/cli.js search PTSD               # ranked provisions from the local index

node dist/cli.js diff 2026-01-01 2026-06-01   # provision changes between two issue dates
node dist/cli.js export /tmp/old.sqlite       # store a snapshot before refreshing
node dist/cli.js compare /tmp/old.sqlite ./backup.sqlite  # offline snapshot comparison
node dist/cli.js redline 2026-01-01 2026-06-01 4.125   # line-level redline of one provision
```

`npm link` in the checkout puts `cfr-free` on your PATH, after which the
examples above work verbatim as `cfr-free …`.

### Searching from the command line

`cfr-free search` runs the same search the MCP and HTTP surfaces run, and
takes the same parameters — the flag names mirror the API's query
parameters (`--per-page` is `per_page`, `--kind` is `kind`):

```bash
cfr-free search PTSD                        # the hits, then the grounding summary
cfr-free search --json PTSD                 # the search response verbatim, for a script
cfr-free search --per-page 20 PTSD          # 20 hits per page (1-20; the default is 10)
cfr-free search --page 2 --per-page 20 PTSD # the second page
cfr-free search --part 4 --chapter I PTSD   # narrowed to one part and chapter
cfr-free search --kind appendix PTSD        # sections (the default) or appendices
cfr-free search --title 32 PTSD             # restrict the search to Title 32
cfr-free search --title all PTSD            # every stored title, each hit labeled
cfr-free search --title 48 cmmc             # contractor shorthand: "cmmc" also finds the spelled-out phrase
```

The flags are query parameters, not configuration: everything that
_configures_ the service stays an environment variable, so an MCP client
config stays uniform.

`--title` takes a CFR title number or `all`: the search runs in that
title, and every hit says which title it belongs to (`--title all` searches
every stored title, the default).

In the titles below, the contractor abbreviations `cui`, `cmmc`, `sprs` and
`fci` also match the phrase they stand for — so a Title 48 search for
`cmmc` finds the sections that write "cybersecurity maturity model
certification" in full. The abbreviation itself keeps matching. The
expansion belongs to the titles that own it (`cui` in Titles 2, 32 and 48;
the other three in Titles 32 and 48), so `--title 38` and `--title all`
search the word as written.

`cfr-free update` writes the index at `~/.cfr-free/index.sqlite`. To try it
against a throwaway index instead of your own, point `CFR_INDEX_PATH`
somewhere else:

```bash
CFR_INDEX_PATH=/tmp/cfr-smoke.sqlite node dist/cli.js update   # then delete the file
```

### Reading, checking and diagnosing from the command line

`cfr-free get` reads one indexed provision directly from the terminal.
`get`, `refs` and `cite-check` run the same startup readiness refresh as
`search` when configured titles are missing or stale unless
`CFR_AUTO_SYNC=0`; `--demo` reads offline demo data instead of the local
index. `--format text|json` changes the output from the default Markdown,
`--refs` and `--cited-by` add the citation context, and `--title N`
disambiguates a citation held by more than one title:

```bash
cfr-free get "38 CFR 4.125"
cfr-free get 4.125 --format json --refs --cited-by
cfr-free get 70.1 --title 32 --format text
```

Contractors write acquisitions clauses by the name of their regulation, and
`get` reads them in that form: the FAR is Title 48 parts 1-99, the DFARS
parts 200-299. A name that disagrees with the part it carries
(`FAR 252.204-7012`) is reported with the reason, never silently corrected.
Search reads them too, on the web page, the HTTP API and MCP as well as here,
and `FAR Part 15` lists that whole part in order. `historical` and `redline`
take section names such as `FAR 52.204-21`. A clause number may carry a chain of
paragraph designators (`FAR 52.204-21(b)(1)`, `48 CFR 52.204-21(b)(1)`); the
chain names the paragraph, and every reader takes it off. A citation the CFR
publishes under an identifier that ends in a parenthesis is read as that
identifier first: `48 CFR 312.202(d)` is a section of its own, and every
reader — the read, the search, `historical`, `redline` — finds it exactly.
Other agency
supplements (`GSAR 552.212-4`) are not read by name; the answer gives the
Title 48 number to use instead.

```bash
cfr-free get "FAR 52.204-21"
cfr-free get "DFARS clause 252.204-7012"
cfr-free search "FAR Part 15"
```

`cfr-free refs` reshapes the same provision into its citation graph —
outgoing same-title and cross-title references, incoming `citedBy`,
Structural Citation Support counts and statutory authority links — with
`--json` for scripts:

```bash
cfr-free refs "38 CFR 4.130"
cfr-free refs "32 CFR 70.1" --json
```

`cfr-free cite-check` verifies explicit (`N CFR X.Y`), bare (`§ X.Y`) and FAR/DFARS-named (`FAR 52.204-21`)
citations in a file or `--text` (provide exactly one) against the local index (the name is read in capitals; a
plain word after a number is prose unless that number follows a list separator, has a hyphen, or has at least
three digits after the dot). A clause list after a FAR or DFARS name reaches past each item's title to the next
hyphenated number that starts a line or follows a list separator, within 200 characters, and ends at the
closing parenthesis that encloses its name, the next FAR or DFARS name (short or spelled out), a CFR
citation, or a number outside that regulation's parts. A line that holds only the name, optionally
followed by up to three of the words required, clause(s) and provision(s) and by a colon, heads a list:
the number that opens the next line, after an optional bullet or an enumerator such as 1., is its first
item when it has a hyphen and is in that regulation's parts. Each citation is reported as verified,
missing, in an unindexed title, ambiguous, or mismatched; text over 200 000 characters is refused, and
extraction stops at 100 unique citations with `truncated: true` in the report. The CLI exits 1 when any
citation is missing, ambiguous or mismatched:

```bash
cfr-free cite-check notes.md
cfr-free cite-check --text "See 38 CFR 4.130 and 28 CFR 16.3."
cfr-free cite-check notes.md --json --title 38
```

`cfr-free clauses` reads the FAR, DFARS and other agency clauses listed in a solicitation and checks each one
against Title 48 in the local index:

```bash
cfr-free clauses section-i.txt
cfr-free clauses clause-list.csv --format csv > checked.csv
cfr-free clauses clause-list.md --format json
```

The file is read on your computer and goes nowhere: the command makes no network request, not even to refresh
an old index. It reads plain text, Markdown and CSV. PDF and Word files are not supported, so save the list as
text first. For each clause you get the clause number, the line it was read from word for word, the
listed title and date, the indexed heading and the date printed in the indexed clause, any alternate named,
a link, and one status. The tool prefers to ask a person: it says `same_as_index` only when the whole line
says so.

**Nothing is ever removed from a line.** A line is split into its parts by fixed patterns, written out as
literals, and the parts are then compared with the index as plain text. Every row shows the complete
original line or row, whatever its status. There is no list of harmless words.

There are five statuses, one plain status for every row:

- `same_as_index`: the number, the title and the date are the ones the index holds.
- `date differs`: the number and the title are the index's, and the date is another well-formed date. The
  row shows both dates. **A different date is something to check, not an error in the solicitation** —
  older dates and deviations can be intentional.
- `title differs`: the number is in the index and the date is well formed, and the title is other text.
  The row shows the complete title text as written and the index's title; when the date differs as well,
  the note says both.
- `not found`: the number is not in the index. The row shows the complete line.
- `needs a person to look`: everything else, with the note saying why.

The report says at the top, once, what it compares: numbers, titles and dates, and it does not say whether
a clause applies to you, or whether the document changes it.

Two layouts can be read, and only these:

- a **clause line**: the whole line must be, from the first character to the last: optional spaces;
  optionally ONE list mark (`-`, `*`, or digits with `.` or `)`); optionally `FAR` or `DFARS` when it
  fits the number; the number; spaces; the title; spaces; the date in brackets; optional spaces. The
  part of the number may run to four digits, so a supplement of the FAR is read too (`5352.204-9000`). The title
  is compared with the index's title as plain strings — the letter case and the runs of spaces do not
  matter, and one optional final full stop is allowed — and the date as a month and a year. A line with
  more than one clause number goes to a person.
- a **table row**: only with a header row whose column names are all from a short written list — number,
  title, date and their close spellings — and the header must name all three. Each cell must hold its own
  kind and nothing else: the number cell the number, the title cell a title, the date cell a date, in
  brackets or out of them. Any other column, an extra cell, a missing header, or a cell that holds
  anything else sends every row of that table to a person. A header belongs to one table: a blank line, a
  line that is not a table row, or another header line ends a Markdown table, and the table that follows
  needs a header of its own. A CSV file is the same: a header line further down it is the header of the
  table that follows it. A header that names the same column twice — two titles, two dates, two numbers —
  sends every row of that table to a person. A row is compared only when every cell of it was compared: a
  cell the reader did not compare sends the row to a person.

An alternate (`Alternate I (NOV 2021)`) in a line, or in the line behind it, makes that line a line for a
person, with the note that an alternate is named: the listed date may be the alternate's date, and not the
clause's.

**The date the index prints comes from the clause's own title line, and from nowhere else.** The title
line is the line whose text before the bracket is the heading of the section, whatever its letter case,
its runs of spaces and its final full stop. A body paragraph that ends in a date, or the line of an
alternate, is not the title line: it prints no date, and the clause goes to a person. So does a clause
whose section prints two title lines with different dates: the index cannot say which one is the
clause's.

A quoted cell of a CSV file ends at its closing quote: a separator, the end of the record or the end of
the file must follow it. Text behind it makes the row a row for a person, and the row keeps its text
word for word. The separator of a CSV file is the one the first line uses outside the quoted cells: a
mark inside a quoted cell is part of the cell, and not a separator.

There is no fuzzy reading: an address is not taken out of a line, HTML is not handled, no words are joined
and no look-alike character is read. A line that holds any of these goes to a person, with the line quoted.

Anything else is `needs a person to look`, and the note says why: a line that does not hold the
number, the title and the date in one piece, a table column the reader does not know, a cell that holds more
than the number, the title or the date (a word beside the number, `by reference`, `(End of clause)`, a
statute, `Alt I`), a number that cannot be read (`52.2O4-21`, `53.204-21`), a line that names an
alternate, or more than one clause on one line.

Every non-empty line of the input is in the output, word for word. The JSON and the CSV report hold
every one of them: a line that holds no clause is in `linesNotRead`, with its line number, and nothing is
cut short. The table is read on a terminal, so it shows the first 100 of those lines and then says how
many it did not show, and that `--format csv` and `--format json` show every one of them. The reader
does not bind a sentence above or below a clause to that clause: a sentence such as `Clauses overridden by
this solicitation:` is shown among the lines that were not read, so nothing is hidden, and
`docs/SPEC.md` §3 writes the rules down in full.

In the CSV report a cell that begins with `-`, `=`, `+` or `@` gets a leading apostrophe, so that a
spreadsheet does not run it as a formula. The JSON report is exact: nothing is added to the text of a
line.

Text that comes from the list file is shown in the table with its control characters made visible
(`\x1b`, `\r`, `\u202e`), so that a list cannot write on the terminal. The name of the file and the
error texts that name it are shown the same way, and so is the heading the index holds. The JSON report
escapes them, and the CSV report writes the text as the file holds it.

Every report carries the index date, and the JSON and the CSV report never cut a list short (a file
over 5 MB is refused); the table shows the first 100 lines that were not read and says how many it did not
show. The exit code is 0 whatever the statuses are, 2 when the file cannot be read or lists no clause, and
3 when Title 48 is not indexed.

`cfr-free doctor` runs offline readiness checks — Node.js version (at least
22.16), index open/integrity, index file permissions, and MCP client
configuration — and exits 1 when a check reports an error:

```bash
cfr-free doctor
cfr-free doctor --json
```

### Verifying an index or a snapshot

`cfr-free verify` answers two questions about a local file: is it usable, and
does the corpus receipt recorded for each verified title still describe its
own rows? With no `--title` (or with `--title all`) it verifies every stored
title, printing one block per title; `--title N` verifies one title.
Verification runs offline and leaves the main database file and its
permissions intact. The configured index is read with SQLite's WAL protocol
while sync or serve is running. SQLite can update shared memory in the
existing `-shm` file and can create missing `-wal` and `-shm` sidecars if the
directory is writable. A positional snapshot must be a standalone file
without journal sidecars and is opened immutably.

```bash
cfr-free verify                     # the index at CFR_INDEX_PATH
cfr-free verify ./backup.sqlite     # a stored snapshot instead
cfr-free verify --title 38          # one stored title
```

```
verified /home/you/.cfr-free/index.sqlite
  schema: ok (quick_check passed)
  provisions: 2953 sections + 17 appendices (Title 38)
  issue date: 2026-10-16
  corpus receipt: match — the recorded hash equals the receipt recomputed from the current Title 38 rows
  note: a receipt over this index that detects ACCIDENTAL corruption of the local copy — not a signature, and no claim about the upstream text
```

The receipt is the SHA-256 digest of a title's per-provision content hashes.
Verify reads `title.<N>.corpus_hash` first and falls back to the legacy
`corpus_hash` key for Title 38. Comparing the recorded and recomputed
digests can detect changes such as a truncated or edited row. If the receipt
is **absent**, the file is readable and usable, but the report cannot
establish whether its rows are the ones a sync wrote.

| Situation                                                | Exit | Meaning                                                                            |
| -------------------------------------------------------- | ---- | ---------------------------------------------------------------------------------- |
| The file opens, its schema is intact                     | `0`  | The index is usable — including an absent receipt, which the report states plainly |
| The recorded receipt does not match the rows             | `1`  | The file is readable but is not the copy its receipt describes                     |
| The path is missing, unreadable, or not a cfr-free index | `2`  | Nothing was verified — the path is the reader's mistake, not a defect in the file  |

No new exit code is introduced: `verify` reuses the tool's existing contract
(`2` for a usage error, `1` for a failure).

### Vibe UI snippets

`cfr-free vibe ui` provides copy-paste React and HTML/Tailwind components.
The search bar is CFR-wide; its clinical shortcuts and semantic mapping are
Title 38 / VA-specific. The rating card and combined-ratings evaluator are
also Title 38 / VA-specific. The citation badge is title-aware: supply the
title, citation, and `sourceUrl` from a search result; it does not invent a
Title 38 fallback link.

### Docker

```bash
docker run -d --name cfr-free -p 127.0.0.1:8787:8787 -v cfr-data:/data \
  cfr-free:local
```

**The API has no authentication.** The command above publishes it on loopback
only, so only this machine can reach it. Publishing it on every interface
takes `-p 8787:8787` instead — and then it needs a reverse proxy with auth in
front of it.

The container syncs on first start (every active title by default — scope it
with `CFR_TITLES`), then serves
the HTTP API; the index persists in the `cfr-data` volume mounted at `/data`.
Any CLI command works the same way, e.g.
`docker run --rm -v cfr-data:/data cfr-free:local update` to
refresh, or `… export /data/backup.sqlite` to snapshot into the volume.

The image runs as a non-root user and binds `0.0.0.0` inside the container with the remote opt-in already set. That part is a container-networking requirement, not an exposure decision: a process bound to the container's own `127.0.0.1` cannot be reached through a published port, so the **published port is the exposure gate** — and the documented default publishes on loopback. Outside Docker the CLI still defaults to `127.0.0.1` with `CFR_ALLOW_REMOTE=1` required. When you do expose it, a per-peer token-bucket rate limit (60-burst, 10 tokens/s) turns on automatically. The budget is spent by cost, not by request: a read of the local index costs one token, and a route that pulls the whole upstream document from eCFR costs ten.

Behind a TLS-terminating proxy, add `Strict-Transport-Security` there rather than in the app: the header is a promise about the public hostname, and the app does not know it. The app answers with `Referrer-Policy: no-referrer` on every route, so a link out of a response cannot carry the URL you were reading to the next site. The release workflow is set up to publish images to GHCR on `v*` tags with build-provenance attestations; no public image is available under `ghcr.io/sureforgetech` yet.

Compose is the one-command deployment, and it binds loopback too:
`docker compose up -d --build` serves the API on `127.0.0.1:8787` with a
named volume, healthcheck, and sync left explicit
(`docker compose run --rm cfr-free update`) so starts never trigger a surprise
download.

### Use with Claude (MCP)

Add to your MCP client config (e.g. `claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "cfr-free": {
      "command": "npx",
      "args": ["-y", "cfr-free", "mcp"]
    }
  }
}
```

Using Claude Code? The same server registers in one command (verified
2026-10-29):

```bash
claude mcp add cfr-free -- npx -y cfr-free mcp
```

That writes the local scope — this project only, the default;
`claude mcp add -s user cfr-free -- npx -y cfr-free mcp` registers it for
every project instead.

All of these forms run `npx -y cfr-free mcp` under the hood: nothing
installed, no path to edit, and the published tarball ships compiled —
no compiler runs on first use. The JSON config also works from the git URL
(`"args": ["-y", "github:SureForgeTech/sureforge-cfr", "mcp"]`), which `npx` fetches
and compiles on first use (verified end to end: the `list_parts` tool
answers over stdio). If you built it from a checkout, use the absolute
path to the built CLI, because MCP clients do not inherit your shell's
`PATH`:

```json
{
  "mcpServers": {
    "cfr-free": {
      "command": "/absolute/path/to/cfr-free/dist/cli.js",
      "args": ["mcp"]
    }
  }
}
```

Run `npx -y cfr-free update` once before you connect the app, so the first
download is already done. If you chose titles, give the app the same choice: add
`"env": { "CFR_TITLES": "4" }` next to `args`, or for Claude Code run
`claude mcp add cfr-free -e CFR_TITLES=4 -- npx -y cfr-free mcp`.

Then ask about a title you downloaded. With Title 4: _"What does 4 CFR 21.2 say
about the time for filing a protest?"_ With Title 38: _"What does 38 CFR 4.125
say about diagnosing mental disorders?"_

### Install into an editor (`mcp install`)

`cfr-free mcp install` writes the entry into the client's own config file,
merging with whatever is already there and refusing (exit 5) a file it
cannot parse:

```bash
cfr-free mcp install --client vscode     # just the project's .vscode/mcp.json
cfr-free mcp install --client all        # cursor, claude, windsurf, vscode
```

The tested configuration path for VS Code is the editor-managed
**`.vscode/mcp.json`** in the project root. It takes a top-level `servers`
with a `type` on each entry — not the `mcpServers` shape the other clients
read:

```json
{
  "servers": {
    "cfr-free": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "cfr-free@latest", "mcp"]
    }
  }
}
```

Cursor (`.cursor/mcp.json`), Claude Desktop and Windsurf keep the
`mcpServers` shape shown in _Use with Claude (MCP)_ above, with no `type`
on the entry.

What the tests cover: `test/mcp-install.test.ts` asserts the exact shape
each of these paths is written with — a fresh file, a merge into an
existing one (foreign entries and any other top-level keys survive), and
the refusals. These are fixture checks against the written bytes. What they
do not cover: loading the result in a running editor — no VS Code or other
MCP client is launched by the suite, so the file format is asserted from
the written JSON only, not validated live in an editor.

### MCP tools

| Tool                 | Arguments                                                                               | Returns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search_regulations` | `query`, `page?`, `per_page?`, `part?`, `kind?`, `chapter?`, `title?`                   | Ranked hits: citation (+ `38 C.F.R. §` display form, ecfr.gov link), heading, snippet, score, matches — with exact-citation pinning, `"quoted phrase"` search, Title 38 claims-acronym expansion (PTSD, SMC), and the contractor abbreviations (`cui`, `cmmc`, `sprs`, `fci`) in the titles that own them (Titles 2, 32 and 48 for `cui`, Titles 32 and 48 for the other three). Each response also carries `matchedTerms`/`unmatchedTerms`: the query's content words the returned hits did and did not answer. `title` selects the CFR title (the default is `all`, which searches every stored title), and every hit carries the title it belongs to |
| `get_section`        | `citation` (e.g. `38 CFR 4.125`), `title?`                                              | Full section text as markdown + ecfr.gov link + same-title `references[]` and explicit cross-title `crossReferences[]` with availability flags, `citedBy[]`, `citationSupport` diagnostics, `statutoryAuthority[]` (U.S. Code authority notes with scope and OLRC links where supported), and `truncated` when the 100 000-character body cap cut the text. `title` names the CFR title to read within. With no title in the request or citation text, a unique match is returned across the index. Ambiguous citations require a title.                                                                                                                |
| `get_sections`       | `citations` (1–20), `title?`                                                            | Offline batch lookup of up to 20 citations in one round-trip: deduplicated in request order, with `requested`/`found`/`missing` counts and per-item `results[]` where each `{query, ...}` entry is either `{query, ok: true, section}` with the full provision or `{query, ok: false, error}` with that item's error, so one miss does not fail the batch                                                                                                                                                                                                                                                                                               |
| `verify_citations`   | `text` (up to 200 000 characters), `default_title?`                                     | Offline scan of explicit `N CFR X.Y`, bare `§ X.Y` and FAR/DFARS-named citations (names in capitals; a plain word after a number is prose unless it follows a list separator, has a hyphen, or 3+ digits after the dot): `summary` counts plus `citations[]` with each raw citation, title, citation, status (`verified`/`missing`/`unindexed_title`/`ambiguous`/`mismatch`), for verified entries the heading, issue date and eCFR URLs; `mismatch` carries the `reason`; `summary.truncated` is true past 100 unique citations                                                                                                                        |
| `browse_title38`     | `chapter?`, `part?`, `subpart?`, `subject_group?`, `title?`, `subtitle?`, `subchapter?` | Children of the requested hierarchy level in Title 38 unless `title` overrides (a `subject_group` holds the sections of one regulatory subject)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `browse_cfr`         | `title?`, `subtitle?`, `subchapter?`, `chapter?`, `part?`, `subpart?`, `subject_group?` | Children of the requested hierarchy level in the named title (required unless exactly one title is indexed)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `index_status`       | —                                                                                       | Issue date, last sync, row counts, staleness, drift flag, corpus receipt hash, and what the last sync amended/added/removed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `list_parts`         | `title?`                                                                                | Parts in the index with titles and section/appendix counts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `health`             | —                                                                                       | One-call readiness verdict: `ready`, `stale`, `degraded` (structure drift), or `empty`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `compare_snapshots`  | `from_snapshot`, `to_snapshot`, `part?`, `title?`                                       | Offline comparison of two stored index snapshots: added/removed/changed provisions with both recorded issue dates, hierarchy, dated ecfr.gov permalinks, image-content flags and bounded text-change hunks                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `get_section_at`     | `at_date` (YYYY-MM-DD), `citation`, `title?`                                            | One provision as it stood at a date: the eCFR revision in force then, fetched from eCFR on demand (no local index; a short-lived in-memory memo may reuse a document fetched moments ago; this tool's point-in-time floor is 2017-01-01; eCFR's archive coverage varies by title)                                                                                                                                                                                                                                                                                                                                                                       |
| `diff_issues`        | `from_date`, `to_date`, `title?`                                                        | Provision-level diff between two eCFR issue dates: changed/added/removed citations (capped, with a truncation flag)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `redline`            | `from_date`, `to_date`, `citation`, `title?`                                            | Line-level redline of one provision between two eCFR issue dates: status, both sides' text, and per-line hunks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

All tools are **read-only**; the ten index tools query only the local index
and never hit the network (`compare_snapshots` reads two stored SQLite
snapshots and never contacts eCFR), while `get_section_at`, `diff_issues` and
`redline` fetch from eCFR on demand (a point-in-time revision, or two issue
dates' full-title XML); a fetched document is reused for up to five minutes by
the process that fetched it (at most four documents are kept), and concurrent
readers of the same date share one upstream fetch. When eCFR does not
answer, those three say so instead of failing with a generic error, and the
HTTP API answers `504 upstream_unreachable`. That normally takes under 25
seconds, but only four documents are fetched at a time, so a request that has
to wait its turn on a busy server takes longer; a dated read that joins a
download already under way waits for that download, not for its own 15
seconds. Search and section
responses carry a freshness envelope (`indexStale` + a `notice` when the local
index has aged out) so a client can never unknowingly quote a lapsed version.

FAR and DFARS results (48 CFR chapters 1 and 2) also carry a
`codifiedTextNotice`, on the command line and the web page too: the text is the
codified CFR version, an agency deviation may apply, and the solicitation and
the contracting officer control. It links to the official deviation page and
gives the date that page was last checked. The deviation text itself is not
included.

Beyond tools, the server exposes four MCP **resource** entries that clients
can read directly — `cfr://index/status` (freshness JSON: issue date, last
sync, row counts, staleness, drift, corpus receipt hash), `cfr://title38/parts`
(Title 38 parts with titles and counts), `cfr://title38/definitions` (§ 3.1
master definitions section detail), and the `cfr://title/{title}/parts`
resource template — plus two **prompts**: `cfr_research` (`topic`, `part?`,
`title?`), which walks a model through the search → read → cite workflow.
Omit `title` to search all indexed titles; set it to a CFR title number from
1–50 to scope the prompt and instruct the model to pass that title to search
and section reads. `cfr_claim_evaluation` (`issue`, `part?`, `citation?`),
which encodes the Title 38 adjudicator workflow: readiness gate → locate
criteria → quote verbatim → follow cross-references → paste-ready citations
with source URLs.

### HTTP API

| Method         | Path                         | Query params                                                                   |
| -------------- | ---------------------------- | ------------------------------------------------------------------------------ |
| `GET` / `HEAD` | `/health`                    | —                                                                              |
| `GET` / `HEAD` | `/metrics`                   | — (Prometheus text format)                                                     |
| `GET` / `HEAD` | `/api/v1/search`             | `q` (required), `page`, `per_page`, `part`, `kind`, `chapter`, `title`         |
| `GET` / `HEAD` | `/api/v1/sections/:citation` | — (URL-encode citations with spaces), `title`                                  |
| `GET` / `HEAD` | `/api/v1/sections/batch`     | `citations` (required, comma-separated 1–20), `title`                          |
| `GET` / `HEAD` | `/api/v1/browse`             | `title`, `subtitle`, `subchapter`, `chapter`, `part`, `subpart`, `subjgrp`     |
| `GET` / `HEAD` | `/api/v1/diff`               | `from`, `to` (both required), `title` (fetches from eCFR on demand)            |
| `GET` / `HEAD` | `/api/v1/redline`            | `from`, `to`, `citation` (all required), `title` (fetches from eCFR on demand) |

Search defaults to all indexed titles. Use `title=N` to narrow the query.
Each hit includes its title. A bare section citation resolves only when it
has one indexed match. When several titles hold that citation, include the
title in the request or citation text. Browse and date comparisons need a
title when the index or citation cannot identify one, while browse needs one
unless exactly one title is indexed.

`/api/v1/sections/batch` returns up to 20 provisions in one round-trip: the
response carries `requested`, `found` and `missing` counts plus `results[]`
in request order (deduplicated), where each `{query, ...}` item is either
`{query, ok: true, section}` with the full section detail or `{query, ok:
false, error}` with its own error so one miss does not fail the batch.

`/health` and `/metrics` additionally expose `diskFree`/`diskTotal` and the
`cfr_free_disk_free_bytes`/`cfr_free_disk_total_bytes` gauges when the platform
provides `fs.statfs` (as of boot or last refresh round); omitted otherwise.

The four index-backed reads (`/api/v1/search`, `/api/v1/sections/:citation`,
`/api/v1/sections/batch`, `/api/v1/browse`) send a strong `ETag` over the
response payload. Resend it as `If-None-Match` and the server answers
`304 Not Modified` with no body when the text has not changed, so a client
can confirm the provision it quotes without downloading it again:

```bash
etag=$(curl -sD - -o /dev/null 'http://127.0.0.1:8787/api/v1/sections/4.125' \
  | awk 'tolower($1) == "etag:" { print $2 }' | tr -d '\r')
curl -s -o /dev/null -w '%{http_code}\n' -H "If-None-Match: $etag" \
  'http://127.0.0.1:8787/api/v1/sections/4.125'   # 304
```

`/health`, `/metrics` and the two eCFR-fetching routes (`/api/v1/diff`,
`/api/v1/redline`) carry no validator, and an error response is never a 304.

```bash
curl 'http://127.0.0.1:8787/api/v1/search?q=traumatic%20brain%20injury&part=4'
curl 'http://127.0.0.1:8787/api/v1/sections/4.125'
curl 'http://127.0.0.1:8787/api/v1/sections/batch?citations=4.125,4.130'
curl 'http://127.0.0.1:8787/api/v1/browse?chapter=I&part=17'
curl 'http://127.0.0.1:8787/metrics'
```

The full request/response contract (schemas, error envelopes) is documented in
[`docs/openapi.yaml`](https://github.com/SureForgeTech/sureforge-cfr/blob/main/docs/openapi.yaml) (OpenAPI 3.1).

The API is intentionally minimal: **GET-only, no request bodies, no
templating**, bound to `127.0.0.1` by default. The deliberate non-JSON
responses are `/metrics` (Prometheus exposition text for scrapers) and the
static web UI assets. There is **no authentication** — if you bind it to a
non-loopback address you must put it behind your own reverse proxy/auth
(`CFR_ALLOW_REMOTE=1` is required to allow that, as an explicit opt-in).

The serve root `/` also serves a **read-only web UI** (search + section
reader with chapter/part browse + a redline view, over the same JSON API,
hash-routed), including statutory authority links, hover/focus previews of
cross-references, keyboard shortcuts, a print stylesheet, and a
browser-local pinboard that exports a Markdown research packet — no auth,
loopback bind by default like the rest of the surface.

The XML parser escapes inline links, reference links, images, raw HTML and
angle-bracket autolinks in the Markdown body. Bare URLs are preserved.

## Configuration

All configuration is environment variables (flags are deliberately avoided so
MCP client configs stay uniform):

| Variable              | Default                    | Meaning                                                                                                                                                            |
| --------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `CFR_INDEX_PATH`      | `~/.cfr-free/index.sqlite` | SQLite index location                                                                                                                                              |
| `CFR_TITLES`          | titles chosen, else `all`  | CFR titles to sync (comma-separated, 1–50); each is stored under its own authority. `cfr-free update --preset contractor` names 2, 32 and 48 from the command line |
| `CFR_MAX_AGE_DAYS`    | `7`                        | Index older than this is reported stale                                                                                                                            |
| `CFR_AUTO_SYNC`       | `1`                        | Sync at startup when the index is empty, stale or missing a configured title                                                                                       |
| `CFR_REFRESH_HOURS`   | `0`                        | Hours between background refreshes while serving (0 = off)                                                                                                         |
| `CFR_HOST`            | `127.0.0.1`                | HTTP bind address                                                                                                                                                  |
| `CFR_PORT`            | `8787`                     | HTTP bind port                                                                                                                                                     |
| `CFR_ALLOW_REMOTE`    | unset                      | Set `1` to permit non-loopback binds                                                                                                                               |
| `CFR_ALLOWED_HOSTS`   | unset                      | Host names the server answers to besides loopback (a proxy); setting it also guards a remote bind                                                                  |
| `CFR_TRUSTED_PROXIES` | unset                      | Comma-separated proxy IPs trusted to forward client addresses for rate limiting                                                                                    |
| `CFR_LOG_LEVEL`       | `info`                     | `debug` \| `info` \| `warn` \| `error`                                                                                                                             |

Logs go to **stderr** only — stdout is reserved for MCP's JSON-RPC protocol.
They are structured JSON lines, except when stderr is a terminal and
`CFR_LOG_LEVEL` is not set: then a person is reading, and they become a
progress line plus plain-text warnings and errors. Set `CFR_LOG_LEVEL=info` to
see the JSON lines at a terminal.

### Exit codes

| Code | Meaning                                                                                                                                           |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | Success                                                                                                                                           |
| `1`  | Generic error (sync failure, corrupt index, …)                                                                                                    |
| `2`  | Usage or configuration error                                                                                                                      |
| `3`  | Index unavailable (empty, and auto-sync disabled)                                                                                                 |
| `4`  | HTTP port could not be bound (in use or permission denied)                                                                                        |
| `5`  | Refused to overwrite a file it would destroy: an existing export target, or an MCP client config it cannot parse (remove it or pick another path) |

Scripts can branch on these — e.g. retry later on `3`, pick another port
on `4`. `cfr-free verify` adds one meaning to `1`: the file opened, but the
corpus receipt it records does not match its own rows.

## Development

See [CONTRIBUTING.md](https://github.com/SureForgeTech/sureforge-cfr/blob/main/CONTRIBUTING.md)
for setup, releases and reviews.

```bash
npm ci
npm run ci           # format:check + lint + workflow lint + typecheck + tests + build + audit
npm run test:coverage
npm run scan         # gitleaks + osv-scanner + trivy + semgrep (skips missing tools)
```

## Architecture

```
eCFR API ──sync──▶ SQLite (sections + FTS5 + structure meta)
                     ▲                 ▲
                     │                 │
              MCP tools (stdio)   HTTP API (node:http)
```

- `src/core/` — eCFR client, XML parser, FTS5 store, sync, service facade
- `src/mcp/` — MCP server and tool registrations
- `src/titan/` — HTTP JSON API
- `src/commands/` — one entrypoint per subcommand: `mcp`, `mcp install`,
  `update`, `diff`, `compare`, `redline`, `historical`, `search`, `get`,
  `refs`, `cite-check`, `clauses`, `doctor`, `serve`, `export`, `verify`,
  and the `vibe` tooling (`help` and `version` dispatch from `src/cli.ts`)
- `docs/SPEC.md` — the design authority

Sync is atomic: the title's slice of the index is replaced inside one
`BEGIN IMMEDIATE` transaction under WAL, so concurrent readers never see a
partial build, and an interrupted sync simply rolls back.

## Data source & attribution

Regulatory content comes from the **eCFR API** operated by the Office of the
Federal Register and the Government Publishing Office. eCFR content is in the
public domain (17 U.S.C. § 105). cfr-free is an independent project and is
**not** endorsed by or affiliated with the VA, the OFR, or GPO. This tool is
not legal advice; verify citations against the official eCFR.

## Security

See [SECURITY.md](https://github.com/SureForgeTech/sureforge-cfr/blob/main/SECURITY.md) for reporting vulnerabilities and the security
posture summary. In short: three direct runtime dependencies (the MCP SDK, an
XML parser and a schema validator), XML parser hardening (no
DOCTYPE, bounded depth/size), FTS query sanitization (no SQL injection
surface), and loopback-only networking by default.

## Feedback

Wrong citation, surprising search result, trouble installing, a question or an
idea: [open an issue](https://github.com/SureForgeTech/sureforge-cfr/issues).

## License

[Apache-2.0](https://github.com/SureForgeTech/sureforge-cfr/blob/main/LICENSE). Releases up to and including v0.2.1 were published under the MIT License.
