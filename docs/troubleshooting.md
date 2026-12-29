# Troubleshooting and support

[Documentation](README.md) · [Configuration](configuration.md)

## Server does not start

For Docker, inspect `docker logs styxrouter`; for Compose, use
`docker compose logs styx`. Source startup runs in the foreground with
`bun run server:start`. Check that the data directory is writable, disk space is
available, and port `20128` is free. A permission error can redirect storage to
the user's default directory; inspect startup warnings.

Use Bun 1.4.3 and `bun install --frozen-lockfile` for source installs. File-backed
sql.js is deliberately unsupported; use a native synchronous SQLite driver.
The native listener binds `0.0.0.0`; a `HOST=127.0.0.1` setting does not restrict it.

## Health works but the panel does not

Open `/panel/` with the trailing slash. Source installs need
`bun run panel:build`; a running server does not build the panel. Health only
checks the HTTP host, not provider credentials or successful inference.

## Intermittently slow panel

In the browser Network tab, compare the HTML, versioned JS/CSS, session check
and API requests. Only cache successful, content-hashed panel bundles at the
proxy. Keep HTML and API responses out of the proxy cache. Serve compressed
bundles with `Vary: Accept-Encoding`. If an open tab references a retired
chunk, reload it to fetch the current HTML.

Compare the reverse proxy's request time and upstream header time against
`GET /api/process-health/latency` in a signed-in administrator session. This
uncached endpoint reports timer lateness sampled every 250 ms over the last
minute, the process peak, stalls of at least 500 ms, and per-view analytics
timings and cache counts. A stall warning in the service log is rate-limited
to once a minute. A delayed timer alone does not identify a particular query.

Overview requests use `view=overview` for summary, daily totals and the six
top models. Usage keeps the full report. Successful analytics responses include
`Server-Timing` and `X-StyxRouter-Analytics-Cache`. Results are cached in the
process for at most 30 seconds; local usage, pricing and settings changes and
external SQLite commits invalidate them. No persistent schema change is needed.

## Login fails

Check `JWT_SECRET` and use the saved panel password. `INITIAL_PASSWORD` only
sets the first password. If you're signed in, change it in the panel.
For local HTTP, leave Secure cookies off. For HTTPS, check the proxy and cookie
settings. If login is rate limited, wait for `Retry-After` before retrying.

There is no documented offline password-reset or database-restore procedure.
Do not delete the database to work around login problems.

## Model test returns 403 or 429

- **403:** Sign in and check the browser Origin. Behind a TLS proxy, set
  `STYX_TRUSTED_PUBLIC_ORIGIN` to the exact public HTTPS origin without a
  trailing slash, then restart or recreate the server. Forwarded headers alone
  won't work. Use the public URL rather than direct HTTP. See [origin checks](reverse-proxy-origin-security.md).
- **429:** For `probe_busy` or `probe_cooldown`, follow `Retry-After`. Only one
  test can run per process, with five seconds between starts.
  `inference_rate_limited` means the inference path returned 429 instead.

## Client returns 401 or a model is unavailable

Use a router API key, not the panel password or a provider token. Send it as
`Authorization: Bearer <key>`. Check whether it is active and whether its model,
connection, or quota restrictions permit the request.

For a missing model, [list models with that key](harness-connections.md#check-a-client-key)
and copy the exact ID. Check that the account is active, its credentials are
valid and the provider grants access. Refresh stale account catalogs: a nonempty
list still restricts routing until refreshed. **Test model** checks the panel
session's route; **Connect tools** tests the client key. Both can incur charges.

If requests to models under the `9router/` or `nr/` providers return
`400 unsupported_provider`, the embedded 9router integration was retired in
v0.5.0. Remove or replace those legacy connections and any combos that
reference them; the database rows are retained but the providers no longer
resolve.

## Streaming stalls

Try the same request locally. If only the proxy stalls, check buffering and
timeouts at each hop. See [client networking](harness-connections.md#network-exposure)
for streaming settings, tunnel limitations and public exposure risks.

## Backup or credential problems

Check free space for the snapshot and [backup headroom](configuration.md#backups).
Do not delete SQLite sidecars. Restore is unsupported. Preserve the original
`STORAGE_ENCRYPTION_KEY` separately: losing it makes encrypted credentials unreadable.

## Corrupt API key quota policy

A key whose `allowed_quotas` is malformed is denied, and quota pool deletion fails
until it is repaired. Send `PATCH /api/keys/:id` with
`{"allowedQuotas":["__quota_access_revoked__"]}`. This disables the key and lets the
deletion proceed; reactivate the key separately.

## Get help

[Open an issue](https://github.com/rrddngtnn/styxrouter/issues) for non-sensitive
bugs or usage questions. Include the image tag or commit, OS/architecture,
installation method, affected endpoint, status code, and a minimal redacted
reproduction. State whether the problem occurs locally or only through a proxy.

Never attach `.env`, API keys, OAuth tokens, cookies, database files, or raw
provider responses containing private data. See [SECURITY.md](../SECURITY.md)
before reporting a vulnerability. Contributions follow
[CONTRIBUTING.md](../CONTRIBUTING.md).
