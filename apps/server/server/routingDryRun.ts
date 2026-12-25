import { hydrateCodexQuotaCacheForRequest, isQuotaExhaustedForRequest } from "../src/domain/quotaCache.ts";
import { accountPolicy, planAccountChoice } from "../src/domain/accountRouting.ts";
import { getConnectionRoutingTags, normalizeRoutingTags } from "../src/domain/tagRouter.ts";
import { getComboStepTarget, normalizeComboModels } from "../src/lib/combos/steps.ts";
import { getComboByName } from "../src/lib/db/combos.ts";
import { getDbInstance } from "../src/lib/db/core.ts";
import { getExclusiveLeaseConnectionIds } from "../src/lib/db/apiKeys.ts";
import { readExclusiveLeaseOccupancy } from "../src/lib/db/exclusiveConnectionLeases.ts";
import { getRawProviderConnections } from "../src/lib/db/providers.ts";
import { toProviderConnection } from "../src/lib/db/providers/lazyConnectionView.ts";
import { getSettings } from "../src/lib/db/settings.ts";
import { isProviderBlockedByIdOrAlias } from "../src/shared/utils/noAuthProviders.ts";
import { deleteCallLogsBefore } from "../src/lib/usage/callLogRotation.ts";
import { cooldownUntilMs } from "../open-sse/services/accountFallback.ts";
import { getCreditsMode } from "../open-sse/services/antigravityCredits.ts";
import { parseModel } from "../open-sse/services/model.ts";
import {
  canResetBackoff, compareP2CConnections, evaluateQuotaLimitPolicy, getProviderSearchPool,
  orderEligibleAccounts, prepareAccountChecks, providerCanUseSyntheticNoAuthFallback,
} from "../src/sse/services/auth.ts";

export interface DryRunCandidate {
  id: string;
  name: string | null;
  eligible: boolean;
  reason: string;
  tags: string[];
  priority: number | null;
}

export interface DryRunStepResult {
  stepIndex: number;
  rawTarget: string;
  provider: string;
  model: string;
  accountStrategy: string;
  overridden: boolean;
  requiresLiveRouting?: boolean;
  eligibleCount: number;
  selectedAccountId: string | null;
  selectedAccountName: string | null;
  candidates: DryRunCandidate[];
}

export interface DryRunSimulationResult {
  target: string;
  isCombo: boolean;
  strategy: string;
  winner: {
    stepIndex: number;
    rawTarget: string;
    provider: string;
    model: string;
    accountId: string;
    accountName: string | null;
  } | null;
  steps: DryRunStepResult[];
}

export async function simulateRoutingDryRun(input: {
  target: string;
  tag?: string | null;
}): Promise<DryRunSimulationResult> {
  const rawTarget = input.target.trim();
  const requiredTag = input.tag?.trim().toLowerCase() || null;
  const combo = (await getComboByName(rawTarget)) as {
    name: string;
    strategy?: string;
    models?: unknown[];
  } | null;

  const stepEntries = normalizeComboModels(combo ? combo.models : [rawTarget]);
  const [allConnections, settings, managed] = await Promise.all([
    getRawProviderConnections({}, undefined, undefined, [
      "id", "provider", "name", "priority", "is_active", "auth_type", "test_status", "token_expires_at", "expires_at",
      "rate_limited_until", "provider_specific_data", "last_used_at", "backoff_level", "consecutive_use_count",
      "project_id", "error_code", "last_error_type", "last_error_source", "last_error",
    ]),
    getSettings(),
    getExclusiveLeaseConnectionIds(),
  ]);
  const byProvider = new Map<string, typeof allConnections>();
  for (const row of allConnections) {
    const id = String(row.provider);
    if (!byProvider.has(id)) byProvider.set(id, []);
    byProvider.get(id)!.push(row);
  }

  const now = Date.now();
  const steps: DryRunStepResult[] = [];
  let winner: DryRunSimulationResult["winner"] = null;

  for (const [idx, stepEntry] of stepEntries.entries()) {
    const stepStr = getComboStepTarget(stepEntry) ?? "";
    const parsed = parseModel(stepStr);
    const pool = await getProviderSearchPool(parsed.provider || "unknown");
    const resolvedProvider = pool.policyId;
    const resolvedModel = parsed.model || stepStr;
    const policy = accountPolicy(settings, resolvedProvider);
    if (stepEntry.kind !== "model" || !parsed.provider) {
      steps.push({ stepIndex: idx + 1, rawTarget: stepStr, provider: resolvedProvider, model: resolvedModel,
        accountStrategy: policy.strategy, overridden: policy.overridden, requiresLiveRouting: true,
        eligibleCount: 0, selectedAccountId: null, selectedAccountName: null, candidates: [] });
      continue;
    }
    const rows = pool.ids.flatMap(id => byProvider.get(id) ?? []);
    const views = rows.map(toProviderConnection);
    const leased = readExclusiveLeaseOccupancy(views.map(c => c.id));
    const checks = await prepareAccountChecks(resolvedProvider, resolvedModel, views);
    const blocked = isProviderBlockedByIdOrAlias(resolvedProvider, settings.blockedProviders);
    const requiredTags = normalizeRoutingTags([requiredTag, ...(stepEntry.tags ?? [])]);
    const allowed = stepEntry.allowedConnectionIds?.length ? new Set(stepEntry.allowedConnectionIds) : null;
    const candidates: DryRunCandidate[] = views.map((c, i) => {
      const { id, priority, providerSpecificData } = c;
      const rowName = rows[i].name;
      const name = typeof rowName === "string" ? rowName : null;
      const tags = getConnectionRoutingTags(providerSpecificData);
      const reject = (reason: string) => ({ id, name, priority, tags, eligible: false, reason });
      if (blocked) return reject("provider blocked");
      if (!c.isActive) return reject("disabled");
      if (stepEntry.connectionId && stepEntry.connectionId !== id) return reject("different pinned account");
      if (allowed && !allowed.has(id)) return reject("outside step allowlist");
      const missing = requiredTags.find(tag => !tags.includes(tag));
      if (missing) return reject(`missing required tag (${missing})`);
      if (canResetBackoff(c)) c.backoffLevel = 0; // Preview copy only.
      switch (checks.status(c)) {
        case "modelExcluded": return reject("excluded by account model rule");
        case "modelNotAdvertised": return reject("model not advertised");
        case "terminalStatus": return reject(c.testStatus === "expired" ? "token expired" : "account unavailable");
        case "codexScopeLimited": return reject("model scope cooldown");
        case "modelLocked": return reject("model-locked in this process");
        case "rateLimited": return reject(`account cooldown (${Math.ceil((cooldownUntilMs(c.rateLimitedUntil) - now) / 1000)}s remaining)`);
      }
      const expires = c.tokenExpiresAt ?? c.expiresAt;
      if (expires && Date.parse(expires) <= now && (providerSpecificData.nonRefreshable || providerSpecificData.importedToken)) {
        return reject("imported token expired");
      }
      return { id, name, priority, tags, eligible: true, reason: "ready" };
    });
    const preferred = new Set(checks.preferProjects(views.filter((_, i) => candidates[i].eligible)));
    const bypassPolicy = resolvedProvider === "antigravity" && getCreditsMode() === "always";
    for (const [i, c] of views.entries()) {
      const candidate = candidates[i];
      if (!candidate.eligible) continue;
      if (!preferred.has(c)) candidate.reason = "another account has a stored project";
      else {
        if (resolvedProvider === "codex") hydrateCodexQuotaCacheForRequest(c, resolvedModel);
        const limit = !bypassPolicy && evaluateQuotaLimitPolicy(resolvedProvider, c, resolvedModel);
        if (limit && limit.blocked) candidate.reason = `quota policy (${limit.reasons.join(", ")})`;
        else if (isQuotaExhaustedForRequest(c.id, resolvedProvider, resolvedModel)) candidate.reason = "quota exhausted";
        else if (leased.has(c.id) || managed.has(c.id)) candidate.reason = "reserved for an exclusive lease";
        else continue;
      }
      candidate.eligible = false;
    }
    const eligible = orderEligibleAccounts(views.filter((_, i) => candidates[i].eligible), resolvedProvider, resolvedModel, settings);
    // Never consume a random draw, a deck entry or a session pin during a preview.
    const choice = planAccountChoice(eligible, policy, (a, b) => compareP2CConnections(resolvedProvider, a, b, resolvedModel));
    const selected = candidates.find(c => c.id === choice?.connection.id);
    const anonymousFallback = !blocked && !eligible.length && !stepEntry.connectionId && !allowed && !requiredTags.length &&
      providerCanUseSyntheticNoAuthFallback(resolvedProvider) &&
      !isProviderBlockedByIdOrAlias(resolvedProvider, settings.noAuthFallbackDisabledProviders);
    if (selected && !steps.some(step => step.eligibleCount > 0 || step.requiresLiveRouting) && (!combo?.strategy || combo.strategy === "priority")) {
      winner = {
        stepIndex: idx + 1,
        rawTarget: stepStr,
        provider: resolvedProvider,
        model: resolvedModel,
        accountId: selected.id,
        accountName: selected.name,
      };
    }

    steps.push({
      stepIndex: idx + 1,
      rawTarget: stepStr,
      provider: resolvedProvider,
      model: resolvedModel,
      accountStrategy: policy.strategy,
      overridden: policy.overridden,
      ...(anonymousFallback && { requiresLiveRouting: true }),
      eligibleCount: eligible.length,
      selectedAccountId: selected?.id ?? null,
      selectedAccountName: selected?.name ?? null,
      candidates,
    });
  }

  return {
    target: rawTarget,
    isCombo: Boolean(combo),
    strategy: combo?.strategy ?? steps[0]?.accountStrategy ?? "priority",
    winner,
    steps,
  };
}

export function pruneTelemetryLogs(options: {
  retentionDays: number;
  vacuum?: boolean;
}): {
  cutoffIso: string;
  deletedCallLogs: number;
  deletedArtifacts: number;
  deletedProxyLogs: number;
  vacuumed: boolean;
} {
  const days = Math.max(1, Math.min(365, Math.floor(options.retentionDays)));
  const cutoffIso = new Date(Date.now() - days * 86_400_000).toISOString();
  const db = getDbInstance();

  const callRes = deleteCallLogsBefore(cutoffIso, 5000);
  let deletedProxyLogs = 0;
  try {
    const info = db
      .prepare("DELETE FROM proxy_logs WHERE timestamp < ?")
      .run(cutoffIso) as { changes?: number };
    deletedProxyLogs = Number(info?.changes ?? 0);
  } catch {
    // proxy_logs table may not exist in minimal schemas
  }

  let vacuumed = false;
  if (options.vacuum) {
    try {
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      db.exec("VACUUM");
      const now = Date.now();
      db.prepare(
        "INSERT INTO key_value (namespace, key, value) VALUES (?, ?, ?) ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value",
      ).run("scheduler", "vacuum", JSON.stringify({ lastRunAt: now }));
      vacuumed = true;
    } catch {
      vacuumed = false;
    }
  }

  return {
    cutoffIso,
    deletedCallLogs: callRes.deletedRows,
    deletedArtifacts: callRes.deletedArtifacts,
    deletedProxyLogs,
    vacuumed,
  };
}
