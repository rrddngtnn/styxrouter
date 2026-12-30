# Configuration and authentication

[Documentation](README.md) · [Install](install.md)

## Environment files

For Docker, copy `docker.env.example` to the repository-root `.env`; Compose
uses `env_file`, while `docker run` needs `--env-file .env`. For source startup,
copy it to `apps/server/.env`, where `server:start` runs. Restart the server or
recreate the container after changing its startup environment.

Use the small Docker template for onboarding. The larger upstream
`apps/server/.env.example` includes settings for code paths not mounted by the
Hono host; it is not a list of features enabled in this server.

| Setting | Purpose |
| --- | --- |
| `INITIAL_PASSWORD` | Bootstrap panel password, persisted as a bcrypt hash. Does not replace an existing saved password. |
| `JWT_SECRET` | Signs panel sessions. Missing or blank values prevent login; changing it invalidates existing sessions. |
| `API_KEY_SECRET` | Used to generate and validate machine-format router API keys. Keep it stable while those keys exist. |
| `STORAGE_ENCRYPTION_KEY` | Used to derive the provider-credential encryption key. Generate a separate 64-character hex value and preserve it. |
| `PORT` | Native HTTP port; default `20128`. Does not change the `0.0.0.0` binding. |
| `DATA_DIR` | Data location; Docker sets `/data`. Use an absolute writable path for source installs. |
| `STYX_DB_WORKER` | Set to `0` at startup to run SQLite jobs on the main connection. The worker is enabled by default when supported. |
| `STYX_TRUSTED_PUBLIC_ORIGIN` | Exact canonical public HTTPS origin for management-write origin checks and proxied panel model tests. |
| `AUTH_COOKIE_SECURE` | Set to `true` for Secure session cookies on HTTPS deployments. Do not enable it for plain HTTP local login. |

Generate each secret separately with `openssl rand -hex 32`; use a long unique
password rather than the template value. Restrict environment-file permissions
and keep secrets out of Git, logs, and issue reports.

## SQLite worker

StyxRouter starts one database thread on demand. It uses the existing
`DATA_DIR/storage.sqlite` file for conversation matching and turn writes,
usage receipts and their token counters, call-log summaries, and the analytics
and provider-by-date reports. Reports open read-only connections. Memory
databases, caller-owned transactions, and drivers other than `bun:sqlite` or
`node:sqlite` run inline, as do drivers without transaction-state reporting.

The thread runs one job at a time. It accepts up to 16 jobs including the
active one, with an estimated 8 MiB total input budget. Each connection has
an 8 MiB SQLite page-cache target and a 2-second busy timeout. These are not
limits on total process memory or query time. A job has a 120-second deadline
including its wait. A native call may finish later; the router waits for the
old thread to exit before replacing it and never retries an uncertain commit.

If the queue fills, uncached reports return `503` with `Retry-After: 2`.
Conversation tracking is best-effort; chat can continue without a tracked ID.
Usage and call-log writes that cannot enter the queue use the main connection
before dispatch. A completed chat's usage row and token counters commit
together; policy checks wait for outstanding receipts for the same key.

With a panel session, check `GET /api/process-health/latency` → `databaseWorker`.
`starts`, `completed`, `failed`, `timeouts`, `rejected` and `inlineWrites`
(overflow writes) are process counters. `running`, `queued` and `estimatedBytes`
show the current backlog. `lastMs` and `maxMs` include queue time for completed
jobs. Compare these with `eventLoop` delays. A request that needs a result can
still wait for the disk or another writer. Authentication, routing, policy
reads, pricing, response formatting and maintenance still run on the host.

## Panel sessions and API keys

The panel authenticates with a password and an HTTP-only session cookie.
Management APIs require that session except for public health and auth routes.
Client inference at `/v1/chat/completions`, `/v1/messages`, and `/v1/responses`
requires a router key in `Authorization: Bearer <key>`. A session alone cannot
call those routes. `GET /v1/models` accepts a valid key or, for panel use, a
session without a key. An invalid supplied key is not replaced by session access.
Model, connection, and usage policies still apply to client keys.

## Account priority and routing

In **Routing → Failover & Aliases**, choose the global **Account fallback
strategy**. The override list links to providers with their own settings. In
**Providers → Accounts**, choose **Inherit global** and **Save strategy** to
remove both the provider strategy and its local round-robin sticky limit.
Deleting a custom provider also removes its override.

For a provider with multiple accounts, click a rank to enter a position, use
the arrows to move one position, or use the account menu to move to the top or
bottom. Ranks start at 1 and include disabled accounts and both OAuth and API
keys, even when a search or filter hides them. Moving an account keeps the
other accounts in order and does not switch strategies.

If stored ranks are missing, duplicated or invalid, open **Preview priority
changes** before choosing **Repair priorities**. The preview covers the whole
provider, including rows hidden by a filter. Repair assigns consecutive ranks
in the current order. It does not enable accounts or change credentials. If
someone changes the order after your preview, review the refreshed list first.

With `priority`, a new session prefers the first eligible account. Existing
sessions can keep their account. Explicit pins, key restrictions, model
availability, quota, cooldowns, pacing and capacity can change which account
serves a request. The order of models in a combo is a separate setting.

Use **Routing → Combos → Dry run** to preview account selection without a
client session or an upstream request. It uses local state and cached quotas
without advancing rotation. Where a choice depends on live routing, the preview
lists candidates instead of predicting a winner. Use **Decision Trace** to
inspect recent routing decisions in the current server process.

## Codex Fast mode

Codex Fast mode asks the upstream for faster processing at a higher price. It is
off by default and has nothing to do with account priority or failover.

A client requests it with `"service_tier": "fast"` in the request body.
`"priority"` means the same thing. You can also set it for all requests in
**Models → Thinking & Modality Defaults**: turn on **Override Codex speed (Fast
mode)** and choose **Fast** as the **Codex speed**.

The first of these that applies decides the speed:

1. The client's own `service_tier`, whatever its value.
2. The panel override. Fast and Flex apply only to eligible models. Choosing
   **Standard** ignores account defaults for every model.
3. The account's default service tier, if one is stored.

By default the override applies Fast to `gpt-6.3-astra`, `gpt-6.2-astra`,
`gpt-6.2-sol`, `gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-6-astra`, `gpt-6-sol`,
`gpt-6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`, `gpt-5.5` and
`gpt-5.4`, including their reasoning effort aliases. It does not include `-pro`
models. Flex covers the same list except `gpt-6.3-astra`, `gpt-6.2-astra` and
`gpt-6.2-sol`. These limits apply to the override only: a client value or account
default is sent for any model.

Estimated cost is twice Standard for Fast (2.5 times for `gpt-5.5`) and half for
Flex. The panel has no control for account default tiers. The upstream can process a Fast request at Standard speed. When it reports
that, **Usage** counts the request as Standard and **Decision Trace** notes that
Fast was requested.

## Test a model in the panel

Use **Test model** in the provider workspace to send a short prompt with your
panel session. No router key is required. **This can incur provider charges.**
To check a specific account, use **Test Model** on its row. The test uses the
selected account and model without fallback or cached responses. It shows a
short output, finish reason, time and usage when available. Results stay in
panel memory; the router does not save probe content in call logs.

The test requires a matching browser Origin. See [troubleshooting](troubleshooting.md#model-test-returns-403-or-429)
if the request is refused.

## Reverse proxies

For a public URL such as `https://router.example`, set:

```dotenv
STYX_TRUSTED_PUBLIC_ORIGIN=https://router.example
AUTH_COOKIE_SECURE=true
```

Use your actual origin, with no trailing slash or path. Non-default ports belong
in the origin. Empty, noncanonical, or invalid values reject session-authenticated
management writes. Forwarded headers do not establish a trusted origin. Direct
HTTP browser writes will not match a configured HTTPS origin.

The general management-write check permits requests without Origin for non-browser
compatibility; the model probe always requires it. These checks are not a complete
CSRF defense and do not protect backend network access. See
[origin-check details](reverse-proxy-origin-security.md).

## Storage and encryption

Without `DATA_DIR`, storage normally uses `~/.styx`; an existing legacy directory
takes precedence, and Windows or explicit `XDG_CONFIG_HOME` changes the default.
An unwritable explicit path can fall back to the user default on permission errors;
check startup warnings rather than assuming the intended path was used.

Credential fields use AES-256-GCM when key derivation and encryption succeed.
Missing keys or encryption errors can store plaintext. Setting a key does not
prove that existing data was migrated or every write is encrypted. Preserve the
original key separately from database backups; losing it makes encrypted fields
unreadable. See [SECURITY.md](../SECURITY.md).

Persistent storage needs `bun:sqlite`, `better-sqlite3`, or `node:sqlite`.
File-backed sql.js is disabled; its in-memory mode is not persistent storage.
Do not share a SQLite database between hosts or place it on a filesystem without
reliable locking.

## Codex token refresh

Set `STYX_BLOCK_CODEX_REFRESH=1` on every server process to stop Codex refresh-token
exchange, for example for accounts that another application also refreshes. Existing
access tokens keep working until they expire.

## Runtime diagnostics

Settings → Health & Versions shows the active runtime, SQLite driver and backup scheduler for the responding process. The server release defaults to its package version. Release images supply `STYX_VERSION` and `STYX_REVISION` (shown as a short commit hash). A supervisor can supply `STYX_RESTART_COUNT` as a nonnegative integer at launch; a dash means unavailable, not zero. The panel build uses its own package version and the loaded asset hash when available.

## Backups

| Setting | Default | Effect |
| --- | --- | --- |
| `STYX_BACKUP_INTERVAL_HOURS` | `24` | Scheduled backup interval; `0` disables scheduling. The scheduler checks hourly. |
| `STYX_BACKUP_KEEP` | `7` | Number of scheduled backups retained; manual backups are not pruned by this setting. |
| `STYX_BACKUP_MIN_FREE_MB` | `512` | Minimum free-space headroom in addition to snapshot space requirements. |

Backups are created under `DATA_DIR/db_backups` and checked for SQLite integrity.
Creation and listing are supported; restoration is not. Do not replace a database
or delete WAL/SHM files manually.
