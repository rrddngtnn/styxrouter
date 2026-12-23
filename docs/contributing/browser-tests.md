# Browser and panel tests

[Documentation](../README.md) · [Model test contract](model-naming-contract.md#dashboard-model-test)

Run these commands from the repository root.

## Account model test

The synthetic browser-to-Hono regression is
`bun run server:test tests/account-model-browser-integration.test.ts`. It requires
`PLAYWRIGHT_MODULE` (an absolute Playwright module path) and `CHROMIUM_PATH`;
without those dependencies it is explicitly skipped. Set `STYX_BROWSER_TMPDIR`
to a short disposable directory if Chromium's Unix socket path would be too long.
It uses normal fixture login, the real account dialog and Hono probe route, and a
fetch-fenced synthetic upstream, never production credentials.

## Client settings and OAuth hints

Use the repository's isolated runner (direct `bun test` is intentionally blocked):

```sh
bun apps/server/scripts/test-isolated.ts \
  "$PWD/apps/panel/tests/tools-ui.test.tsx" \
  "$PWD/apps/panel/tests/oauth-expiry-ui.test.tsx" \
  "$PWD/apps/panel/tests/provider-cards.test.tsx"
bun run panel:typecheck
```

These checks cover generated configuration, shell quoting, URL validation, and
expiry hints.
