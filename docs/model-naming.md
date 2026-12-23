# Choose a model and reasoning effort

[Documentation](README.md) · [Client connections](harness-connections.md)

1. [List models with your router key](harness-connections.md#check-a-client-key).
   Copy the exact `id` into your client's model setting, including the provider
   prefix. For example, use `codex/gpt-6.1-terra`, not `GPT-6.1 Terra (Codex)`.
2. **If your client has an effort selector**, use the base ID and choose a level
   from `capabilities.effort_tiers` for that model.
3. **If your client only accepts a model ID**, copy a listed fixed-effort alias
   such as `codex/gpt-6.1-terra-high` for `high` effort. Look for `fixed_effort`
   in the capabilities. Not every selectable level has a matching alias.

## Which levels apply?

- **Codex:** The model and account determine which levels you see. Some models
  go beyond `xhigh` to `max`, `ultra` or `persistent`. On `codex/gpt-6.1-terra`,
  both `-max` and `-ultra` send `max` upstream.
- **Claude:** Look for `low`, `medium` and `high`. Some models also support
  `xhigh`. The router generates `-max` aliases only for supported models on
  direct Claude providers.

Don't guess from the ending: `qwen3.7-max` is a model name. If an active Codex
account lists a literal ID that looks like an effort alias, the literal ID wins.

## What the catalogs show

| Where | What to look for |
| --- | --- |
| **Models** and `GET /v1/models` | The configured catalog. The default API listing includes fixed-effort aliases. Use your client key to see its selection. |
| `GET /v1/models?effort=compact` | Base models with effort choices, without separate fixed-effort and `no-think/` aliases. |
| [Codex picker](harness-connections.md#codex-model-discovery) | Chat models. The picker hides effort aliases when it also lists the base. |
| **Models** → provider inventory | A partial view by provider, including inactive and historical entries. Use it to compare inventories. |

The default provider `context_length` of 1,000,000 is a router display value,
not the provider's input limit.

A listing doesn't confirm that a request will succeed. If an account's model
list is stale, refresh it with **Fetch Models**. To check inference, [test the
model](configuration.md#test-a-model-in-the-panel). Provider charges may apply.

For routing rules and sync details, see the [model naming contract](contributing/model-naming-contract.md).
