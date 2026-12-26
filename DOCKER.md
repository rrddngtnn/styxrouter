# Running with Docker

## Published image

Follow the [Docker quick start](README.md#quick-start) to run
`ghcr.io/rrddngtnn/styxrouter:v0.5.11` on `linux/amd64` and send a request.
There is no published ARM64 image. Pin a version or digest for predictable
updates; `latest` tracks approved releases from `main`.

Check startup with:

```sh
docker logs styxrouter
curl --fail http://127.0.0.1:20128/api/health
```

To change the host port, use a mapping such as `127.0.0.1:8080:20128` and
open <http://127.0.0.1:8080/panel/>. Leave `PORT` at its default unless you
also change the container port on the right.

## Build locally with Compose

[Prepare the environment](README.md#prepare-the-environment), then run these
commands from the repository root instead of using `docker run`:

```sh
docker compose up -d --build
docker compose logs styx
```

Compose builds `styxrouter:local` from your checkout, including the panel.
The `styx` service reads `.env` and runs as `bun`. Only `linux/amd64` is
release-tested. Continue with [your first request](README.md#send-your-first-request).

## Persistence and updates

Keep the volume mounted at `/data`. It holds the database and `db_backups`.
The quick start uses `styx-data`; Compose normally prefixes the volume name
with the project name. Removing the container or running `docker compose down`
keeps the volume. **`docker compose down -v` deletes it and its backups.**

By default the router keeps seven scheduled backups, one every 24 hours.
Before upgrading, create a manual backup in the panel, preserve `.env`, and
review [release notes](CHANGELOG.md) and migrations. There is no supported
safe restore command. Do not replace a live database or delete its WAL/SHM
files. Reverting the image does not undo database migrations.

**Upgrading from before v0.5.0?** Replace embedded `9router` or `nr`
connections and update any combos using them. Their rows remain in the database,
but requests return `400 unsupported_provider`. The listener on `20130` and
`NINEROUTER_*` / `EMBED_WS_PROXY_*` settings were removed.

For a quick-start installation, pull the target image before removing the old container:

```sh
docker pull ghcr.io/rrddngtnn/styxrouter:v0.5.11 &&
  docker stop styxrouter && docker rm styxrouter
```

Repeat [Start the router](README.md#start-the-router) with the same volume and
`.env` and the tag you pulled. For Compose, update your checkout and repeat
`docker compose up -d --build` from the same project directory.

## Remote access

Place a TLS reverse proxy in front of the loopback mapping. Set
`STYX_TRUSTED_PUBLIC_ORIGIN` to your canonical HTTPS origin and restrict backend
access. See [reverse proxy origin checks](docs/reverse-proxy-origin-security.md)
and [client networking](docs/harness-connections.md#network-exposure).

Cloudflare Workers cannot run this server: it needs writable SQLite storage and
Bun APIs. A tunnel is a separate deployment choice; Cloudflare Quick Tunnels do
not support SSE. See [troubleshooting](docs/troubleshooting.md) for startup,
authentication, and streaming failures.
