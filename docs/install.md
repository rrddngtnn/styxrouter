# Install from source

[Documentation](README.md) · [Docker installation](../DOCKER.md)

## Requirements

- Git, OpenSSL, and Bun 1.4.3 (the Docker build version).
- A writable local directory with reliable SQLite locking. Do not share the
  database between hosts.

**Before starting**, restrict access with a firewall or isolated network. The
server binds `0.0.0.0:20128` even if you set `HOST`. To change the port, set
`PORT`. For remote use, see [reverse proxy configuration](reverse-proxy-origin-security.md).

## Build and configure

```sh
git clone https://github.com/rrddngtnn/styxrouter.git
cd styxrouter
bun install --frozen-lockfile
bun run panel:build
cp docker.env.example apps/server/.env
chmod 600 apps/server/.env
```

In `apps/server/.env`, set the [password and three secrets](../README.md#prepare-the-environment)
and add `DATA_DIR` with an absolute path dedicated to this installation.
See [configuration](configuration.md) for storage settings.

From the repository root, start the server with Bun:

```sh
bun run server:start
```

The script changes to `apps/server`, where Bun loads `.env` and runs
`server/styx.ts`. Leave it running and skip to [First connection](#first-connection).

## Running with Node.js (optional)

If Bun cannot start on your CPU, use Node.js `>=22.22.2 <23` or `>=24.0.0 <27`
with `node:sqlite` and `@hono/node-server`. Prepare the same checkout and
`apps/server/.env` as above. You can build the panel on another machine and
copy `apps/panel/dist` to the same path here. `apps/server/panel` links to it.

Run these commands from the repository root in place of the Bun server install
and start commands:

```sh
npm --prefix apps/server install --omit=dev --omit=optional
npm run server:start:node
```

Omitting optional packages avoids native binaries that may require newer CPU
instructions. The Node script loads `.env` from `apps/server` and runs
`bin/styxrouter.ts` through `tsx`.

## First connection

Check <http://127.0.0.1:20128/api/health> for `"ok":true`, then follow
[Send your first request](../README.md#send-your-first-request) in a second
terminal. Adjust both URLs if you changed `PORT`.

The server hashes `INITIAL_PASSWORD` on first use. Change the saved password
in the panel; editing `.env` won't overwrite it.

## Development and updates

Use disposable data and credentials for [development](../CONTRIBUTING.md).
Rebuild the panel after UI changes. Before upgrading, review migrations and
create a backup. The [database and v0.5.0 migration notes](../DOCKER.md#persistence-and-updates)
also apply to source installs.

There is no published npm package. The npm commands above use the local checkout.
