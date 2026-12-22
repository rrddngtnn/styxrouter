# Retained upstream notices and unresolved provenance

This directory preserves inspected upstream licence texts. It is not a grant of
rights in the combined package, a project relicense, or a compliance certificate.
The root and server `LICENSE` files record MIT grants; neither replaces the
licences of separately sourced code. Do not describe this package as MIT-only.

| Retained source / reference | Inspected licence text | Scope and limitation |
| --- | --- | --- |
| codex-chatgpt-web vendored implementation | `codex-chatgpt-web-MIT.txt` | MIT notice from explicitly pinned upstream `miuuyy/codex-chatgpt-web` revision `55592fca0ba19a27f1b769cec8fff61ff340a785`; retained without changing other component licences. |
| 9Router source ports | `9router-MIT.txt` | MIT at `3a978a631ad65529c06e48ce495092d5bba29f46`; exact historical imports not fully audited. |
| Hailuo/gpt4free port (excluded from candidate current tree) | `gpt4free-GPL-3.0.txt` | GNU GPL version 3 at `e3127d4a261a85abb9cdcf8d7821e7bf0097ae44`; former `open-sse/executors/hailuo-web.ts` at candidate base `6abc2f7` explicitly identified the 1:1 signing/SSE port from `HailuoAI.py` and `crypt.py`. Exact import, GPL only/or-later choice, and combined-work obligations remain unresolved. |
| gcf-typescript codec (excluded from candidate current tree) | `gcf-typescript-historical-MIT.txt` | MIT at `a5ee0d400de441e8098eea083168fd25100a41b4`; local source differs. Upstream changed to Apache-2.0 later. No exact import revision or provenance of every local change has been established. |
| Free Claude Code recovery/search ports excluded; four remaining attributed implementations replaced | `free-claude-code-historical-MIT.txt` | MIT at `e79b430cc27b63c690b5d782b045c213b9a873c5`; later upstream is AGPL-3.0-only. The historical reference does not establish the revision of every former local port. `free-claude-bounded-review.json` records pinned comparison evidence. Contract-based safety/routing replacements are not a clean-room or blanket licensing claim. |
| pi-kiro Kiro thinking-mode port | `pi-kiro-MIT.txt` | MIT at inspected pre-import snapshot `5e33bb79a2d9adb58c74e15d98a9ba8221559640`, copyright (c) 2026 Hongyi Lyu. The local comment identifies the port; the local history begins with a bulk initial import and does not prove this exact snapshot was imported. The notice is retained conservatively. |
| codex-multi-auth rotation-map port | `codex-multi-auth-MIT.txt` | MIT at inspected pre-import snapshot `cce85fbe458162b4094eec16ed003597c7a5777d`, copyright (c) 2026 ndycode. The cited upstream line range changed after the original implementation, so this is an inspected comparison snapshot, not a reconstructed import revision. |
| OpenAI Codex fallback prompt (`server/codex/default-instructions.md`) | `openai-codex-Apache-2.0.txt`, `openai-codex-NOTICE.txt` | Unmodified `codex-rs/models-manager/prompt.md` from `openai/codex` tag `rust-v0.179.0`, Apache-2.0; served as the instructions of Codex catalog entries. |
| composer-api Cursor prompt-constraint ports | `composer-api-MIT.txt` | MIT at inspected pre-import snapshot `539cebf2d70312f6e433434b4d694392feaa29f6`, copyright (c) 2026 Standard Agents. The local comments identify the source functions; the bulk initial import does not prove this exact snapshot was imported. |

`upstream-sources.json` records pinned URLs, byte lengths, and SHA-256 digests of
inspected upstream files. Entries for source files and the later Free Claude Code
licence are evidence references, not a statement that those files are included
here or that their licences apply to the entire package.

For full evidence and additional unresolved sources, see the root repository
`CREDITS.md`; it is not included in this package. Other references include
gpt4free comments in `qwen-web.ts` and `gemini-web.ts`, ZCode client identity,
named ports from other projects. The headers in
`open-sse/vendor/codex-chatgpt-web/` explicitly identify the pinned source recorded
in the table above; its full MIT notice is now retained here. Brand assets have a separate
`panel/brand/LICENSE-NOTICE.txt` when included in the built panel.

Resolve the applicable source licences and distribution requirements before
publishing. Hailuo chat was excluded from the candidate current tree, not from
retained history; its GPL notice/evidence remain intentionally. Exclusion alone
does not resolve other provenance, asset or historical distribution questions.
