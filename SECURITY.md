# Security

## Supported versions

Only the latest release on `main` receives security fixes.

## Reporting a vulnerability

Please report suspected vulnerabilities via
[GitHub private vulnerability reporting](https://github.com/SureForgeTech/sureforge-cfr/security/advisories/new)
(preferred — keeps the report private until a fix ships). If that form is
unavailable, contact the maintainer through GitHub directly. Do not open a
public issue for security-sensitive reports. You can expect an acknowledgment
within a few days.

## Security posture

Design choices that keep the attack surface small:

- **Read-only by construction.** All MCP tools and HTTP routes are `GET`
  over the local index. There are no write paths exposed at runtime; the only
  writer is the `update` command, which fetches from a fixed first-party URL.
- **No SSRF surface.** The eCFR base URL is hard-coded; request URLs are
  built only from validated parts: `YYYY-MM-DD` dates, title numbers 1–50 and,
  for one historical section, its citation.
- **No SQL injection surface.** Every query is a prepared statement with
  bound parameters. Free-text search terms are sanitized into quoted FTS5
  prefix terms (max 12 tokens); user input can never introduce FTS5/SQL
  operators.
- **Hardened XML parsing.** `fast-xml-parser` runs with `processEntities`
  only (no external entity expansion), DOCTYPE payloads are rejected up
  front, and the walker enforces bounded depth (64) and section size
  (400 KB) as format-drift tripwires.
- **Loopback-only by default.** The HTTP API binds `127.0.0.1` and refuses
  non-loopback addresses unless `CFR_ALLOW_REMOTE=1` is explicitly set.
  There is no authentication built in — put your own auth in front before
  exposing it.
- **Deliberate container exposure.** The published Docker image sets
  `CFR_HOST=0.0.0.0` and `CFR_ALLOW_REMOTE=1` intentionally: the published
  port is the explicit exposure gate — a loopback bind inside the container
  would make that port unreachable. The documented default publishes on
  loopback (`-p 127.0.0.1:8787:8787`, as in the README, the release notes and
  `docker-compose.yml`); publishing on every interface (`-p 8787:8787`) is
  the opt-in, and the unauthenticated API then needs your own auth in front.
  `/metrics` and `/health` are unauthenticated by design; coarse 429 rate
  limiting guards non-loopback binds when the remote opt-in is set. Every
  HTTP response carries `Cross-Origin-Resource-Policy: same-origin`, so
  browsers refuse to load these endpoints from foreign origins.
- **Protocol hygiene.** MCP stdout carries JSON-RPC only; all logging goes to
  stderr, as JSON lines or, at a terminal, as plain text with control
  characters removed. Error messages returned to HTTP clients are
  sanitized (no stack traces, no raw upstream bodies, no query strings).
- **Dependency discipline.** Three runtime dependencies, all pinned to
  audited ranges; `npm audit` gates CI; Dependabot opens weekly update PRs;
  supply-chain install scripts are allowlisted explicitly (`allowScripts`).
  Both Docker base stages pin `node:22-alpine` by sha256 digest — the tag
  stays in the reference so the line stays readable, but the digest is what
  the build resolves. GitHub Actions pins use commit SHAs. Base-image
  freshness is Dependabot's job: its `docker` ecosystem opens weekly pull
  requests that refresh the digest of the same pinned tag — the ignore in
  the config is what suppresses a proposal for a new tag. The Dependabot
  config ignores versions beyond the pinned Node 22 LTS line (supported
  through April 2027), so the refreshes that remain are the ones within that
  line.

## Continuous scanning

Every PR runs `npm audit` (high+), gitleaks (secret scan over full git
history) and osv-scanner in CI, and CI also runs trivy and semgrep in jobs
that report but do not block. Locally, `npm run scan` runs the same set when
the tools are installed AND their backends are reachable — a scanner whose
backend cannot be reached is skipped, and the sweep still exits 0, so a
green local sweep is not by itself proof that a scanner ran.

The release path (a `v*` tag) runs the same required scanners as CI's
`security` job — gitleaks and osv-scanner — plus `npm audit` through
`npm run ci`; trivy and semgrep run in CI only. The tag workflow's `ci` gate
runs the scanners itself, and every publisher — the image, the GitHub release
and the npm package — waits for that gate to pass. The release checklist
(`docs/SPEC.md` §11.1) still asks the operator to run `npm run scan:strict`
locally, which fails unless gitleaks and osv-scanner actually ran.

## Operator-run local scans

The operator MAY run throwaway-instance scans locally: Schemathesis
against a running HTTP API, ZAP, Trivy/Grype on the built image, Gitleaks
over history, and OSV-Scanner on the lockfile. These tools are NOT
dependencies or services of this repository — CI runs gitleaks, osv-scanner
and trivy itself, but Schemathesis, ZAP and Grype run only on localhost
instances the operator spins up. A scan run that analyzes zero packages or
uses a stale vulnerability database must be treated as a FAILURE, not a pass.
