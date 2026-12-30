# Changelog

Release notes are published on
[GitHub Releases](https://github.com/rrddngtnn/styxrouter/releases); that page
is the authoritative record for each tag. Container images for each release are
published as `ghcr.io/rrddngtnn/styxrouter:<tag>` for `linux/amd64`.

| Version | Date | Summary |
| --- | --- | --- |
| v0.5.20 | 2026-12-30 | Move conversation tracking, usage and call-log writes, and dashboard analytics queries to a bounded SQLite worker on supported runtimes. Count a chat's first usage record only once in a new token window. Add worker diagnostics and a `STYX_DB_WORKER=0` opt-out. No database migration. |
| v0.5.19 | 2026-12-30 | Reuse verified lookups when matching long conversation histories. Preserve native one-token truncations during Claude Desktop connection checks instead of returning a false 502. No database migration. |
| v0.5.18 | 2026-12-29 | Load panel pages on demand, fetch a smaller Overview report and defer model labels until needed. Reuse analytics aggregates, invalidate cached reports on relevant writes and expose event-loop delay and analytics timing to signed-in administrators. No database migration. |
| v0.5.17 | 2026-12-29 | Choose GPT, Gemini, custom chat routes and combos in Claude Desktop through automatic discovery or ordered pins. StyxRouter preserves the original labels and checks access on the restored target for Messages and token counts. Translated routes still reject unsupported tool reviews. No database migration. |
| v0.5.16 | 2026-12-29 | Connect Claude Desktop through its third-party gateway mode with a downloadable, key-free configuration, automatic discovery or pinned Claude models, and optional Linux keyring storage. Provider tool reviews pass through native Messages routes unchanged; routes that cannot preserve them return `400 unsupported_safeguards`. No database migration. |
| v0.5.15 | 2026-12-29 | Add Codex Desktop and a single OpenAI-compatible terminal command for Antigravity CLI to Connect tools. Search clients, switch examples and collapse settings on mobile to reach the preview faster. Both Codex clients test through Responses, and their catalog now respects the `models` endpoint permission. No database migration. |
| v0.5.14 | 2026-12-28 | Connect Antigravity Desktop through its native gateway with a key-free Linux launcher or managed settings, automatic discovery and pinned models. Enforce model denials and key-group rules on chat and routing targets. Unify panel dropdowns, preview destinations in the command palette and tighten CLI version cards. No database migration. |
| v0.5.13 | 2026-12-28 | Add Inferway.ai and InferHub (inferhub.dev) API-key providers, per-account model discovery and native InferHub Responses routing. No database migration. |
| v0.5.12 | 2026-12-27 | ChatGPT desktop Responses history compatibility: replayed web-search and other Responses-only metadata no longer breaks Claude/Chat Completions targets. No database migration. |
| v0.5.11 | 2026-12-26 | Faster restarts with a large database: the SQLite integrity check now runs in a separate low-priority process, at startup and every six hours, instead of blocking requests until it finishes. Corruption is still logged and reported in database health. No database migration. |
| v0.5.10 | 2026-12-26 | Codex Fast mode: request it with `service_tier: "fast"` or turn it on for eligible models in the panel. A Fast request that upstream processes at Standard is counted as Standard and noted in Decision Trace, and Usage shows totals by speed. Estimated costs of Codex models change: GPT-6 models now have prices instead of $0, GPT-5.4 is lower or newly counted, GPT-5.6 Terra and Luna are lower, and Fast is counted at 2x (2.5x for GPT-5.5). Past usage is recalculated too, and cost limits now count the newly priced models. No database migration. |
| v0.5.9 | 2026-12-26 | Explain routing selections and skipped candidates in the private Decision Trace; detect and atomically repair malformed provider account priorities with a reviewable preview; show local per-account model availability evidence without speculative upstream requests; preserve drafts during routing-policy conflicts with explicit resolution; and expose verified runtime, storage, dispatch and scheduler diagnostics. No database migration. |
| v0.5.8 | 2026-12-26 | Reorder accounts across a provider, inspect or clear strategy overrides, and preview eligible accounts in Dry Run. New sessions respect explicit priority. Decision Trace keeps its filter on refresh, and policy reload buttons sit in section headers. No database migration. |
| v0.5.7 | 2026-12-23 | Fixes the Codex catalog tag missing from streaming responses, so Codex now notices catalog changes. No database migration. |
| v0.5.6 | 2026-12-23 | The panel shows the same model names on every page, with one row per model and effort ranges; account actions fit on one line with results in their own column; buttons share one theme and more of the panel is translated to Indonesian; Codex catalog tag for faster model refresh (not sent on streaming responses; fixed in v0.5.7). No database migration. |
| v0.5.5 | 2026-12-23 | Claude accepts tools whose schema has a top-level `oneOf`/`anyOf`/`allOf` (Codex Desktop); Claude effort aliases route after Fetch Models, add `max` and Haiku 5.5; model names, effort aliases and tiers match across all catalogs, and models the account catalog rejects are no longer listed. Antigravity requests identify as Hub 2.43.0 and CLI 1.6.3. No database migration. |
| v0.5.4 | 2026-12-22 | Codex CLI discovers StyxRouter models through `GET /v1/codex/models` (`model_catalog_url`); the panel Codex snippet includes it. No database migration. |
| v0.5.3 | 2026-12-20 | Fetch Claude models per OAuth account, retain effort aliases for available models, and keep the sidebar logo stable when toggling navigation. No database migration. |
| [v0.5.2](https://github.com/rrddngtnn/styxrouter/releases/tag/v0.5.2) | 2026-12-15 | Vision Bridge resolves compatible providers by prefix or node ID and excludes blocked providers from vision selection; bump Claude Code client version to 2.1.280 for newer Claude models; align sidebar, Connection Policy, and Quota styling with the standard theme. No database migration. |
| [v0.5.1](https://github.com/rrddngtnn/styxrouter/releases/tag/v0.5.1) | 2026-12-14 | Fix Vision Bridge routing for image-bearing requests, including images in conversation history. No database migration. |
| [v0.5.0](https://github.com/rrddngtnn/styxrouter/releases/tag/v0.5.0) | 2026-12-13 | **Breaking:** retire embedded 9router and its supervisor; hide legacy connections from model discovery and reject retired provider IDs locally. Existing database rows are retained. |
| [v0.4.7](https://github.com/rrddngtnn/styxrouter/releases/tag/v0.4.7) | 2026-12-12 | Bump Codex client version to 0.177.3 and add GPT-6.3 Astra (incl. persistent tier) effort handling |
| [v0.4.6](https://github.com/rrddngtnn/styxrouter/releases/tag/v0.4.6) | 2026-12-04 | Restore the classic panel layout across workspaces while retaining account-scoped model discovery and admin confirmations |
| [v0.4.5](https://github.com/rrddngtnn/styxrouter/releases/tag/v0.4.5) | 2026-12-04 | Restore the indigo panel palette, classic sidebar, and Overview grid while retaining custom model discovery |
| [v0.4.4](https://github.com/rrddngtnn/styxrouter/releases/tag/v0.4.4) | 2026-12-04 | Add model catalog discovery (`Fetch Models`) for custom OpenAI- and Anthropic-compatible provider nodes |
| [v0.4.3](https://github.com/rrddngtnn/styxrouter/releases/tag/v0.4.3) | 2026-11-30 | Raise Node.js direct headers timeout default to 180s and synthesize missing translated OpenAI finish_reason |
| [v0.4.2](https://github.com/rrddngtnn/styxrouter/releases/tag/v0.4.2) | 2026-11-30 | Analytics response cache with SQLite change-fingerprint invalidation |
| [v0.4.1](https://github.com/rrddngtnn/styxrouter/releases/tag/v0.4.1) | 2026-11-29 | Empty-stream pre-header guard and `[DONE]` error ordering, plus optional Node.js runtime support |
| [v0.4.0](https://github.com/rrddngtnn/styxrouter/releases/tag/v0.4.0) | 2026-11-27 | Unified panel workspaces, catalog effort contract, Antigravity signature scoping, and security updates |
| [v0.3.2](https://github.com/rrddngtnn/styxrouter/releases/tag/v0.3.2) | 2026-11-14 | Provider policy and quota workspaces |
| [v0.3.1](https://github.com/rrddngtnn/styxrouter/releases/tag/v0.3.1) | 2026-11-14 | Custom provider API-key setup |
| [v0.3.0](https://github.com/rrddngtnn/styxrouter/releases/tag/v0.3.0) | 2026-11-13 | Native Augment adapter, maintenance UI |
| [v0.2.0](https://github.com/rrddngtnn/styxrouter/releases/tag/v0.2.0) | 2026-11-11 | Panel workspaces and interaction safety |
| [v0.1.6](https://github.com/rrddngtnn/styxrouter/releases/tag/v0.1.6) | 2026-11-13 | Maintenance release on the `v0.1.x` line |
| [v0.1.5](https://github.com/rrddngtnn/styxrouter/releases/tag/v0.1.5) | 2026-11-11 | Account-scoped model probes and brand asset restoration |
| [v0.1.4](https://github.com/rrddngtnn/styxrouter/releases/tag/v0.1.4) | 2026-11-10 | Kiro client compatibility and rate-limit backoff |
| [v0.1.3](https://github.com/rrddngtnn/styxrouter/releases/tag/v0.1.3) | 2026-11-10 | Per-account model probes and Antigravity Hub default |
| [v0.1.2](https://github.com/rrddngtnn/styxrouter/releases/tag/v0.1.2) | 2026-11-10 | Antigravity client compatibility diagnostics |
| [v0.1.1](https://github.com/rrddngtnn/styxrouter/releases/tag/v0.1.1) | 2026-11-07 | Dashboard model probes and Argon routing |
| [v0.1.0](https://github.com/rrddngtnn/styxrouter/releases/tag/v0.1.0) | 2026-11-03 | Initial release |

`v0.1.6` was cut from the `maintenance/v0.1.x` branch after `v0.2.0`; it does
not contain the `v0.2.0` panel redesign or later changes from `main`.

Unreleased changes on `main` are listed in merged pull requests since the
latest tag.
