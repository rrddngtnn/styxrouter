# Client and harness connections

[Documentation](README.md) · [Authentication](configuration.md#panel-sessions-and-api-keys)

## Before connecting

For a local OpenAI-compatible client, use `http://127.0.0.1:20128/v1`, a scoped
router API key and an [exact model ID](model-naming.md). Remote clients need a
reachable HTTPS URL. Send `Authorization: Bearer <key>` even on `/v1/messages`;
`x-api-key` alone won't work.

Open **Connect tools → Clients**, click the current client and search by name
(for example, `Codex Desktop` or `agy CLI`). On narrow screens, expand
**Connection settings** to change the URL, enter an exact model ID or pick a
suggestion. Switch examples above the preview. Merge settings into existing
files rather than replacing them.

**Copy snippet** uses a placeholder wherever the example needs a key. If you
enter a key, **Copy with key** asks for confirmation and appears only where the
example can include it. **Test connection** asks before sending a real request
that may incur charges. It uses `/v1/messages` for Claude Desktop and Claude
Code, `/v1/responses` for both Codex clients and `/v1/chat/completions` for
other clients. Test streaming and tool calls separately in your client.

Use **Network** to prepare a tunnel or proxy example and apply its URL to the
client. **API reference** lets you search by client or endpoint, expand a row
and copy its URL. You can bookmark a client and example; connection fields and
search text stay out of the generated link.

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

## Claude Desktop

Use [Claude Desktop on 3P](https://claude.com/docs/third-party/claude-desktop/gateway)
with StyxRouter as the **Gateway**. The app uses the Anthropic Messages API.
Its profile is separate from Claude Code's `~/.claude/settings.json` and from
the Desktop MCP configuration. No additional launcher is required.

1. In **Connect tools → Clients → Claude Desktop**, check the router root,
   including any proxy prefix but without `/v1`. Use HTTPS outside loopback.
   Give the client key `chat` for `/v1/messages` and `models` for discovery.
2. Choose discovery or pin exact chat model IDs or combos. Choose a credential source below
   and **Download JSON**. The panel key field is for **Test connection** only;
   the download and the ordinary clipboard never include that key.
3. On the sign-in screen in Claude Desktop, choose **Help → Troubleshooting →
   Enable Developer Mode**, then **Developer → Configure Third-Party Inference**.
   In the configuration picker, choose **Import configuration…** and select
   `styx-claude-desktop.json`. Check the destination before supplying a key.
   If the form is managed, ask your administrator to update the profile.
4. With **Static API key**, replace `YOUR_STYX_KEY` in the app's **Gateway API
   key** field. Keep **Bearer** selected. Apply changes, restart and continue
   with the gateway. Continuing can send a real test message to the provider.
   Treat a profile exported *from Claude* as a secret; it can contain the key.

### Linux keyring

Instead of a static key, select **Linux keyring** on a machine with an unlocked
Secret Service keyring and `/usr/bin/secret-tool` (`libsecret-tools` on Debian
and Ubuntu). Run the **Store key** command from the panel in a terminal and enter
the key at the hidden prompt. Then import the **Gateway JSON** and relaunch.
Claude runs `secret-tool lookup` as its [credential helper](https://claude.com/docs/third-party/claude-desktop/credential-helper).
The attributes include the normalized router URL, so separate proxy prefixes
can use different keys. Running **Store key** again updates that entry. To
rotate the key, update it in the keyring and fully restart Claude. To remove
the entry, use your system keyring manager. The app can also request the
optional `/api/oauth/usage` endpoint; StyxRouter does not provide this usage view.

### Desktop model selection

- **Discover chat models at launch**: the app loads `GET /v1/models` with
  the client key. The target field only
  selects the panel test model. Forward `Authorization`, `X-Styx-Client`,
  `anthropic-version` and `anthropic-beta` through your reverse proxy and
  stream SSE without buffering.
  `X-Styx-Client: claude-desktop` selects a compact catalog with Desktop routing
  IDs and display names. It grants no access. The panel's suggestions use the panel
  catalog and do not establish what a particular key can call.
- **Pin the target model and optional alternatives**: set the default first and
  enter additional exact IDs, one per line. Use the IDs your router serves,
  such as `vendor/Org/claude-sonnet-4-6`, `codex/gpt-6.3-astra`, a Gemini
  route or a named combo. The list replaces discovery.
  The app can use a different model for its connection check.

Desktop filters raw GPT and Gemini IDs even in explicit lists. StyxRouter
keeps recognizable Claude IDs intact. For other chat routes it generates
client-specific `styx-claude-desktop-v1:` aliases. The prefix identifies the
client; the rest encodes the original ID. The display label uses the original
ID. No alias records, Claude capabilities or model tiers are assigned. Enter
the original ID in the panel, not the generated name. Use a matching StyxRouter
gateway and keep the client header in the profile. Before checking permissions
or routing Messages and token counts, the gateway restores the exact target.

On Claude Desktop 20.3155.2 for Linux x64, the picker displayed the original
GPT, Gemini, combo and custom route IDs in both discovery and pinned lists.
We switched from GPT to Gemini in both modes using disposable profiles and a
local gateway. Separate simulated upstream tests cover streaming, JSON and tool calls
through OpenAI Responses and Gemini. This is a StyxRouter compatibility feature;
test your own provider and client version before relying on it.

### Tool review and privacy

Use a trusted native Messages route for [provider tool reviews](https://claude.com/docs/third-party/claude-desktop/gateway-auto-mode).
Desktop can send `safeguards` even in Manual mode. The field can include
workspace paths, usernames, Git state and permission rules. StyxRouter redacts
review fields in structured log copies. Check how your proxy and provider log
requests, too.

On the native Anthropic API path, the router forwards negotiated review and
per-turn betas and preserves the provider's `safeguard_results` and tool IDs
in JSON and SSE. Desktop requests skip response replay and the legacy
classifier shortcut. If a review needs protocol translation or conflicts with
a web tool interception rule, the router returns HTTP 400. A successful
connection check does not verify Cowork, Auto mode or
provider support for reviews. Test those [requirements](https://claude.com/docs/third-party/claude-desktop/gateway-requirements)
with each intended upstream.

## Codex model discovery

**Codex Desktop** and **Codex CLI** share the same user configuration. Set
`model` and `model_provider` above the first TOML table and update the existing
`[model_providers.styx]` table if present. Choose a model ID allowed by your
key. Allow `models` for discovery and `chat` for Responses requests.

```toml
# ~/.codex/config.toml
model = "provider/model-id"
model_provider = "styx"

[model_providers.styx]
name = "StyxRouter"
base_url = "https://router.example.com/v1"
model_catalog_url = "https://router.example.com/v1/codex/models"
env_key = "STYX_API_KEY"
wire_api = "responses"
```

- **Desktop:** Make `STYX_API_KEY` available to the app. If it doesn't inherit
  your shell environment, use the **2 · .env** example in `~/.codex/.env`.
  Keep that file private (mode `600` on Unix) and outside the project. Fully
  restart the app and open a new Codex chat. We checked model discovery and a
  Responses turn with the bundled app-server 0.180.0-alpha.5.1 and a local fixture.
- **CLI:** Export `STYX_API_KEY` in your shell and run `codex`. For a separate
  CLI profile, use `~/.codex/styx.config.toml` and `codex --profile styx`.
  Don't put provider settings in a project's `.codex/config.toml`.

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

## Antigravity gateway

The Antigravity app and CLI connect directly to StyxRouter using the native
Enterprise Gateway, independently of the [upstream Antigravity profile](antigravity-profiles.md).

Use the router root, including any proxy prefix, without `/v1`. Use HTTPS outside
loopback. Allow `models` for discovery and `chat` for requests. A reverse proxy
must pass `Authorization: Bearer <key>` and `X-Styx-Client` and forward SSE
without buffering. The client header selects a compact chat catalog and grants
no access. Use a dedicated key: subprocesses may inherit the client's environment.

### Antigravity CLI

In **Connect tools → Clients → Antigravity CLI**, check the URL, then paste
**Copy snippet** into a terminal with `agy` on PATH and `STYX_API_KEY` set.
The command configures just that invocation. Leave **Target model** empty to
choose with `/model`, or enter an exact ID to start with `--model`.

```sh
AGY_LLM_GATEWAY_URL='https://router.example.com' \
AGY_LLM_GATEWAY_WIRE_PROTOCOL=openai \
AGY_LLM_GATEWAY_HEADERS='X-Styx-Client: antigravity-cli' \
AGY_LLM_GATEWAY_MODELS='' \
AGY_LLM_GATEWAY_API_KEY="${STYX_API_KEY:?Set STYX_API_KEY}" \
agy --no-server
```

To list the available models, change the last line to `agy --no-server models`.
The empty model list clears inherited pins for this command. `--no-server`
avoids attaching to a shared server with different settings. On managed devices,
confirm the destination before supplying a key: administrator settings take
precedence over the URL in the command.

The CLI uses OpenAI Chat Completions, including for Claude models routed by
StyxRouter. The [supported protocols](https://docs.cloud.google.com/gemini/enterprise/docs/ai-developer-tools/deploy-enterprise-gateway#supported-wire-protocols)
are `openai` and `genai`. We verified discovery, model selection and a streamed
reply with CLI 1.6.4 (Linux x64) against a simulated gateway.

### Antigravity Desktop

In **Connect tools → Clients → Antigravity Desktop**, choose a picker mode:

- **Discover chat models at launch** also requires `models` (`GET /v1/models`).
  The client requests a compact chat catalog scoped to its key. **Target model** only
  affects **Test connection**. If discovery fails, the picker may show Gemini
  defaults. Check the key and proxy or pin models instead.
- **Pin the target model and optional alternatives** skips discovery. Select the
  target first and enter any other allowed chat model IDs exactly, one per line.
  Pinning controls the picker only. The router checks permissions when you send
  a message. Choose a model with streaming and tool support for agent tasks.

Choose **Launcher → Download launcher**. Inspect the Linux script and verify its
destination URL. Run it from a terminal and enter the key at the hidden prompt
or supply `STYX_API_KEY` securely in the environment. Use a dedicated key: the
client and subprocesses can inherit its environment. Gateway mode replaces
Google sign-in for this invocation. Exit and launch normally to switch back.

Quit Antigravity fully, then run `bash styx-antigravity.sh` from the download
directory. We verified App 2.43.1 on Linux x64 against an isolated router with
a simulated upstream, including streaming and a `read_file` round trip.
Orchestrator appeared in the managed picker; we didn't run an Orchestrator task.

#### Managed devices

The Desktop launcher stops if `/etc/antigravity/admin_settings.json` exists. Merge
**Managed JSON** into that file instead and supply `AGY_LLM_GATEWAY_API_KEY`
in the client environment. Neither generated file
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
| [Claude Desktop](#claude-desktop) | Import the 3P gateway profile, then use a static key or the Linux keyring. Discover chat routes or pin model IDs and combos. | [Import configuration](https://claude.com/docs/third-party/claude-desktop/in-app-configuration), [Model picker](https://claude.com/docs/third-party/claude-desktop/models) |
| Claude Code | `ANTHROPIC_BASE_URL` is the router root; `ANTHROPIC_AUTH_TOKEN` supplies the gateway credential. Settings use an `env` object. | [Connect to a gateway](https://code.claude.com/docs/en/llm-gateway-connect), [gateway compatibility](https://code.claude.com/docs/en/llm-gateway-protocol) |
| [Codex Desktop and CLI](#codex-model-discovery) | `~/.codex/config.toml`: `model_provider`, `model_providers.styx`, `base_url` ending in `/v1`, `env_key`, `wire_api = "responses"`. | [Connect to a gateway](https://developers.openai.com/codex/enterprise/connect-to-a-gateway) |
| [Antigravity CLI](#antigravity-cli) | One terminal command uses the router root and API key with `AGY_LLM_GATEWAY_WIRE_PROTOCOL=openai`. Choose a model with `/model` or `--model`. | [CLI reference](https://antigravity.google/docs/cli/reference), [Connect to a gateway](https://docs.cloud.google.com/gemini/enterprise/docs/ai-developer-tools/connect-enterprise-gateway) |
| [Antigravity Desktop](#antigravity-desktop) | The launcher and managed JSON use the router root with the OpenAI protocol. Discover chat models or pin exact IDs. | [Deploy a gateway](https://docs.cloud.google.com/gemini/enterprise/docs/ai-developer-tools/deploy-enterprise-gateway) |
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
