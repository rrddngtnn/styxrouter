# Publication hygiene and release blocker

A passing scan is one release requirement. Review the redacted report, check
for secrets outside the scanner’s coverage and confirm distribution rights.

## Historical findings

On 2026-12-23, before v0.5.5, the repository history was rewritten and
force-pushed. All commit hashes and existing tags changed. Older GHCR images
and GitHub pull-request refs may still contain earlier material. Assess those
copies separately and rotate any exposed credentials. Preserve required
upstream notices when removing private details.

## Candidate and build

Use a full clone. The gate checks the working tree, staged index, non-ignored
untracked files and history reachable from HEAD. It rejects shallow history
and does not cover other refs, reflogs or binary content. Inspect ignored
release inputs separately and rescan after staging or force-adding files.

Rebuild with `bun run panel:build` after source changes. This forces production
mode; development builds can embed absolute source paths.

## Explicit operator-private review overlay

Keep the trusted Python catalog, reviewed JSON overlay and machine reports
outside the publication tree. Pass both private paths explicitly as shown
below. Missing or invalid explicit inputs fail closed. Keep public exceptions
in `scripts/hygiene_allowlist.json`; legacy current-file entries do not apply
to historical blobs. Never exempt a real disclosure.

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

## Canonical release invocation and CI hand-off

After building, use an authorized isolated endpoint and disposable credentials.
Do not target production without separate approval.

```sh
python3 scripts/public-hygiene-gate.py \
  --repo-root . \
  --evidence-dir "${EVIDENCE_DIR:?set an external report directory}" \
  --panel-dist-dir apps/panel/dist \
  --runtime-url "$HYGIENE_RUNTIME_URL" \
  --auth-token "$HYGIENE_RUNTIME_TOKEN" \
  --allowlist scripts/hygiene_allowlist.json \
  --private-patterns "$PRIVATE_CATALOG" \
  --private-allowlist "$PRIVATE_REVIEW"
```

Require exit zero **without** `--allow-runtime-skip`. Missing private coverage,
skipped runtime checks and HTTP authentication failures block clearance.

The protected **Publication hygiene** workflow defaults to offline checks only.
Set `run_runtime=true` for the separately authorized URL and token, or choose
isolated image verification. The two runtime modes are mutually exclusive.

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

The Docker workflow verifies pull requests and pushes to `main` or `v*` tags without publishing. To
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
or artifact.

## Retired rules

`RETIRED_PATTERNS` in the gate lists rules that are no longer enforced, because the
protected private catalog cannot be read back and edited from the repository.
`P-VOCAB-HERMES` is retired: it names a third-party agent that the panel and docs
list publicly. Existing private exceptions for a retired rule are still accepted.
