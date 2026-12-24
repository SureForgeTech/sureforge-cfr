# Contributing

## How to contribute

Issues and pull requests are both welcome. For anything larger than a small fix,
open or comment on an issue first so we agree on the approach.

Sign off every commit with `git commit -s`. This adds a `Signed-off-by:` line
certifying the [Developer Certificate of Origin](https://developercertificate.org/):
you wrote the change or have the right to submit it under the licence in this
repository's `LICENSE` file, and your contribution comes under that licence. A
check confirms the sign-off on pull requests from outside contributors. Every
pull request gets review and must pass the required checks before a maintainer
merges it.

CodeRabbit (free open-source plan) may comment on pull requests. Its reviews are advice only and never required. On repositories with fewer than 10 stars it does not run on its own; comment `@coderabbitai review` to trigger it.

- For how to write a good issue, see the
  [SureForgeTech contributing guide](https://github.com/SureForgeTech/.github/blob/main/CONTRIBUTING.md).
- Do not report security problems in a public issue; follow
  [SECURITY.md](SECURITY.md).

The rest of this document covers the development setup. This project stays small and
strict on purpose.

## For maintainers: development setup

```bash
git clone https://github.com/SureForgeTech/sureforge-cfr.git
cd sureforge-cfr
npm ci          # installs pinned deps (allowlist-managed install scripts)
npm run ci      # the same gate CI runs
```

Requires Node ≥ 22.16 and `git` on PATH. The release guard
(`test/install-paths.test.ts`) reads the repository's tags with `git`, and a
checkout without them makes that guard fail rather than pass silently: a
shallow clone (`git clone --depth 1`) carries no tags, so fetch them with
`git fetch --tags`.

The local gate also needs `actionlint` on PATH — `npm run ci` runs
`npm run lint:actions`. Install the version CI installs — v1.7.12, and by
COMMIT: `go install github.com/rhysd/actionlint/cmd/actionlint@914e7df21a07ef503a81201c76d2b11c789d3fca`;
`brew install actionlint` also works, but its release must be v1.7.12.

Nothing else is needed: the OpenAPI contract suite parses `docs/openapi.yaml`
with the `yaml` package from this repository's own devDependencies, so no
Python interpreter or PyYAML is involved.

## For maintainers: workflow

1. Open an issue first for anything beyond small fixes.
2. Branch from `main`: `git checkout -b fix/short-description`.
3. Make the change with tests. `docs/SPEC.md` is the design authority —
   update it when behavior or architecture changes. HTTP API changes must
   also update `docs/openapi.yaml` (each path cites the router SYMBOL it
   comes from — `src/titan/http-server.ts#handleSearch` — not a line
   number, so inserting a line above the router does not invalidate the
   citation; the contract suite resolves every citation and fails if the
   symbol is gone or no longer carries the construct it is cited for).
4. Run the gates locally before pushing:

   ```bash
   npm run ci        # format, lint, workflow lint, typecheck, tests+coverage, build, audit
   npm run scan      # optional: gitleaks/osv/trivy/semgrep (skips missing tools)
   ```

   `npm run scan` skips a tool that is not installed, so a green run is not by
   itself proof that a secret scan happened. Before tagging a release, run
   `npm run scan:strict` instead — it fails unless gitleaks and osv-scanner
   actually ran.

   While you develop, `npm run validate` is the fast pre-commit subset over
   your changed files: format, lint, typecheck, related tests, conflict
   markers, markdown tables, actionlint and scan. It does **not** replace
   `npm run ci` — the full gate with coverage, build and audit still runs
   before you push.

5. Open a pull request using the template. CI must be green
   (`quality (22)`, `quality (24)`, `security`, `actionlint`).
6. Squash-merged PRs only; keep commit messages meaningful in the squash
   title.

**Before you finish:**

- Changed a route? Update `docs/openapi.yaml` in the same commit.
- Added or changed a field? Confirm `test/openapi-conformance.test.ts` still passes.
- Run `npm test`, then `npm run ci`, before pushing (full suite, coverage floors).
- `/health` should still match its schema — the conformance test asserts it live.
- Want to see the served shape? `cfr-free serve`, then `GET /health` in a browser.

## Releasing

A `v*` tag is cut by the operator, and the release workflow's gate is
`npm run ci` PLUS the secret scan: the tag workflow runs gitleaks and
osv-scanner itself, and every publisher waits for that gate to pass. The
release checklist is [`docs/SPEC.md`](docs/SPEC.md) §11.1; in short:
`npm run ci`, then `npm run scan:strict`, then `npm run build`, and check the
scan output says `pass: gitleaks` and `pass: osv-scanner` rather than `skip:`.

After the release, check the exact version from the public registry:

```bash
npm run verify:published -- 0.2.7
```

It retries while the registry catches up, checks the tarball's integrity,
installs it into an isolated prefix, and checks the CLI version and an MCP
handshake. On failure it prints the GitHub release tarball as the fallback.

Releases publish to npm from the `v*`-tag workflow with OIDC provenance (no
publish token), behind the `NPM_TRUSTED_PUBLISHING` repository variable and a
one-time trusted-publisher registration on npmjs.com.

### Smoke test of a build

This uses a throwaway index with Title 38 only (about 24 MB). The outputs change
with each eCFR issue, so compare their shape, not the numbers.

```bash
SMOKE_DIR=$(mktemp -d)
export CFR_INDEX_PATH="$SMOKE_DIR/index.sqlite" CFR_TITLES=38

node dist/cli.js version          # the version in package.json
node dist/cli.js update           # synced ... sections + ... appendices (issue date ...)

# From here on nothing needs the network.
CFR_PORT=8791 node dist/cli.js serve & SERVER_PID=$!
sleep 2
curl -s http://127.0.0.1:8791/health | head -c 80      # {"summaryTitle":... (status: ready)
curl -s 'http://127.0.0.1:8791/api/v1/search?q=4.130&per_page=1' | head -c 80
curl -s http://127.0.0.1:8791/api/v1/sections/4.130 | head -c 80
kill "$SERVER_PID"

# MCP over stdio: initialize, then call a tool
printf '%s\n%s\n%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"smoke","version":"1.0"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_section","arguments":{"citation":"38 C.F.R. § 4.130"}}}' \
  | node dist/cli.js mcp | tail -1 | head -c 120

node dist/cli.js export "$SMOKE_DIR/export.jsonl" jsonl
rm -r "${SMOKE_DIR:?}"
unset CFR_INDEX_PATH CFR_TITLES SMOKE_DIR
```

## Style

- TypeScript strict mode, ESM, `.js` import extensions (NodeNext).
- No `any` in `src/` (eslint-enforced), explicit return types on exported
  functions.
- Prettier is authoritative for formatting — never hand-format.
- Error messages are actionable and free of stack traces; logs are structured
  JSON on stderr (plain text when a person is at a terminal).

## Testing

- Vitest unit tests live in `test/` and must never touch the network —
  inject fetch/sleep through `HttpClient` options.
- Keep the coverage thresholds green (`npm run test:coverage`); they are
  floors, not targets — prefer tests over exclusions.

## Releases

The release guard (`test/install-paths.test.ts`) compares `package.json`'s
version with the repository's tags, so the rule is: **the version must move
past the newest released tag.** Between releases `main` holds the version it
just published; the first change on top of that must bump `package.json` to
a new version (`0.2.2` → `0.2.3`), and the tag you cut must equal
`package.json` exactly — the release workflow refuses to publish otherwise
(`test "$TAG" = "$PKG"`).

The guard reads `git tag`, so a checkout without tags makes it FAIL rather
than pass silently. CI checks out with `fetch-depth: 0`; a shallow local
clone needs `git fetch --tags` before the suite can judge the version.

## Reviews

Human PR reviews are not required (solo maintainer). An independent
fresh-context review of the exact head, with no unresolved P0 or P1
findings, is required for every PR before merge — see `AGENTS.md` at the
repo root for the merge rule. Gemma/LM-Studio passes were part of earlier
rounds and are recorded in the SPEC review log when their findings changed
the design. `npm run review` still asks a local LM Studio model for extra input
(set `LMSTUDIO_MODEL`), but its output is not a review for merging.
