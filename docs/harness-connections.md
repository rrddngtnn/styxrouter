# Client and harness connections

[Documentation](README.md) · [Authentication](configuration.md#panel-sessions-and-api-keys)

## Before connecting

For a local OpenAI-compatible client, use `http://127.0.0.1:20128/v1`, a scoped
router API key and an [exact model ID](model-naming.md). Remote clients need a
reachable HTTPS URL. Send `Authorization: Bearer <key>` even on `/v1/messages`;
`x-api-key` alone won't work.

For client-specific settings, add a provider account and create a key in the
panel. Open **Connect tools**, enter the URL, key and model, then merge the
example into your existing settings. **Test connection** sends a real Chat
Completions request with that key and may incur charges. Test streaming and
tool calls separately in your client.

Use a router key, never a provider OAuth token. Keep keys and snippets containing
them out of source control, screenshots, logs and shared shell history.

## Check a client key

Load `STYX_API_KEY` from your secret manager or a private shell environment, then
list the models available to that key:

```sh
curl --fail http://127.0.0.1:20128/v1/models \
  -H "Authorization: Bearer $STYX_API_KEY"
```

For a completion, replace `provider/model-id` with an exact ID from that response.
This sends real provider traffic and may incur charges:

```sh
curl --fail http://127.0.0.1:20128/v1/chat/completions \
  -H "Authorization: Bearer $STYX_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"provider/model-id","messages":[{"role":"user","content":"Reply with OK."}],"max_tokens":32,"stream":false}'
```

## Codex model discovery

Codex builds its model picker from its own catalog format, not from `/v1/models`.
Point `model_catalog_url` at StyxRouter to load the models your key may use:

```toml
# ~/.codex/styx.config.toml, selected with: codex --profile styx
model = "codex/gpt-6.1-terra"
model_provider = "styx"

[model_providers.styx]
name = "StyxRouter"
base_url = "https://router.example.com/v1"
model_catalog_url = "https://router.example.com/v1/codex/models"
env_key = "STYX_API_KEY"
wire_api = "responses"
```

To make StyxRouter the default instead, put the same settings in
`~/.codex/config.toml`. Codex ignores provider settings in a project's
`.codex/config.toml`. Verified with Codex CLI 0.179.0.

Codex refreshes its model picker about every five minutes on its own. When the
catalog changes, Codex refreshes after the next request that returns the new
catalog tag. If StyxRouter is still computing the tag, that may take one more request.

- `GET /v1/codex/models` applies the same API-key checks and model restrictions as
  `GET /v1/models`. Only chat models are included.
- Fixed-effort aliases such as `-high` are hidden from the picker when their base
  model is listed, to avoid duplicating the effort selector; they still work when
  named explicitly.
- Every entry carries Codex's generic fallback instructions
  ([licence](../apps/server/licenses/README.md)), not the per-model instructions
  Codex bundles for its built-in models.
- Models without a known context window or effort list are listed without them.
- A reverse proxy that forwards only listed paths must also forward
  `/v1/codex/models`; otherwise Codex receives 404 and uses fallback metadata.

## Antigravity Desktop

The native Antigravity App connects to StyxRouter as a client, independently of
the [upstream Antigravity profile](antigravity-profiles.md). We verified App
2.43.1 on Linux x64 against an isolated router with a simulated upstream,
including streaming and a `read_file` round trip. Orchestrator appeared in the
managed picker; we didn't run an Orchestrator task.

In **Connect tools → Antigravity Desktop**, enter the router root (including any
proxy prefix, without `/v1`; HTTPS outside loopback). Scope a router key to the
required models and `chat` (`POST /v1/chat/completions`). Choose a picker mode:

- **Discover chat models at launch** also requires `models` (`GET /v1/models`).
  The app requests a compact chat catalog scoped to its key. **Target model** only
  affects **Test connection**. If discovery fails, the picker may show Gemini
  defaults. Check the key and proxy or pin models instead.
- **Pin the target model and optional alternatives** skips discovery. Select the
  target first and enter any other allowed chat model IDs exactly, one per line.
  Pinning controls the picker only. The router checks permissions when you send
  a message. Choose a model with streaming and tool support for agent tasks.

Have the reverse proxy preserve `Authorization: Bearer <key>` and
`X-Styx-Client: antigravity-desktop` and forward SSE without buffering. The
client header selects the chat catalog; it grants no access.

Choose **Download launcher**. Inspect the Linux script and verify its destination
URL. Quit Antigravity fully, then run `bash styx-antigravity.sh` from the download
directory. Enter the key at the hidden prompt or supply `STYX_API_KEY` securely
in the environment. Use a dedicated client key: the app and subprocesses can
inherit its environment. Gateway mode replaces Google sign-in for this session.
Quit fully and launch normally to switch back.

**Managed devices:** The launcher stops if `/etc/antigravity/admin_settings.json`
exists. Merge **Managed gateway settings** into that file instead and supply
`AGY_LLM_GATEWAY_API_KEY` in the app environment. Neither generated file
contains a key. The per-user settings file alone didn't activate gateway mode
on this build. For pinned models, the JSON sets `provider` only for known
prefixes: `codex`/`openai` → `openai`, `claude`/`anthropic` → `anthropic`,
`gemini`/`google` → `google`. Back up the original managed settings before
merging. Restore them and remove the injected key to undo this setup.

## Endpoint conventions

Enter an HTTP(S) router root or a URL ending in `/v1`. The generator removes one
terminal `/v1` before adding protocol paths, preserving reverse-proxy prefixes.
Credentials, query strings, fragments, internal whitespace, and control characters
are rejected.

| Client | Generated contract | Official reference |
| --- | --- | --- |
| Claude Code | `ANTHROPIC_BASE_URL` is the router root; `ANTHROPIC_AUTH_TOKEN` supplies the gateway credential. Settings use an `env` object. | [Connect to a gateway](https://code.claude.com/docs/en/llm-gateway-connect), [gateway compatibility](https://code.claude.com/docs/en/llm-gateway-protocol) |
| Codex | `~/.codex/config.toml`: `model_provider`, `model_providers.styx`, `base_url` ending in `/v1`, `env_key`, `wire_api = "responses"`. | [Configuration reference](https://developers.openai.com/codex/config-reference/) |
| [Antigravity Desktop](#antigravity-desktop) | `AGY_LLM_GATEWAY_URL` is the router root; `AGY_LLM_GATEWAY_WIRE_PROTOCOL=openai`. Set `AGY_LLM_GATEWAY_MODELS` to pin IDs or leave it unset for discovery. | [Deploy a gateway](https://docs.cloud.google.com/gemini/enterprise/docs/ai-developer-tools/deploy-enterprise-gateway), [Connect to a gateway](https://docs.cloud.google.com/gemini/enterprise/docs/ai-developer-tools/connect-enterprise-gateway) |
| OpenCode | `opencode.json`: `provider.styx`, `@ai-sdk/openai-compatible`, `options.baseURL`, `models`, and a `styx/<model>` selection. | [Providers](https://opencode.ai/docs/providers/) |
| Hermes Agent | `model.provider: custom`, `model.default`, `model.base_url`, `model.key_env: STYX_API_KEY`; apply dotted settings using `hermes config set`, then launch with the exported secret. | [Providers](https://hermes-agent.nousresearch.com/docs/integrations/providers), [configuration](https://hermes-agent.nousresearch.com/docs/user-guide/configuration) |
| Factory Droid | `~/.factory/settings.json`: `customModels` entries with `model`, `displayName`, `baseUrl`, `apiKey: "${STYX_API_KEY}"`, `provider: "generic-chat-completion-api"`; export the key, run `droid`, select via `/model`. | [Custom models / BYOK](https://docs.factory.ai/cli/byok/overview) |
| Goose | `GOOSE_PROVIDER=openai`, `OPENAI_HOST` as origin, `OPENAI_BASE_PATH` as the relative prefixed `v1/chat/completions` path, `OPENAI_API_KEY`, and `GOOSE_MODEL`. This is not an OpenHands configuration. | [Providers](https://goose-docs.ai/docs/getting-started/providers/), [official documentation source](https://github.com/aaif-goose/goose/blob/main/documentation/docs/getting-started/providers.md?plain=1) |
| Aider | OpenAI-compatible API base and key; model name prefixed with `openai/`. | [OpenAI-compatible APIs](https://aider.chat/docs/llms/openai-compat.html) |
| Cursor and extensions | The displayed fields are connection parameters, not a universal IDE settings-file schema. Follow each extension's provider UI. Cursor documents server-side routing, so loopback and private tailnet-only URLs are not reachable by that relay. | [Cursor API keys](https://cursor.com/help/models-and-usage/api-keys) |

Hermes paths shown as `~/.hermes/config.yaml` describe the default profile. The
command example respects the active profile / `HERMES_HOME`. Do not write settings
to another profile. The exported `STYX_API_KEY` is session-scoped; persistence, if
wanted, belongs in the active profile's `.env` or approved secrets tooling, not as
plaintext in YAML. Use `hermes config set` rather than replacing the YAML file.

Factory's older `config.json` snake_case format is a migration source, not the
current editing target. Goose's provider documentation includes the
`OPENAI_BASE_PATH` prompt and `v1/chat/completions` default.

## Network exposure

Prefer loopback or a foreground SSH forward explicitly bound to loopback
(Ctrl-C stops it). The native server listens on `0.0.0.0`. Generating settings
does not start a tunnel. Check which routes you expose: a client API key does
not protect admin routes.

- **Cloudflare:** [Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)
  explicitly do not support SSE. They are not a streaming-agent solution. Named
  tunnel examples require an already-created tunnel, its real UUID and credentials
  path, and DNS routing; placeholders are not runnable production configuration.
- **Tailscale:** [Serve](https://tailscale.com/docs/reference/tailscale-cli/serve)
  is private to permitted tailnet clients; [Funnel](https://tailscale.com/docs/reference/tailscale-cli/funnel)
  is public. Use the actual `*.ts.net` HTTPS URL reported by status, not an arbitrary
  custom hostname. Review HTTPS/MagicDNS/policy prerequisites and the shown off
  commands before enabling either mode.
- **Caddy:** [reverse_proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)
  documents `flush_interval -1` for low-latency streaming. Default automatic HTTPS
  needs suitable DNS and reachable validation ports. Validate before applying.
- **Nginx:** [proxy module](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)
  documents `proxy_buffering off`; TLS examples still require real certificate/key
  files and renewal. Run `nginx -t` before applying a reviewed configuration.

## OAuth status evidence

The account row shows when a token expires, not whether it will refresh.
Missing or invalid timestamps show no expiry hint. Manual refresh depends on
server policy and account eligibility and may fail or be deferred.
