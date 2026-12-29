# StyxRouter

[![CI](https://github.com/rrddngtnn/styxrouter/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/rrddngtnn/styxrouter/actions/workflows/ci.yml)
[![Docker](https://github.com/rrddngtnn/styxrouter/actions/workflows/release.yml/badge.svg?branch=main)](https://github.com/rrddngtnn/styxrouter/actions/workflows/release.yml)
[![Release](https://img.shields.io/github/v/release/rrddngtnn/styxrouter)](https://github.com/rrddngtnn/styxrouter/releases)

Use your Codex, Claude, and other AI accounts from compatible coding tools
through one self-hosted endpoint. StyxRouter speaks the OpenAI and Anthropic
APIs, can rotate between accounts, and gives you a panel to manage keys and models.

![StyxRouter panel](docs/images/panel.png)

- Connect accounts with OAuth or API keys, depending on the provider.
- Give each tool its own router key and limit which models it can use.
- Use OpenAI Chat Completions, OpenAI Responses, or Anthropic Messages without
  putting provider credentials in your tools.
- Generate client settings in the panel under **Connect tools**.

## Quick start

For the `linux/amd64` image, you'll need Docker, Git, OpenSSL, and curl.
For other setups, see [Compose](DOCKER.md#build-locally-with-compose) or
[install from source](docs/install.md).

### Prepare the environment

```sh
git clone https://github.com/rrddngtnn/styxrouter.git
cd styxrouter
cp docker.env.example .env
chmod 600 .env
```

In `.env`, replace `INITIAL_PASSWORD` with a long, unique password. Run
`openssl rand -hex 32` three times and use a different result for each of
`JWT_SECRET`, `API_KEY_SECRET`, and `STORAGE_ENCRYPTION_KEY`.

Keep `.env` private and back up `STORAGE_ENCRYPTION_KEY` separately. Without
that key, saved encrypted credentials are unreadable. If encryption is missing
or fails, credentials can be stored in plaintext. See [security](SECURITY.md).

### Start the router

```sh
docker run -d --name styxrouter \
  --restart unless-stopped \
  -p 127.0.0.1:20128:20128 \
  --env-file .env \
  -v styx-data:/data \
  ghcr.io/rrddngtnn/styxrouter:v0.5.17
```

This publishes the router only on this machine. For other devices, follow
[remote access](DOCKER.md#remote-access) rather than exposing the port directly.

### Send your first request

1. Open <http://127.0.0.1:20128/panel/> and sign in with `INITIAL_PASSWORD`.
2. In **Providers**, choose a provider and follow its sign-in or API key prompts.
   Copy the full ID of a chat model from its model list.
3. In **API Keys**, select **Create key**. Copy the new router key and restrict
   it to the models your tool needs.
4. In Bash, paste the router key at the hidden prompt. Replace `provider/model-id`
   below with the ID you copied. This request and panel model tests use your
   provider account and may incur charges.

```bash
read -rs -p 'Router API key: ' STYX_API_KEY; echo
export STYX_API_KEY
```

```sh
curl --fail-with-body http://127.0.0.1:20128/v1/chat/completions \
  -H "Authorization: Bearer $STYX_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"provider/model-id","messages":[{"role":"user","content":"Reply with OK."}],"max_tokens":32,"stream":false}'
```

Look for the reply in `choices[0].message.content`. If the request fails, see
[troubleshooting](docs/troubleshooting.md).

## Connect your coding tool

Use the same shell with `STYX_API_KEY` exported and replace `provider/model-id`
with your model ID. See the [client guide](docs/harness-connections.md) for
profiles, remote URLs, and other tools.

In **Connect tools → Clients**, search for your tool and open **Connection
settings** to customize its examples. On mobile, the settings fold away so you
can copy the selected example directly.

**[Antigravity CLI](docs/harness-connections.md#antigravity-cli):** Select
**Antigravity CLI**, check the router URL and paste the command in the shell
where you set `STYX_API_KEY`. Choose a model with `/model`.

**[Antigravity Desktop](docs/harness-connections.md#antigravity-desktop):**
Choose discovery or pin chat models, then download the Linux launcher. Quit the
app fully and run `bash styx-antigravity.sh` from the download directory.

**[Codex Desktop and CLI](docs/harness-connections.md#codex-model-discovery):**
Merge these settings into `~/.codex/config.toml`. For Desktop, make `STYX_API_KEY`
available to the app and restart it. For the CLI, run `codex` in the same shell.

```toml
model = "provider/model-id"
model_provider = "styx"

[model_providers.styx]
name = "StyxRouter"
base_url = "http://127.0.0.1:20128/v1"
model_catalog_url = "http://127.0.0.1:20128/v1/codex/models"
env_key = "STYX_API_KEY"
wire_api = "responses"
```

**[Claude Desktop](docs/harness-connections.md#claude-desktop):** Download the
gateway JSON from **Connect tools → Clients → Claude Desktop**. Import it in
**Configure Third-Party Inference** and supply a router key in the app or via
the Linux keyring. Discover chat routes or pin exact model IDs and combos.
StyxRouter creates Desktop routing aliases for non-Claude targets. Translated
routes cannot handle provider tool reviews.

**Claude Code:** Use the router root without `/v1`.

```sh
ANTHROPIC_BASE_URL=http://127.0.0.1:20128 \
ANTHROPIC_AUTH_TOKEN="$STYX_API_KEY" \
ANTHROPIC_MODEL='provider/model-id' claude
```

## Documentation

- [Docker, backups, and upgrades](DOCKER.md) · [Changelog](CHANGELOG.md)
- [Configuration](docs/configuration.md) · [Model naming and routing](docs/model-naming.md)
- [All guides](docs/README.md) · [Contributing](CONTRIBUTING.md)
- [Report an issue](https://github.com/rrddngtnn/styxrouter/issues) with a redacted example, or follow the [security policy](SECURITY.md) for sensitive reports.

## License

StyxRouter's own code is under the [MIT licence](LICENSE). Adapted code keeps
its original terms, and brand assets are licensed separately. See [CREDITS.md](CREDITS.md).

## Credits & lineage

StyxRouter derives from [OmniRoute](https://github.com/diegosouzapw/OmniRoute)
and includes attributed ports from [9Router](https://github.com/decolua/9router)
and other projects. The Z.ai integration uses client identity and plan taxonomy
from [ZCode](https://zcode.z.ai).
