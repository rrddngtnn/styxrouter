# Publication hygiene and release blocker

The public hygiene gate is a release check, not permission to publish. Run it on the final candidate and production-mode panel build, with operator-private patterns available and an authorized isolated runtime. A skipped runtime or private catalog is incomplete; HTTP authentication denials fail runtime coverage. The scan checks the working tree and staged index, rejects shallow history, and covers only commits reachable from HEAD, not other refs or reflogs; binary content and the gate's own fixtures are excluded. Review the generated redacted report and perform any additional secret scanning appropriate to the release.

## Historical findings

A local HEAD scan found fatal historical matches in these categories (the report identifies blobs and lines without reproducing matched text):

- Operator identifiers, host paths, network and deployment details in earlier operational scripts and configuration. Treat these as private disclosures, not harmless matches. Determine exposure and coordinate appropriate credential rotation if a separate review finds actual credentials; the identifier matches alone do not establish that a credential leaked.
- Upstream names in earlier README and credit records, database migrations, and a dependency lockfile. Attribution and dependency references are not secrets; preserve required upstream copyright and license notices. Some operational scripts also contain upstream references alongside private details and need separate review.
- Planning-document names in ignore rules and common words in Indonesian compression rules are contextual false positives, not evidence that private documents were published. Keep private specifications ignored.

The historical gate does not apply legacy current-file allowlists to old blobs. Explicit historical exceptions require the original repository-relative path, pattern identifier, review reason, and either the full object ID, SHA-256 of the complete decoded text and exact inclusive line range, or the SHA-256 of the matching line (see below). Only independently reviewed entries are installed; classifications alone do not exempt content or make the gate pass. Do not publish the existing reachable history until the owner approves an appropriate remediation. A forward-only cleanup cannot remove old objects from reachable history. Options requiring owner approval include a separately prepared clean publication repository with legally required attribution, or a coordinated history rewrite with assessment of remote copies and collaborators. Neither has been authorized here. Do not delete upstream notices to silence the scanner.

## Candidate and build

Build the panel with `bun run panel:build`; its build script sets production mode even if the caller exports a development environment. Development JSX can embed absolute source filenames in built assets. Rebuild after source changes and rescan the resulting bundle; do not publish an old bundle merely because source files pass. The gate ignores ignored untracked files, so rerun after any force-add and inspect the final index. Runtime verification must use an authorized isolated instance and must not target production without separate approval.


## Explicit operator-private review overlay

Default invocation and the legacy public allowlist remain compatible. Public-only
clones do not need private pattern identifiers in the public allowlist. Operators
may pass `--private-patterns "$PRIVATE_CATALOG" --private-allowlist "$PRIVATE_REVIEW"`
to load a trusted local Python catalog and an independently reviewed JSON overlay
outside the publication tree. No private catalog is copied into this clone.
An explicitly missing catalog/overlay, unknown pattern, malformed entry, or private
skip mode combined with an explicit catalog fails closed. Omission leaves the
existing private-catalog discovery behavior unchanged. Missing private coverage
and missing runtime coverage still prevent publication clearance.

Each content-bound exception requires `pattern`, literal repository-relative `file`,
`surface`, lowercase `sha256`, inclusive one-based `lines`, and a nonempty `reason`.
The digest covers the complete scanned UTF-8 text (replacement-decoded if needed),
not merely a matching word. Moving or editing any content invalidates that entry.
`tracked_file` scopes to working/index contents only; `historical_file` additionally
requires `blob` with a full Git object ID, and the exact original historical path.
The same blob at another path is scanned separately. Historical paths themselves
are never exempted. `panel_bundle` additionally requires exact zero-based,
end-exclusive Unicode character `offsets` of the single regex match. This avoids
allowing an entire minified line. Runtime and filename exceptions are unsupported
by this interface. No broad private file/pattern suppression is accepted.

### Line-content bindings

`tracked_file` and `historical_file` exceptions may instead bind to the matching
line. Such an entry has exactly `pattern`, `file`, `surface`, `line_sha256` and
`reason`; `sha256`, `lines` and `blob` are not allowed. `line_sha256` is the
SHA-256 of the line's exact UTF-8 text, without the terminating `\n` (a `\r`
before it is part of the line):

```sh
sed -n '95p' docs/harness-connections.md | tr -d '\n' | sha256sum
```

Edits elsewhere in the file, including ones that move the line, keep the entry
valid. Changing the line in any way, or adding a matching line with different
text, is fatal again. A match that spans more than one line is never covered.
An identical copy of the reviewed line elsewhere in the **same file** is accepted:
it discloses nothing that was not reviewed, though the surrounding context is not
rechecked. The same line in another file is not covered. A `historical_file` line
entry applies to every historical blob at that exact path, so use the whole-text
form where a review must be limited to one object. Prefer line bindings for
files that change often.

Reviewed public entries in `scripts/hygiene_allowlist.json` preserve upstream
credit/README/release-audit notices and public lineage in old migration comments
and workspace lockfile identifiers. Additional historical entries bind only
ignore-rule filenames, Indonesian compression-dictionary tokens and model-token
limit fixtures. Existing legacy public exceptions remain for compatibility;
none is widened by this change.

The private overlay covers independently reviewed external-agent integration
selectors, public configuration links and product display names in the Tools
page, its tests and connection guide, including their exact historical versions.
Seven production bundle matches were traced back to these same selectors/display
strings and bound to complete bundle content plus exact character offsets. It
does not suppress creator/session attribution, operator home paths, network
canaries, old filename branding, or any unrelated pattern in the reviewed text.
These must be sanitized separately, not converted into product-name exceptions.
The private overlay and machine reports remain outside the publication clone.

Build verification: `bun run panel:build` succeeded (production mode), with only
Vite's large-chunk advisory. The distribution was rebuilt, not reused. No isolated
runtime was supplied; no live runtime requests or inference claims are made.


## Latest clone verification (not clearance)

The full private-catalog and reviewed-overlay scan exited 1. The operator-pattern,
current-filename and HEAD commit-metadata/message gates passed. Current/index
content had one fatal creator-attribution marker in
`apps/panel/public/brand/PROVENANCE.txt:3`; its copied bundle provenance file had
one identical fatal marker. These are not external-agent integration references
and were deliberately not allowlisted. Their document owner must sanitize the
internal creator identifier separately while preserving the provenance facts.
Historical content/path checking retained five fatal findings: two dirty IP
canaries in old Tools blobs and three occurrences of the old branded test path
across history records. No history rewrite or path exemption was performed.
Runtime remained skipped, so even after those markers are separately remediated
this run cannot grant publication clearance. Counts include index/working and
historical occurrences, not distinct files.

The scanner regression suite ran in default and forced-public-only modes: each
ran 26 tests successfully, with one preexisting private-sibling-dependent
end-to-end fixture skipped. Explicit synthetic private-overlay, history path
isolation, content drift, schema rejection and exact bundled-match coverage tests
ran successfully. No application runtime suite or authenticated live endpoint
coverage is asserted by these scanner tests. `git diff --check` passed.

## Canonical release invocation and CI hand-off

Use the current checkout's scanner and keep the operator catalog and reviewed
overlay outside the repository. `PRIVATE_CATALOG` and `PRIVATE_REVIEW` below
are private local paths; do not copy either file into the candidate or replace
the public allowlist with either one.

```sh
python3 scripts/public-hygiene-gate.py \
  --repo-root . \
  --panel-dist-dir apps/panel/dist \
  --runtime-url "$HYGIENE_RUNTIME_URL" \
  --auth-token "$HYGIENE_RUNTIME_TOKEN" \
  --allowlist scripts/hygiene_allowlist.json \
  --private-patterns "$PRIVATE_CATALOG" \
  --private-allowlist "$PRIVATE_REVIEW"
```

`bun run panel:build` must precede this command. The exit code is authoritative:
zero requires every gate, including the authenticated isolated runtime, to pass.
Do not treat a zero-fatal static/history result with a skipped runtime as release
clearance. The workflow in `.github/workflows/publication-hygiene.yml` implements
the same contract from protected secrets; it creates the private files only in
runner scratch and fails closed when any required input is absent.

### Verify an image without publishing

Dispatch **Publication hygiene** on `main` or an allowed release tag with
`isolated_runtime=true` and `run_runtime=false`. The protected environment still
requires reviewer approval. The job builds a local image, launches it without
networking and with disposable data and credentials, and scans the packaged
panel and captured authenticated API responses. A failed or missing runtime
check blocks the result. This mode does not use a live URL or runtime token and
does not push an image, upload it as an artifact, or deploy it anywhere.

An isolated verification pass is not a provenance decision or authorization
to publish. The separate registry workflow still checks the exact image it
will push and requires provenance approval for that commit.

### Publishing a container image

The Docker workflow verifies pull requests and pushes without publishing. To
publish from a ref that contains the guarded workflow, dispatch **Docker verify
& publish GHCR** on `main` or the release tag with `publish` enabled. The
protected `publication-hygiene` environment must hold the private catalog and
reviewed allowlist. After provenance and distribution review, an authorized
maintainer must record the exact Git commit in the environment secret
`PUBLICATION_PROVENANCE_REVIEWED_SHA`. Do not populate this secret solely to
green-light a build. Configure required reviewers and restrict deployment refs
for the environment in repository settings.

The workflow scans the exact verified image's packaged panel and authenticated
responses from a temporary instance with networking disabled and disposable
credentials. It does not contact production. Build, provenance review, and all
hygiene surfaces must pass before the registry push; no skip flag is used. A
previous dispatch, tag, or registry image is not retroactively covered by this
workflow. Do not rerun historical publish jobs to bypass the protected review.

### Backward-compatible protected allowlist transport

The catalog remains `HYGIENE_PRIVATE_CATALOG_B64`. The legacy
`HYGIENE_PRIVATE_ALLOWLIST_B64` remains base64 of UTF-8 JSON and must not be
replaced with compressed bytes: workflows on older refs still require it.
The optional environment secret `HYGIENE_PRIVATE_ALLOWLIST_GZIP_B64` contains
base64 of a single gzip member of the **original, unchanged JSON bytes**.
The protected workflow prefers this additive secret when nonempty; invalid new
input fails closed rather than falling back to the legacy secret.

`scripts/materialize-hygiene-inputs.py` reads secrets only from step environment,
strictly validates base64 and UTF-8, rejects incomplete/concatenated gzip members
and trailing bytes, and caps decompressed inputs at a fixed 1 MiB. It invokes the
scanner's existing bound-entry validator against the unchanged protected pattern
catalog before writing the allowlist. Scratch files are exclusive-create mode
0600; errors emit no payload or parser exception. No secret is an Actions output
or artifact. This changes transport only, not bindings, reasons, scanner rules,
workflow permissions, environment, or runtime authorization.

## Retired rules

`RETIRED_PATTERNS` in the gate lists rules that are no longer enforced, because the
protected private catalog cannot be read back and edited from the repository.
`P-VOCAB-HERMES` is retired: it names a third-party agent that the panel and docs
list publicly. Existing private exceptions for a retired rule are still accepted.
