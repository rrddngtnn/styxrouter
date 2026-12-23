# Credits and third-party notices

StyxRouter is a derivative work. Its own code is released under the [MIT
licence](LICENSE); code adapted from other projects keeps the notice listed here,
with licence texts in [`apps/server/licenses/`](apps/server/licenses/).

This file is not a complete source audit. GPL-licensed ports found so far have been
removed or independently rewritten. If you find code that is missing attribution or
should not be here, please open an issue.

## OmniRoute

<https://github.com/diegosouzapw/OmniRoute>

The lean AI-model-router line StyxRouter was ported and lean-refactored from
(the 3.8.x line). Derived subsystems:

- `apps/server/open-sse/` — the dispatch engine, executors, handlers, and SSE
  transformer layer.
- OAuth provider integrations and the credential-rotation / account-failover
  logic.
- The `.env` configuration contract (migrated to the `STYX_*` namespace).

The [v3.8.0 licence](https://github.com/diegosouzapw/OmniRoute/blob/39526b2b8c72c86671cdbad6575d9ee3e8d2f95e/LICENSE)
is MIT, copyright (c) 2026 diegosouzapw; its notice is retained in
`apps/server/LICENSE`. That licence alone does not establish the licences of
third-party code vendored into the upstream tree. The local initial import is
`ed798cb` (2026-10-24); the exact imported upstream revision is not recorded here.

## 9Router

<https://github.com/decolua/9router>

The [published licence](https://github.com/decolua/9router/blob/3a978a631ad65529c06e48ce495092d5bba29f46/LICENSE)
is MIT, copyright (c) 2024-2026 decolua and contributors. The complete notice is
retained in `apps/server/licenses/9router-MIT.txt`.

This is more than a behavioural reference: local source explicitly identifies
ports, including `open-sse/executors/kiroThinking.ts` (PR #1273),
`open-sse/executors/zed-hosted.ts` (PR #2328), and
`src/app/api/oauth/codex/import/route.ts` (PR #1257), relative to `apps/server/`.
These comments establish a need for attribution; they are not a complete audit
of copied files or the historical licence of every imported revision.

## ZCode

<https://zcode.z.ai>

Supplied the CLI client-identity headers and the plan-family taxonomy used by
the Z.ai / GLM integration (`apps/server/open-sse/executors/zcode.ts`,
`glm.ts`, and related config).
[`zai-org/ZCode`](https://github.com/zai-org/ZCode) publishes an
[Apache-2.0 licence at 3c5b227](https://github.com/zai-org/ZCode/blob/3c5b227649371507ddc4eb46ac5133afe6db1cab/LICENSE),
not MIT. That repository's licence does not by itself establish whether the
local integration copied source from it or which revision was used. The
provenance and licence of any retained source remain unresolved; no local code
is relabelled on this evidence.

## Named ports

The local history begins with a bulk initial import (`d97b9c6`, 2026-10-24), so
it cannot reconstruct exact upstream import revisions for the named ports below.
The pinned revisions are instead the latest inspected snapshots no later than
that import. Their source blobs and licence-text hashes are recorded in
[`apps/server/licenses/upstream-sources.json`](apps/server/licenses/upstream-sources.json).
They establish the cited source and licence at those snapshots, not an exact
import revision or the provenance of every subsequent local change.

### javargasm/pi-kiro — retained current Kiro thinking port

`apps/server/open-sse/translator/request/openai-to-kiro.ts:990` identifies the
current Claude/Kiro thinking-mode implementation as ported from
[`javargasm/pi-kiro`](https://github.com/javargasm/pi-kiro). Inspected
pre-import snapshot
[`5e33bb79a2d9adb58c74e15d98a9ba8221559640`](https://github.com/javargasm/pi-kiro/tree/5e33bb79a2d9adb58c74e15d98a9ba8221559640)
contains the same thinking directive and adaptive-thinking request-field
mechanisms in `src/stream.ts`; it is MIT, copyright (c) 2026 Hongyi Lyu.
The complete notice is retained in
[`pi-kiro-MIT.txt`](apps/server/licenses/pi-kiro-MIT.txt). The local code is
not byte-identical to that snapshot and the exact imported revision remains
unproven; retaining the MIT notice is not a claim that the snapshot is the
import source.

### ndycode/codex-multi-auth — retained current rotation-map port

`apps/server/open-sse/services/tokenRefresh/rotationMap.ts:18` identifies the rotation-map
pattern as ported from `ndycode/codex-multi-auth`. Inspected pre-import snapshot
[`cce85fbe458162b4094eec16ed003597c7a5777d`](https://github.com/ndycode/codex-multi-auth/tree/cce85fbe458162b4094eec16ed003597c7a5777d)
is MIT, copyright (c) 2026 ndycode; the complete notice is retained in
[`codex-multi-auth-MIT.txt`](apps/server/licenses/codex-multi-auth-MIT.txt).
The cited `refresh-queue.ts` implementation had evolved from the local comment's
line range by that snapshot. This is verified licence/source evidence for a
current named port, not proof of the exact import revision.

### standardagents/composer-api — retained current Cursor prompt ports

`apps/server/open-sse/executors/cursor.ts` and `apps/server/open-sse/executors/cursor/prompt.ts`
identify adapted tool-directive and output-constraint code from
[`standardagents/composer-api`](https://github.com/standardagents/composer-api).
Inspected pre-import snapshot
[`539cebf2d70312f6e433434b4d694392feaa29f6`](https://github.com/standardagents/composer-api/tree/539cebf2d70312f6e433434b4d694392feaa29f6)
contains `TOOL_SYSTEM_DIRECTIVE`, `directToolChoiceHint`, and the named
constraint helpers in `worker/openai.ts`. It is MIT, copyright (c) 2026
Standard Agents; the complete notice is retained in
[`composer-api-MIT.txt`](apps/server/licenses/composer-api-MIT.txt). Exact
import provenance remains unproven.

The headers in `apps/server/open-sse/vendor/codex-chatgpt-web/` explicitly pin
`miuuyy/codex-chatgpt-web` commit `55592fca0ba19a27f1b769cec8fff61ff340a785`.
Its MIT copyright and permission notice is retained in
`apps/server/licenses/codex-chatgpt-web-MIT.txt`.

## M365-Copilot2API

The tool-router prompt in `apps/server/open-sse/executors/copilot-m365-connection.ts`
follows [HEXUXIU/M365-Copilot2API](https://github.com/HEXUXIU/M365-Copilot2API/blob/aae1f712dff513a5d3f2a1c7ce3a84771645edfc/internal/web/model_tool_router.go),
taken while that project was MIT-licensed (it later moved to AGPL-3.0). Its notice is in
`apps/server/licenses/m365-copilot2api-MIT.txt`.

## Removed or replaced code

Earlier versions contained ports of gcf-typescript and Free Claude Code (both MIT at
the inspected revisions). They were removed or replaced; their notices are retained
because released versions and Git history include them.

## Brand assets

Brand assets carry a separate
[`LICENSE-NOTICE.txt`](apps/panel/public/brand/LICENSE-NOTICE.txt) and are not
covered by the root MIT licence.
