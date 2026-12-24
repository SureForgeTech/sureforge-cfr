# First 10 minutes with cfr-free

From “I want to look something up in the Code of Federal Regulations” to “I
have a ranked hit and the provision text behind it” (walking through Title 38
as the example; by default sync indexes every active title — set `CFR_TITLES`
to scope it down).

This is a path, not a reference: the [README](../README.md) stays the canonical
document for options, configuration, the API contract and the MCP tools. The
commands below use the npm route, and each quoted output states its provenance.

## What you will have done

1. [Choose a route](#1-choose-one-route) and get a working `cfr-free` command.
2. [Build the local index](#2-build-the-local-index).
3. [Inspect the index](#3-inspect-the-index) — freshness, drift, row counts.
4. [Search it](#4-search-the-local-index) from the terminal.
5. [Read one provision and cite it](#5-read-the-provision-and-cite-it).

On the npm route, none of these steps needs a compiler, a checkout, an account
or an API key.

## 1. Choose one route

The README documents five routes
([Quickstart](../README.md#quickstart)). They differ in what they require of
your machine:

| What your machine has                                    | Route                                                                | What it costs                                          |
| -------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------ |
| Docker, no Node                                          | [Docker](../README.md#1-docker-nothing-to-install)                   | a container; the index lives in a volume               |
| Node ≥ 22.16 and npm                                     | [npm](../README.md#2-from-npm-no-compiler-no-docker)                 | nothing to compile — the published tarball ships built |
| Node, and you want one pinned release                    | [Release tarball](../README.md#3-from-a-release-tarball-no-compiler) | nothing to compile; the URL pins the version           |
| A compiler, and you want the git tree without a checkout | [GitHub](../README.md#4-from-github-no-publish-step)                 | the first run compiles the project                     |
| You intend to change the code                            | [Source checkout](../README.md#5-from-a-source-checkout)             | `npm ci` and a build                                   |

Three things the README records, kept here so they are not lost along the way:

- **Node ≥ 22.16 is required** by every route but Docker — the index runs on
  the built-in `node:sqlite` module.
- **`npm install -g github:SureForgeTech/sureforge-cfr` does not work.** npm itself
  leaves a command on PATH that does not run (measured; the README has the
  details). Use `npx`, a project-local install, the npm route or Docker.
- **The routes are not all the same version of the tool**: npm gives the
  latest **published** release (`0.2.6`, checked 2026-12-23, which syncs every
  active title by default), the GitHub route compiles the default branch
  (the version in that tree's `package.json`, including multi-title sync,
  search, section reads, and export via `CFR_TITLES`), a checkout runs the
  tree you have, and the Docker image carries whatever its tag was built
  from. A step's output can differ from the examples below when the version
  you run differs from the one quoted here.

**The rest of this guide uses the npm route** (`npx -y cfr-free`), because it
needs neither a compiler nor a checkout:

```bash
npx -y cfr-free version    # prints the latest published release's version
```

If you took another route, every step below still applies — swap `npx -y cfr-free`
for your own command (`cfr-free` after a global npm install, `node dist/cli.js`
in a checkout). Docker is not a drop-in substitution: it publishes its own port,
mounts its own volume and runs every command through `docker run` — see the
README’s [Docker section](../README.md#docker).

## 2. Build the local index

```bash
npx -y cfr-free update
```

This is the step that downloads the corpus: it pulls every active title by
default (or the comma-separated CFR titles 1–50 named in `CFR_TITLES`, such
as `CFR_TITLES=38,32`, to scope it down) from the
[eCFR API](https://www.ecfr.gov/developers/documentation/api/v1) and writes one
SQLite file — `~/.cfr-free/index.sqlite` by default (`CFR_INDEX_PATH` moves
it; see [Configuration](../README.md#configuration)). How long that takes
depends on the title set and your network; scoped to one title it is a
single full-title fetch, and the full-catalog
measurement is tracked on issue #307.

The index remembers a choice of titles: later commands keep to it, with or
without `CFR_TITLES`. `cfr-free update --title N` adds a title, and
`cfr-free update --title all` switches to every title.

For a single title the command writes one line to stdout:

```text
synced <sections> sections + <appendices> appendices (issue date <YYYY-MM-DD>; <what changed>; <duration> ms; corpus hash <sha256>)
```

With several titles, a terminal shows the totals and the titles that changed;
redirected output keeps one such line per title. From 0.2.7 on, if some titles
fail, a terminal names every title that was updated.

That is the whole of stdout, but it is not the whole of the output: progress
goes to stderr. At a terminal it is one line that updates in place; otherwise,
or with `CFR_LOG_LEVEL` set, it is a log (`resolving eCFR issue date`,
`fetching title structure`, `fetching full title XML`, `index rebuilt`), one
JSON object per line. Redirecting stdout leaves the summary on its own.

`update` was called `sync` up to 0.2.5. The old name still works, with a
notice, and is removed in 0.2.8.

Four parts of that line matter. The **issue date** is the eCFR revision your
index holds — every search result, and every citation you take from it, is
from that revision and not from today’s eCFR. The **section and appendix
counts** say how much was indexed, and the **change count** says what the last
sync amended. Between the change count and the duration the line may carry one
more clause, `<n> provisions contain image content not included`: a few
publish their rating tables as eCFR images, and the index marks them instead
of pretending otherwise ([more in the README](../README.md#what-you-get)).

After this step, the local-index reads are offline: from a fresh index,
`search`, the section reads and the index-backed MCP tools answer without the
network.

## 3. Inspect the index

Three surfaces read the local file: the CLI, the HTTP server and the MCP
server. Two mechanisms fetch from the network, and only one of them repeats.
The startup auto-sync is a one-shot check: when `search`, `serve` or `mcp`
starts, it syncs the configured titles (`CFR_TITLES`) that are missing from
the index or stale — and an empty index — once, unless `CFR_AUTO_SYNC=0`.
With `CFR_AUTO_SYNC=0` nothing is fetched; a configured title missing from
the index is then reported by a warning that names it, and the titles that
are indexed keep serving. Only
`CFR_REFRESH_HOURS` arms a periodic timer — and only `serve` and `mcp`
arm it, re-syncing every N hours while they run (default 0 = off, so no
timer at all). `mcp` answers its client without waiting for a download, which
runs in the background; until the index is ready, its tools say how far it is.
The local-index reads — `search`, a section read, the index-backed MCP tools — do not refresh the index in the background by
default: with a fresh index the auto-sync has nothing to do.

A third kind is on demand: the answer comes from eCFR at call time, not from
the index on disk. `serve`'s `/api/v1/diff` and `/api/v1/redline` routes, the
three eCFR-backed MCP tools (`get_section_at`, `diff_issues`, `redline`) and
the CLI commands `diff`, `redline` and `historical` all fetch on every call —
`cfr-free diff` reads the index only to default its `to` date to the index's
issue date. The README's [Requirements](../README.md#requirements) list names
every place the network comes back.

**From the CLI.** `cfr-free search` runs the same local-index search as the
other two surfaces; `cfr-free export` copies the index file. The CLI prints no
status object — for the fields below, ask the server.

**Over HTTP.** Start the server:

```bash
npx -y cfr-free serve
```

When you see the line below, it is serving:

```text
Serving on http://127.0.0.1:8787
```

Leave the server running. Open a second terminal for the remaining commands,
then ask it what it has:

```bash
curl -s http://127.0.0.1:8787/health
```

`status` is the readiness verdict — `ready`, `stale`, `degraded`
(structure drift) or `empty`, computed from the index (see `service.health()`),
not a bare up/down. The index’s own condition is in the other
fields: `issueDate`, `syncedAt`, `sections`, `appendices`, `stale`,
`maxAgeDays`, `parserVersion`, `structureDrift`, `lastChanges` and
`corpusHash` (plus `diskFree`/`diskTotal` where the platform provides them).

Read three of those index fields. `issueDate` names the revision you are
reading. `stale` says the index is older than `CFR_MAX_AGE_DAYS` (default 7
— the [Configuration](../README.md#configuration) table names the knob).
`structureDrift` says the index's rows and the structure it was built from
disagree: it compares the row count the index holds (sections plus
appendices) against the counts the eCFR structure tree gave at the last sync.
The check is local — nothing is fetched — and it is `null` on an index too old
to carry those counts.

**Over MCP.** The `index_status` tool reports the index’s condition and takes
no arguments ([MCP tools](../README.md#mcp-tools)). The `health` tool is a
different thing: a readiness verdict — `ready`, `stale`, `degraded` (structure
drift) or `empty`. The HTTP `/health` endpoint carries the same verdict in
its top-level `status` field, plus the index fields above.

## 4. Search the local index

```bash
npx -y cfr-free search "traumatic brain injury"
```

Each hit prints three things — the citation with its heading, the dated eCFR
URL and a snippet that can run to several lines — and the run ends with a
summary line:

```text
1. 38 C.F.R. § 3.310 — Disabilities that are proximately due to, or aggravated by, service-connected disease or injury. — part 3: Adjudication
   https://www.ecfr.gov/on/2026-10-27/title-38/section-3.310
   …Structural imaging of the brain.
…
182 candidate provision(s); index issue date 2026-10-27
```

Real output, trimmed, verified on 2026-11-01 against a local index whose issue
date was 2026-10-27. The summary line names the index's issue date, then any
terms the hits did not answer (`; terms not answered by these hits: …`), and a
stale index adds a `warning:` line after it. Each hit line includes the
trailing `— part N: <partTitle>` summary (shipped in `0.2.2` and `main`).

Three things to know about it:

- **The URL is dated.** `…/on/2026-10-27/…` is the revision the indexed text
  came from. `/current/` names whatever revision eCFR serves now: the same
  one, while the index is current — or a newer one, once eCFR has moved past
  the issue date above. Cite the dated URL.
- **The first hit is the best text match, not the governing provision.** A
  query that is itself a citation (`38 CFR 3.310`) pins that exact provision
  as hit 1 — the pin outranks the text match. Otherwise the ranking is BM25
  over the index’s FTS5 text, weighted toward citations and headings — a
  lexical score, not a legal one. Read the provision before you rely on it.
- **CLI flags and length limits.** The query must be 3–200 characters (shorter
  or longer queries fail before opening the index with exit 2). `cfr-free search`
  supports `--part`, `--per-page`, `--page`, `--kind`, `--chapter`, `--json`,
  `--demo`, and `--semantic` (plus `--title <N|all>` on `main`), and an unknown
  option is a usage error (exit 2). For programmatic access, use the
  [HTTP API](../README.md#http-api) (`/api/v1/search?q=…&part=4&per_page=…`)
  or the `search_regulations` MCP tool.

## 5. Read the provision and cite it

Take a citation from the hit — `3.310` — and read the text behind it:

```bash
curl -s http://127.0.0.1:8787/api/v1/sections/3.310
```

The response carries the citation, the heading, the hierarchy (`chapter`,
`part`, `subpart`), the `issueDate`, the full text as `markdown` and any
cross-references — and **two** eCFR URLs. `sourceUrl` points at the current
eCFR revision of that citation; `sourceUrlAtIndexDate` points at the revision
your index actually holds. Cite the dated one: it is the text you read. (A
record the index had to part-scope — its citation named different texts in
different parts — carries neither URL, and says why in `sourceUrlGap`
instead: the upstream citation alone cannot say which provision is being
quoted.)

Over MCP, the same read is the `get_section` tool, which accepts `3.310`,
`§ 3.310` or `38 CFR 3.310`.

What you take away is the display form, the issue date and the dated URL —
the same block the web UI’s copy button fills in:

```text
38 C.F.R. § 3.310
Disabilities that are proximately due to, or aggravated by, service-connected disease or injury.
Source: local eCFR copy of 38 CFR 3.310 (local index issue date 2026-10-27) — not the annual CFR edition.
Verify at the indexed revision: https://www.ecfr.gov/on/2026-10-27/title-38/section-3.310
```

`serve` also serves a read-only web UI at <http://127.0.0.1:8787/> — search,
section reads and copy-a-citation over the same JSON API.

## Where to go next

- **Claude or another MCP client**:
  [Use with Claude (MCP)](../README.md#use-with-claude-mcp) — one command,
  `claude mcp add cfr-free -- npx -y cfr-free mcp`.
- **Your own scripts**: the [HTTP API](../README.md#http-api) and its
  [OpenAPI contract](openapi.yaml).
- **Other assistants**: the eleven [MCP tools](../README.md#mcp-tools) — eight
  offline index-backed ones, three that fetch from eCFR per call.
- **Backups**: `cfr-free export ./backup.sqlite` writes a consistent snapshot
  of the index; it refuses to overwrite an existing file (exit 5).
- **Older and newer text**: `cfr-free diff <from> <to>`,
  `cfr-free redline <from> <to> <citation>` and
  `cfr-free historical <at> <citation>`.
- **Tuning**: [Configuration](../README.md#configuration). Everything is an
  environment variable; flags are deliberately avoided.

## When something goes wrong

| What you see                                                 | Exit | What it means                                          | What to do                                        |
| ------------------------------------------------------------ | ---- | ------------------------------------------------------ | ------------------------------------------------- |
| ``index at … is empty — run `cfr-free update` first``        | 3    | no index yet, and auto-sync is off (`CFR_AUTO_SYNC=0`) | run `cfr-free update`, or unset `CFR_AUTO_SYNC`   |
| `unknown option for search: --bogus`                         | 2    | unrecognized CLI option                                | run `cfr-free help` to see supported options      |
| `the search query needs at least 3 characters`               | 2    | the query is too short (checked before opening index)  | use a longer query                                |
| `port 8787 is already in use`                                | 4    | the bind failed                                        | set `CFR_PORT`                                    |
| `refusing to overwrite existing file`                        | 5    | `export` will not clobber                              | remove the file or choose another path            |
| `npm install -g github:…` leaves a command that does not run | —    | npm’s own failure, measured on npm 11.20.0             | use `npx`, a project-local install, npm or Docker |

The CLI prints every failure as `cfr-free: <message>`, and both `0.2.2` and
`0.2.3` validate short queries before opening or syncing the index (exit 2).

The README’s [exit codes](../README.md#exit-codes) table is the full list.

## What this guide does not claim

- **No timings.** Sync fetches every active title by default, so duration
  and transfer size depend on the title scope and your network; scoped to
  Title 38 it is one full-title fetch.
- **No usability testing.** Neither this guide nor the routes it lists were
  tested with people. The README’s
  [smoke checklist](../README.md#verify-the-install-smoke-checklist) ran its
  command sequence against a provisioned checkout (`node dist/cli.js`) and
  measured the install routes separately: a clean global install of the packed
  tarball into a throwaway prefix, the GitHub Release asset route end to end
  in a scratch repository, this repository’s own `v0.2.1` release, a
  project-local `npm install github:deffenda/cfr-free`, and
  `npx -y github:deffenda/cfr-free` with MCP over stdio. It also measured
  the failing route, `npm install -g github:…`. It did not exercise Docker,
  an install from the npm registry, or an install with no npm cache and no
  network beyond the first fetch.
- **The quoted outputs are examples.** The search output came from a real
  run of this repository’s build (2026-11-01, index issue date 2026-10-27)
  and will differ in counts, dates and ranking on your index. The command
  shapes are the contract; the numbers are not.
