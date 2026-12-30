# Contributing to StyxRouter

This is a Bun monorepo: `apps/server` (Hono + Bun host) and
`apps/panel` (React 19 + Vite 6 admin SPA).

See the [documentation index](docs/README.md) for installation and runtime
configuration. Submit focused pull requests against `main`; include a reproduction
for bug fixes, tests for behavior changes, and the checks you actually ran.
Do not include credentials or production databases.

## Setup

Use Bun 1.4.3, Python 3 and Node.js (for browser fixtures). Run commands from
the repository root. Commit only `bun.lock` for workspace dependencies.

```bash
bun install --frozen-lockfile
bun run panel:build
```

## Build & test

```bash
bun run server:typecheck
bun run server:test
bun run server:test tests/provider-model-probe-integration.test.ts
bun run server:test:py
bun run panel:test
bun run panel:typecheck
TMPDIR=/tmp python3 -m unittest discover -s tests -p 'test_*.py' -v
python3 scripts/check-docs.py
```

`apps/server` refuses direct `bun test`. The isolated runner starts each test
file in a separate process with private home, data and temporary directories
before imports. Paths are relative to `apps/server`; the default is `tests`.
Write database probes as `.test.ts` files and use this runner. Never set
`STYX_ISOLATED_TEST` yourself or use production data. Some integration tests
bind local ports; run them away from live instances.

CI checks pull requests, `main`, and `v*` tags. For a branch without a PR,
use the **CI** workflow's manual trigger. The server matrix runs each file
once, including `experiments`. Only the first shard needs Caddy and Playwright
Chromium. To inspect a shard or reproduce it after building the panel:

```bash
bun --no-env-file apps/server/scripts/test-isolated.ts --list --ci-shard 2/9 tests experiments
bun --no-env-file apps/server/scripts/test-isolated.ts --ci-shard 2/9 tests experiments
```

Check the shard log for failed filenames and timings. Use **Re-run failed jobs**
to repeat the affected shards and their dependent checks. The required `test`
check depends on all shards, typechecks, panel, Python, docs and public hygiene.
Docker verification runs independently. Publishing still requires the
[protected review](docs/publication-hygiene.md#publishing-a-container-image).

Browser fixtures use `node:test` and `.browser.mjs` names. Run them with
Node's `node --test`, a local fixture-only panel server, and installed Playwright
Chromium. Bun's test runner does not support these fixtures' hooks. Keep
browser test filenames ending in `.browser.mjs`, not `.browser.test.mjs`, so
`panel:test` remains server-independent. For the navigation landmark fixture:

```bash
# Terminal 1, from the repository root (fixture server only)
cd apps/panel && NODE_ENV=development bun run dev --host 127.0.0.1 --port 5198 --strictPort
# Terminal 2, from the repository root
node --test apps/panel/tests/navigation-landmark-language.browser.mjs
```

Set `PLAYWRIGHT_MODULE` to a Playwright module path and `CHROMIUM_PATH` to a
Chromium executable if they are not available through the default installation.
`PANEL_TEST_URL` can point to another loopback fixture server under `/panel/`.

## Licence and attribution

StyxRouter's own code uses the [MIT licence](LICENSE). Adapted code keeps its
upstream notices. If your contribution derives from another project, identify
its source, revision and licence in the pull request, update [CREDITS.md](CREDITS.md)
and retain required notices in [apps/server/licenses/](apps/server/licenses/).
Do not add GPL, AGPL or non-commercial code.

Follow the [code of conduct](CODE_OF_CONDUCT.md). Report vulnerabilities
privately as described in [SECURITY.md](SECURITY.md).

## Commit messages

Use [Conventional Commits](https://www.conventionalcommits.org/): `feat:`,
`fix:`, `docs:`, `refactor:`, `test:`, `chore:`. One logical change per commit.

## Before you push to a public remote

Run the pre-publish hygiene gate from the repo root and inspect its full report:

```bash
python3 scripts/public-hygiene-gate.py --repo-root . \
  --panel-dist-dir apps/panel/dist --allow-runtime-skip
```

Without the private catalog, expect `OVERALL: incomplete` and a non-zero exit.
Review failures, warnings and skipped checks. Public CI blocks fatal findings
and scan errors. See [publication hygiene](docs/publication-hygiene.md) for
release checks and narrowly scoped exceptions. Never allowlist a leak.

Keep private plans, runbooks and forensic evidence out of Git.
