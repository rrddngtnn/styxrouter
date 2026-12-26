import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { LoadingState } from "../PageStates.tsx";
import { CountedFilter, ReloadButton, SectionHeading } from "../PanelControls.tsx";
import { type AccountRouting, StrategySelect } from "../AccountRouting.tsx";
import { RoutingTraceTable, useClearModelLocks, type RoutingTracePayload } from "../RoutingTrace.tsx";
import { api, ApiError, type JsonValue } from "../../lib/api.ts";
import { codexSpeed, mergePolicy, policySnapshot, type RoutingPolicy } from "../../lib/routing-policy.ts";
import { ReadFreshness } from "../OperationalUI";
import { useAction } from "../../lib/actions.tsx";
import { useFetch } from "../../lib/useFetch.ts";
import { usePreferences } from "../../lib/preferences.tsx";
import { useTranslator } from "../../lib/useTranslator.ts";
import {
  formatProviderErrorRulesText,
  parseProviderErrorRulesText,
} from "../../pages/Settings.tsx";

interface WildcardAlias {
  pattern: string;
  target: string;
}

const routingPolicyLabels: Record<keyof RoutingPolicy, string> = {
  fallbackStrategy: "Account fallback strategy",
  comboStrategy: "Combo expansion strategy",
  requestRetry: "Request retries",
  maxRetryIntervalSec: "Max retry seconds",
  stickyLimit: "Sticky limit",
  softQuotaFloorPercent: "Soft quota floor",
  accountMinSpacingMs: "Minimum account pacing",
  disableStickiness: "Combo session stickiness",
  promptCacheAffinity: "Provider prompt cache affinity",
  lkgpEnabled: "Last Known Good Provider memory",
  autoRefreshQuota: "Provider quota auto-refresh",
  hideHealthLogs: "Health-check requests in call logs",
  debugMode: "Debug logging",
  watchdogEnabled: "Stream throughput watchdog",
  aliasesText: "Wildcard model aliases",
};

export function RoutingPoliciesPanel() {
  const tr = useTranslator();
  const state = useFetch<Record<string, unknown> & {accountRouting?: AccountRouting}>("/api/settings");
  if (state.status === "loading") return <LoadingState label={tr("Loading routing policies")} />;
  if (state.status === "error") return <p className="bad">{state.error.message}</p>;
  return <>
    <ReadFreshness state={state} />
    <RoutingPoliciesForm initial={state.data} disabled={state.stale || state.pending} onSaved={state.reload} />
    {state.stale && <ReloadButton label={tr("Retry")} disabled={state.pending} onClick={state.reload} />}
  </>;
}

export function RoutingPoliciesForm({
  initial,
  onSaved,
  disabled = false,
}: {
  initial: Record<string, unknown> & {accountRouting?: AccountRouting};
  onSaved: () => void;
  disabled?: boolean;
}) {
  const tr = useTranslator();
  const { t } = usePreferences();
  // `base` is what the draft was edited from; `source` is the settings snapshot (and revision) it came from.
  const [form, setForm] = useState(() => {
    const base = policySnapshot(initial);
    return { source: initial, base, draft: base };
  });
  const latest = form.source === initial ? null : policySnapshot(initial);
  const review = latest && mergePolicy(form.base, form.draft, latest);
  const conflict = review?.needsReview ? review : null;
  if (latest && review && !conflict) setForm({ source: initial, base: latest, draft: review.merged });
  const {
    fallbackStrategy, comboStrategy, requestRetry, maxRetryIntervalSec, stickyLimit, softQuotaFloorPercent,
    accountMinSpacingMs, disableStickiness, promptCacheAffinity, lkgpEnabled, autoRefreshQuota, hideHealthLogs,
    debugMode, watchdogEnabled, aliasesText,
  } = form.draft;
  const set = <K extends keyof RoutingPolicy>(key: K, value: RoutingPolicy[K]) =>
    setForm((current) => ({ ...current, draft: { ...current.draft, [key]: value } }));
  const setAliasesText = (value: string) => set("aliasesText", value);
  const routing = form.source.accountRouting;
  const overrides = Object.entries(initial.accountRouting?.overrides ?? {});

  function formatPolicyValue(key: keyof RoutingPolicy, value: RoutingPolicy[keyof RoutingPolicy]) {
    if (key === "aliasesText") return String(value) || tr("None");
    // The stored flag disables stickiness, while the label names stickiness itself.
    if (typeof value === "boolean") return value !== (key === "disableStickiness") ? tr("Enabled") : tr("Disabled");
    if (key === "softQuotaFloorPercent") return `${value}%`;
    if (key === "accountMinSpacingMs") return `${value} ms`;
    if (key === "maxRetryIntervalSec") return `${value} s`;
    return String(value);
  }
  const [newPattern, setNewPattern] = useState("");
  const [newTarget, setNewTarget] = useState("");

  const parsedAliases = aliasesText
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const eq = line.indexOf("=");
      return eq > 0 ? { pattern: line.slice(0, eq).trim(), target: line.slice(eq + 1).trim() } : null;
    })
    .filter((x): x is WildcardAlias => Boolean(x && x.pattern && x.target));

  function addAliasRule() {
    const p = newPattern.trim();
    const tgt = newTarget.trim();
    if (!p || !tgt) return;
    setAliasesText(aliasesText.trim() ? `${aliasesText.trim()}\n${p} = ${tgt}` : `${p} = ${tgt}`);
    setNewPattern("");
    setNewTarget("");
  }

  function removeAliasRule(idx: number) {
    const next = parsedAliases.filter((_, i) => i !== idx);
    setAliasesText(next.map((a) => `${a.pattern} = ${a.target}`).join("\n"));
  }

  const { busy, error, run, clearError } = useAction(() => {
    toast.success(tr("Routing policies & aliases saved"));
    onSaved();
  });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || disabled || conflict) return;
    const wildcardAliases: { pattern: string; target: string }[] = [];
    for (const raw of aliasesText.split("\n")) {
      const line = raw.trim();
      if (!line) continue;
      const eq = line.indexOf("=");
      if (eq <= 0 || !line.slice(eq + 1).trim()) {
        toast.error(t("Invalid alias rule") + ": " + line);
        return;
      }
      wildcardAliases.push({
        pattern: line.slice(0, eq).trim(),
        target: line.slice(eq + 1).trim(),
      });
    }
    const { base: saved, source, draft } = form;
    const existingResilience =
      source.resilienceSettings && typeof source.resilienceSettings === "object" && !Array.isArray(source.resilienceSettings)
        ? (source.resilienceSettings as Record<string, JsonValue>)
        : {};
    const existingStreamRecovery =
      existingResilience.streamRecovery && typeof existingResilience.streamRecovery === "object" && !Array.isArray(existingResilience.streamRecovery)
        ? (existingResilience.streamRecovery as Record<string, JsonValue>)
        : {};
    const existingWatchdog =
      existingStreamRecovery.throughputWatchdog && typeof existingStreamRecovery.throughputWatchdog === "object" && !Array.isArray(existingStreamRecovery.throughputWatchdog)
        ? (existingStreamRecovery.throughputWatchdog as Record<string, JsonValue>)
        : {};

    const updates: Record<string, JsonValue> = {
      ...(source.accountRouting && { expectedRevision: source.accountRouting.revision }),
    };
    if (draft.fallbackStrategy !== saved.fallbackStrategy) updates.fallbackStrategy = fallbackStrategy;
    if (draft.comboStrategy !== saved.comboStrategy) updates.comboStrategy = comboStrategy;
    if (draft.requestRetry !== saved.requestRetry) updates.requestRetry = Math.max(0, Math.min(10, Math.round(requestRetry)));
    if (draft.maxRetryIntervalSec !== saved.maxRetryIntervalSec) updates.maxRetryIntervalSec = Math.max(0, Math.min(300, Math.round(maxRetryIntervalSec)));
    if (draft.stickyLimit !== saved.stickyLimit) updates.stickyRoundRobinLimit = Math.max(0, Math.min(1000, Math.round(stickyLimit)));
    if (draft.softQuotaFloorPercent !== saved.softQuotaFloorPercent) updates.softQuotaFloorPercent = Math.max(0, Math.min(50, Math.round(softQuotaFloorPercent)));
    if (draft.accountMinSpacingMs !== saved.accountMinSpacingMs) updates.accountMinSpacingMs = Math.max(0, Math.min(60000, Math.round(accountMinSpacingMs)));
    if (draft.disableStickiness !== saved.disableStickiness) updates.disableSessionStickiness = disableStickiness;
    if (draft.promptCacheAffinity !== saved.promptCacheAffinity) updates.promptCacheAffinityEnabled = promptCacheAffinity;
    if (draft.lkgpEnabled !== saved.lkgpEnabled) updates.lkgpEnabled = lkgpEnabled;
    if (draft.autoRefreshQuota !== saved.autoRefreshQuota) updates.autoRefreshProviderQuota = autoRefreshQuota;
    if (draft.hideHealthLogs !== saved.hideHealthLogs) updates.hideHealthCheckLogs = hideHealthLogs;
    if (draft.debugMode !== saved.debugMode) updates.debugMode = debugMode;
    if (draft.watchdogEnabled !== saved.watchdogEnabled) updates.resilienceSettings = {
      ...existingResilience,
      streamRecovery: {
        ...existingStreamRecovery,
        enabled: false,
        continueMidStream: false,
        throughputWatchdog: { ...existingWatchdog, enabled: watchdogEnabled },
      },
    } as JsonValue;
    if (draft.aliasesText !== saved.aliasesText) updates.wildcardAliases = wildcardAliases;
    await run("save", async () => {
      try {
        await api.patch("/api/settings", updates);
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) onSaved();
        throw e;
      }
      // The submitted values are no longer pending edits, however the server normalizes them.
      setForm((current) => ({ ...current, base: draft }));
    });
  }

  return (
    <section className="settings-card">
      {conflict && latest && <div role="alert" className="settings-conflict">
        <strong>{tr("Saved routing policies changed while you were editing.")}</strong>
        <p className="muted">{tr("Merging keeps the fields you edited and takes the saved value for everything else.")}</p>
        {conflict.edits.map((key) => <div key={key} className="settings-conflict-row">
          <strong>{tr(routingPolicyLabels[key])}{conflict.conflicts.includes(key) && <small className="muted">{tr("Changed on both sides")}</small>}</strong>
          <span><small className="muted">{tr("Saved")}</small><code>{formatPolicyValue(key, latest[key])}</code></span>
          <span><small className="muted">{tr("Your draft")}</small><code>{formatPolicyValue(key, form.draft[key])}</code></span>
        </div>)}
        {conflict.adopted.length > 0 && <p>{tr("Also changed elsewhere, the saved value will be used: {0}", {
          0: conflict.adopted.map((key) => `${tr(routingPolicyLabels[key])} (${formatPolicyValue(key, latest[key])})`).join(", "),
        })}</p>}
        <div className="row-actions">
          <button type="button" className="btn-add" onClick={() => { clearError(); setForm({ source: initial, base: latest, draft: conflict.merged }); }}>{tr("Keep my draft and merge with saved")}</button>
          <button type="button" className="btn-ghost" onClick={() => { clearError(); setForm({ source: initial, base: latest, draft: latest }); }}>{tr("Use all saved policies")}</button>
        </div>
      </div>}
      <form className="stack-form" onSubmit={submit}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))", gap: 24, alignItems: "start" }}>
          <div style={{ display: "grid", gap: 14 }}>
            <h2 style={{ margin: 0 }}>{t("Failover, Pacing & Stream Recovery")}</h2>
            <div className="two-col" style={{ gap: 12 }}>
              <label>
                {t("Combo expansion strategy")}
                <select value={comboStrategy} onChange={(e) => set("comboStrategy", e.target.value)}>
                  <option value="fallback">{tr("fallback (in order)")}</option>
                  <option value="round-robin">round-robin</option>
                </select>
              </label>
              <StrategySelect choices={routing?.choices ?? [form.base.fallbackStrategy]} value={fallbackStrategy}
                disabled={!routing || disabled} onChange={(value) => set("fallbackStrategy", value)} />
            </div>
            {routing && <div className="provider-overrides">
              <small className="muted">{overrides.length ? tr("Provider overrides ({0})", { 0: overrides.length }) : tr("All providers inherit the global account strategy.")}</small>
              {overrides.map(([id, override]) => <Link key={id} to={`/providers/${encodeURIComponent(id)}`}>
                {id} · {override.fallbackStrategy ?? form.base.fallbackStrategy}
                {override.stickyRoundRobinLimit != null && ` · ${tr("Sticky limit")}: ${override.stickyRoundRobinLimit}`}
              </Link>)}
            </div>}
            <div className="settings-fields">
              <label>
                {t("Request retries (0–10)")}
                <input type="number" min={0} max={10} value={requestRetry} onChange={(e) => set("requestRetry", Number(e.target.value))} />
              </label>
              <label>
                {t("Max retry sec (0–300)")}
                <input type="number" min={0} max={300} value={maxRetryIntervalSec} onChange={(e) => set("maxRetryIntervalSec", Number(e.target.value))} />
              </label>
              <label>
                {t("Sticky limit (0 = off)")}
                <input type="number" min={0} max={1000} value={stickyLimit} onChange={(e) => set("stickyLimit", Number(e.target.value))} />
              </label>
            </div>
            <div className="two-col" style={{ gap: 12 }}>
              <label>
                {tr("Soft quota floor % (0–50)")}
                <input type="number" min={0} max={50} value={softQuotaFloorPercent} onChange={(e) => set("softQuotaFloorPercent", Number(e.target.value))} />
              </label>
              <label>
                {tr("Min account pacing ms (0–60000)")}
                <input type="number" min={0} max={60000} step={100} value={accountMinSpacingMs} onChange={(e) => set("accountMinSpacingMs", Number(e.target.value))} />
              </label>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "10px 16px", paddingTop: 4 }}>
              <label className="check">
                <input type="checkbox" checked={promptCacheAffinity} onChange={(e) => set("promptCacheAffinity", e.target.checked)} />
                <span>{tr("Keep combo targets close to provider prompt cache")}</span>
              </label>
              <label className="check">
                <input type="checkbox" checked={disableStickiness} onChange={(e) => set("disableStickiness", e.target.checked)} />
                <span>{tr("Disable combo session stickiness globally")}</span>
              </label>
              <label className="check">
                <input type="checkbox" checked={lkgpEnabled} onChange={(e) => set("lkgpEnabled", e.target.checked)} />
                <span>{tr("Enable Last Known Good Provider (LKGP) memory")}</span>
              </label>
              <label className="check">
                <input type="checkbox" checked={autoRefreshQuota} onChange={(e) => set("autoRefreshQuota", e.target.checked)} />
                <span>{tr("Auto-refresh provider quota in background")}</span>
              </label>
              <label className="check">
                <input type="checkbox" checked={false} disabled title={tr("Excluded from publication candidate")} />
                <span>{tr("Enable stream recovery (transparent early retry)")}</span>
              </label>
              <label className="check">
                <input type="checkbox" checked={false} disabled title={tr("Excluded from publication candidate")} />
                <span>{tr("Continue mid-stream after unexpected disconnect")}</span>
              </label>
              <label className="check">
                <input type="checkbox" checked={watchdogEnabled} onChange={(e) => set("watchdogEnabled", e.target.checked)} />
                <span>{tr("Enable stream throughput watchdog")}</span>
              </label>
              <label className="check">
                <input type="checkbox" checked={hideHealthLogs} onChange={(e) => set("hideHealthLogs", e.target.checked)} />
                <span>{tr("Hide health-check requests from call logs")}</span>
              </label>
              <label className="check">
                <input type="checkbox" checked={debugMode} onChange={(e) => set("debugMode", e.target.checked)} />
                <span>{tr("Debug logging mode")}</span>
              </label>
            </div>
          </div>

          <div style={{ display: "grid", gap: 10 }}>
            <h2 style={{ margin: 0 }}>{t("Wildcard model aliases")}</h2>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              {tr("Redirect matching model patterns to a canonical")} <code>provider/model</code> {tr("target before dispatch.")}
            </p>
            {parsedAliases.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {parsedAliases.map((a, idx) => (
                  <span
                    key={`${a.pattern}-${idx}`}
                    className="vendor-badge"
                    style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "4px 8px" }}
                  >
                    <code>{a.pattern}</code>
                    <span className="muted">→</span>
                    <code>{a.target}</code>
                    <button
                      type="button"
                      aria-label={tr("Remove alias {0}", { 0: String(a.pattern) })}
                      onClick={() => removeAliasRule(idx)}
                      className="btn-danger btn-compact-icon"
                    >
                      <Trash2 size={12} />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div className="settings-alias-builder">
              <input
                type="text"
                placeholder={tr("Pattern (e.g. gpt-4o*)")}
                aria-label={tr("Alias pattern")}
                value={newPattern}
                onChange={(e) => setNewPattern(e.target.value)}
                style={{ minWidth: 0 }}
              />
              <input
                type="text"
                placeholder="provider/model"
                aria-label={tr("Alias target")}
                value={newTarget}
                onChange={(e) => setNewTarget(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addAliasRule();
                  }
                }}
                style={{ minWidth: 0 }}
              />
              <button
                type="button"
                className="btn-ghost"
                style={{ whiteSpace: "nowrap" }}
                disabled={!newPattern.trim() || !newTarget.trim()}
                onClick={addAliasRule}
              >
                <Plus size={14} />
                <span>{t("Add rule")}</span>
              </button>
            </div>
            <label>
              <span className="muted" style={{ fontSize: 14 }}>
                {tr("Raw rules — one per line (")}<code>pattern = provider/model</code>)
              </span>
              <textarea
                rows={5}
                value={aliasesText}
                onChange={(e) => setAliasesText(e.target.value)}
                placeholder={"gpt-4o* = codex/gpt-5.3-codex\nclaude-sonnet* = antigravity/claude-sonnet-4-6"}
              />
            </label>
          </div>
        </div>
        {error && <div className="bad" role="alert">{error} <ReloadButton label={tr("Reload saved policies")} disabled={busy !== null || disabled} onClick={onSaved} /></div>}
        <div style={{ paddingTop: 8, borderTop: "1px solid var(--border-subtle)" }}>
          <button type="submit" className="btn-add" disabled={busy !== null || disabled || conflict !== null}>
            {busy ? "…" : tr("Save routing policies")}
          </button>
        </div>
      </form>
    </section>
  );
}

export function RoutingDecisionTracePanel() {
  const tr = useTranslator();
  const trace = useFetch<RoutingTracePayload>("/api/routing/trace");
  const [reasonFilter, setReasonFilter] = useState("all");
  const [busy, setBusy] = useState(false);

  const allEvents = (trace.status === "ok" ? trace.data.events ?? [] : []).slice().reverse();
  const filtered = allEvents.filter(e => reasonFilter === "all" || e.reason === reasonFilter);
  const clearLocks = useClearModelLocks(setBusy, trace.reload);

  return (
    <section className="settings-card">
      <SectionHeading title={tr("Live Routing Decision Trace")}
        description={tr("Inspect real-time candidate selection, cooldown skips, quota policy filters, and model lockouts across requests.")} />
      <div className="toolbar">
        <CountedFilter label={tr("Filter trace by reason")} allLabel={tr("All reasons")}
          values={allEvents.map(event => event.reason)} value={reasonFilter} onChange={setReasonFilter} />
        {filtered.length > 100 && <small className="muted">{tr("Latest {0} of {1} events", { 0: 100, 1: filtered.length })}</small>}
        <div className="row-actions">
          <button type="button" className="btn-ghost" disabled={busy || trace.pending} onClick={clearLocks}>
            <span>{tr("Clear all process model locks")}</span>
          </button>
          <ReloadButton label={tr("Refresh")} disabled={busy || trace.pending} onClick={trace.reload} />
        </div>
      </div>

      {trace.status === "loading" && <LoadingState label={tr("Loading routing decision trace")} />}
      {(trace.stale || trace.status === "error") && <ReadFreshness resource="Routing trace" state={trace} />}
      {trace.status === "ok" && filtered.length === 0 && (
        <p className="muted" style={{ margin: 0 }}>{tr("No routing trace events recorded matching this filter.")}</p>
      )}
      {trace.status === "ok" && filtered.length > 0 && <RoutingTraceTable events={filtered.slice(0, 100)} />}
    </section>
  );
}

export function ModelDefaultsPanel() {
  const tr = useTranslator();
  const state = useFetch<Record<string, unknown>>("/api/settings");
  const initial = state.status === "ok" ? state.data : {};

  const initTb = (initial.thinkingBudget && typeof initial.thinkingBudget === "object" ? initial.thinkingBudget : {}) as Record<string, unknown>;
  const [thinkingMode, setThinkingMode] = useState<string>(String(initTb.mode ?? "passthrough"));
  const [thinkingCustomBudget, setThinkingCustomBudget] = useState<number>(Number(initTb.customBudget ?? 10240));
  const [thinkingEffort, setThinkingEffort] = useState<string>(String(initTb.effortLevel ?? "medium"));

  const initCodexTier = (initial.codexServiceTier && typeof initial.codexServiceTier === "object" ? initial.codexServiceTier : {}) as Record<string, unknown>;
  const [codexTierEnabled, setCodexTierEnabled] = useState<boolean>(Boolean(initCodexTier.enabled));
  const [codexTier, setCodexTier] = useState<string>(codexSpeed(initCodexTier));

  const [visionBridgeEnabled, setVisionBridgeEnabled] = useState<boolean>(Boolean(initial.visionBridgeEnabled));
  const [visionBridgeModel, setVisionBridgeModel] = useState<string>(typeof initial.visionBridgeModel === "string" ? initial.visionBridgeModel : "");
  const [webSearchRouteModel, setWebSearchRouteModel] = useState<string>(typeof initial.webSearchRouteModel === "string" ? initial.webSearchRouteModel : "");

  const [customSystemPromptEnabled, setCustomSystemPromptEnabled] = useState<boolean>(Boolean(initial.customSystemPromptEnabled));
  const [customSystemPrompt, setCustomSystemPrompt] = useState<string>(typeof initial.customSystemPrompt === "string" ? initial.customSystemPrompt : "");

  useEffect(() => {
    if (state.status !== "ok") return;
    const tb = (state.data.thinkingBudget && typeof state.data.thinkingBudget === "object" ? state.data.thinkingBudget : {}) as Record<string, unknown>;
    setThinkingMode(String(tb.mode ?? "passthrough"));
    setThinkingCustomBudget(Number(tb.customBudget ?? 10240));
    setThinkingEffort(String(tb.effortLevel ?? "medium"));
    const ct = (state.data.codexServiceTier && typeof state.data.codexServiceTier === "object" ? state.data.codexServiceTier : {}) as Record<string, unknown>;
    setCodexTierEnabled(Boolean(ct.enabled));
    setCodexTier(codexSpeed(ct));
    setVisionBridgeEnabled(Boolean(state.data.visionBridgeEnabled));
    setVisionBridgeModel(typeof state.data.visionBridgeModel === "string" ? state.data.visionBridgeModel : "");
    setWebSearchRouteModel(typeof state.data.webSearchRouteModel === "string" ? state.data.webSearchRouteModel : "");
    setCustomSystemPromptEnabled(Boolean(state.data.customSystemPromptEnabled));
    setCustomSystemPrompt(typeof state.data.customSystemPrompt === "string" ? state.data.customSystemPrompt : "");
  }, [state.status, state.data]);

  const { busy, error, run } = useAction(() => {
    toast.success(tr("AI & modality defaults saved"));
    state.reload();
  });

  if (state.status === "loading") return <LoadingState label={tr("Loading AI & modality defaults")} />;

  const cannotSave = busy !== null || state.status !== "ok" || state.stale || state.pending;
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (cannotSave) return;
    await run("save-ai", () =>
      api.patch("/api/settings", {
        thinkingBudget: {
          mode: thinkingMode,
          customBudget: Math.max(0, Math.min(1_000_000, Math.round(thinkingCustomBudget))),
          effortLevel: thinkingEffort,
        },
        codexServiceTier: {
          // The server replaces the whole object, so carry the operator's model list through.
          ...(Array.isArray(initCodexTier.supportedModels) && { supportedModels: initCodexTier.supportedModels as string[] }),
          enabled: codexTierEnabled,
          tier: codexTier,
        },
        visionBridgeEnabled,
        visionBridgeModel: visionBridgeModel.trim(),
        webSearchRouteModel: webSearchRouteModel.trim(),
        customSystemPromptEnabled,
        customSystemPrompt,
      }),
    );
  }

  return (
    <section className="settings-card">
      <ReadFreshness resource="AI defaults" state={state} />
      {(state.stale || state.status === "error") && <button type="button" className="btn-ghost" onClick={state.reload}>{tr("Retry")}</button>}
      <form className="stack-form" onSubmit={save}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))", gap: 24, alignItems: "start" }}>
          <div style={{ display: "grid", gap: 14 }}>
            <h2 style={{ margin: 0 }}>{tr("Thinking Budget & Codex speed")}</h2>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              {tr("Control how reasoning budgets and effort levels are normalized across Claude, Gemini Argon, GLM, and Codex.")}
            </p>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 12, alignItems: "end" }}>
              <label>
                {tr("Thinking mode")}
                <select value={thinkingMode} onChange={(e) => setThinkingMode(e.target.value)}>
                  <option value="passthrough">{tr("passthrough")}</option>
                  <option value="auto">{tr("auto (strip)")}</option>
                  <option value="custom">{tr("custom budget")}</option>
                  <option value="adaptive">{tr("adaptive effort")}</option>
                </select>
              </label>
              <label>
                {tr("Custom budget tokens")}
                <input
                  type="number"
                  min={0}
                  max={1000000}
                  step={1024}
                  value={thinkingCustomBudget}
                  onChange={(e) => setThinkingCustomBudget(Number(e.target.value))}
                />
              </label>
              <label>
                {tr("Effort level")}
                <select value={thinkingEffort} onChange={(e) => setThinkingEffort(e.target.value)}>
                  {["none", "low", "medium", "high", "max"].map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {lvl}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="two-col" style={{ gap: 12, alignItems: "end" }}>
              <label className="check">
                <input type="checkbox" checked={codexTierEnabled} onChange={(e) => setCodexTierEnabled(e.target.checked)} />
                <span>{tr("Override Codex speed (Fast mode)")}</span>
              </label>
              <label>
                {tr("Codex speed")}
                <select value={codexTier} onChange={(e) => setCodexTier(e.target.value)} disabled={!codexTierEnabled}>
                  <option value="default">{tr("Standard")}</option>
                  <option value="priority">{tr("Fast")}</option>
                  <option value="flex">{tr("Flex")}</option>
                </select>
              </label>
            </div>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              {tr("Fast mode is off unless a client or an account default asks for it, or this override is on. A client's own choice wins over the override, which applies Fast or Flex only to eligible models. Fast costs more (about 2x or more) and upstream may fall back to Standard. It is unrelated to account priority or failover.")}
            </p>
            {codexTierEnabled && codexTier === "default" && <p role="status" style={{ margin: 0, fontSize: 14 }}>
              {tr("The override is on with Standard: account Fast or Flex defaults are ignored. Choose Fast to turn Fast mode on.")}
            </p>}

            <h2 style={{ margin: "10px 0 0 0" }}>{tr("Vision Bridge & Web-Search Router")}</h2>
            <label className="check">
              <input type="checkbox" checked={visionBridgeEnabled} onChange={(e) => setVisionBridgeEnabled(e.target.checked)} />
              <span>{tr("Enable Vision Bridge (describe images for text-only models)")}</span>
            </label>
            <div className="two-col" style={{ gap: 12 }}>
              <label>
                {tr("Vision Bridge model")}
                <input
                  type="text"
                  placeholder="antigravity/gemini-3-flash"
                  value={visionBridgeModel}
                  onChange={(e) => setVisionBridgeModel(e.target.value)}
                />
              </label>
              <label>
                {tr("Web-search route model")}
                <input
                  type="text"
                  placeholder="antigravity/gemini-3-flash"
                  value={webSearchRouteModel}
                  onChange={(e) => setWebSearchRouteModel(e.target.value)}
                />
              </label>
            </div>
          </div>

          <div style={{ display: "grid", gap: 12 }}>
            <h2 style={{ margin: 0 }}>{tr("Custom Persona / Soul Prompt")}</h2>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              {tr("Optionally prepend a custom system instruction or persona to inbound requests when none is present.")}
            </p>
            <label className="check">
              <input
                type="checkbox"
                checked={customSystemPromptEnabled}
                onChange={(e) => setCustomSystemPromptEnabled(e.target.checked)}
              />
              <span>{tr("Enable custom system prompt injection")}</span>
            </label>
            <label>
              <span className="muted" style={{ fontSize: 14 }}>{tr("System prompt text (max 10,000 chars)")}</span>
              <textarea
                rows={6}
                maxLength={10000}
                value={customSystemPrompt}
                onChange={(e) => setCustomSystemPrompt(e.target.value)}
                placeholder={tr("Enter custom system prompt or persona instructions…")}
              />
            </label>
          </div>
        </div>
        {error && <div className="bad">{error}</div>}
        <div style={{ paddingTop: 8, borderTop: "1px solid var(--border-subtle)" }}>
          <button type="submit" className="btn-add" disabled={cannotSave}>
            {busy ? "…" : tr("Save AI & modality defaults")}
          </button>
        </div>
      </form>
    </section>
  );
}

export function ProviderNetworkRulesPanel({ onDirtyChange }: { onDirtyChange?: (dirty: boolean) => void } = {}) {
  const tr = useTranslator();
  const state = useFetch<Record<string, unknown> & { accountRouting?: AccountRouting }>("/api/settings");
  const [errorRulesText, setErrorRulesText] = useState("");
  const [savedRules, setSavedRules] = useState<string | null>(null);
  const [ruleProvider, setRuleProvider] = useState("");
  const [ruleStatus, setRuleStatus] = useState("400");
  const [ruleMatch, setRuleMatch] = useState("");
  const [ruleScope, setRuleScope] = useState<"model" | "provider" | "connection">("model");
  const [ruleReason, setRuleReason] = useState("quota_exhausted");
  const [ruleCooldownSec, setRuleCooldownSec] = useState("300");

  const serverRules = state.status === "ok" ? formatProviderErrorRulesText(state.data.providerErrorRules) : null;
  const edited = savedRules !== null && errorRulesText !== savedRules;
  const conflict = edited && serverRules !== null && serverRules !== savedRules && serverRules !== errorRulesText;
  useEffect(() => {
    if (serverRules === null || (edited && errorRulesText !== serverRules)) return;
    setErrorRulesText(serverRules);
    setSavedRules(serverRules);
  }, [state.data]);
  useEffect(() => {
    onDirtyChange?.(edited || !!ruleProvider || !!ruleMatch || ruleStatus !== "400" || ruleScope !== "model" || ruleReason !== "quota_exhausted" || ruleCooldownSec !== "300");
  }, [edited, ruleProvider, ruleMatch, ruleStatus, ruleScope, ruleReason, ruleCooldownSec, onDirtyChange]);

  const { busy, error, run } = useAction(() => {
    toast.success(tr("Custom provider error rules saved"));
    setSavedRules(errorRulesText);
    setRuleProvider("");
    setRuleMatch("");
    setRuleStatus("400");
    setRuleScope("model");
    setRuleReason("quota_exhausted");
    setRuleCooldownSec("300");
    state.reload();
  });

  function appendRule() {
    if (!ruleProvider.trim() || !ruleMatch.trim()) return;
    const line = `${ruleProvider.trim()} | ${ruleStatus} | ${ruleMatch.trim()} | ${ruleScope} | ${ruleReason} | ${ruleCooldownSec}`;
    setErrorRulesText((cur) => (cur.trim() ? `${cur.trim()}\n${line}` : line));
    setRuleMatch("");
  }

  const canSave = edited && !conflict && !busy && !state.pending && !state.stale && state.status === "ok";
  async function saveRules(e: React.FormEvent) {
    e.preventDefault();
    if (!canSave) return;
    const parsed = parseProviderErrorRulesText(errorRulesText, tr);
    if (parsed.ok === false) {
      toast.error(parsed.error);
      return;
    }
    const revision = state.data?.accountRouting?.revision;
    await run("save-rules", () =>
      api.patch("/api/settings", {
        ...(revision !== undefined && { expectedRevision: revision }),
        providerErrorRules: parsed.rules as unknown as JsonValue,
      }),
    );
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {state.status === "loading" && <LoadingState label={tr("Loading error rules")} />}
      {state.status === "error" && <p role="alert" className="bad">{state.error.message} <button type="button" className="btn-ghost" onClick={state.reload}>{tr("Retry")}</button></p>}
      {savedRules !== null && <section className="settings-card">
        <SectionHeading title={tr("Custom Provider Error Rules")}
          description={tr("Provider-wide rule configuration. Lock scope determines the cooldown target (model, connection or provider), not which account owns the rule.")}
          actions={<ReloadButton label={tr("Reload rules")} disabled={busy !== null || state.pending} onClick={state.reload} />} />
        {state.stale && <ReadFreshness resource="Provider error rules" state={state} />}
        {conflict && <div role="alert">
          <p>{tr("Saved rules changed. Review them before replacing them with your draft.")}</p>
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{serverRules || tr("No saved rules")}</pre>
          <div className="row-actions">
            <button type="button" className="btn-ghost" onClick={() => setSavedRules(serverRules)}>{tr("Keep my draft")}</button>
            <button type="button" className="btn-ghost" onClick={() => { setErrorRulesText(serverRules); setSavedRules(serverRules); }}>{tr("Use saved rules")}</button>
          </div>
        </div>}

        <form onSubmit={saveRules} className="stack-form">
          <div className="settings-fields">
            <label>
              {tr("Provider ID")}
              <input type="text" placeholder="codebuddy-cn" value={ruleProvider} onChange={(e) => setRuleProvider(e.target.value)} />
            </label>
            <label>
              {tr("HTTP status")}
              <input type="number" min={100} max={599} value={ruleStatus} onChange={(e) => setRuleStatus(e.target.value)} />
            </label>
            <label>
              {tr("Body substring")}
              <input type="text" placeholder={tr("code 6000")} value={ruleMatch} onChange={(e) => setRuleMatch(e.target.value)} />
            </label>
            <label>
              {tr("Lock scope")}
              <select value={ruleScope} onChange={(e) => setRuleScope(e.target.value as "model" | "provider" | "connection")}>
                <option value="model">model</option>
                <option value="connection">{tr("connection")}</option>
                <option value="provider">{tr("provider")}</option>
              </select>
            </label>
            <label>
              {tr("Reason")}
              <select value={ruleReason} onChange={(e) => setRuleReason(e.target.value)}>
                <option value="quota_exhausted">quota_exhausted</option>
                <option value="rate_limit_exceeded">rate_limit_exceeded</option>
                <option value="model_capacity">model_capacity</option>
                <option value="auth_error">auth_error</option>
                <option value="server_error">server_error</option>
              </select>
            </label>
            <label>
              {tr("Cooldown (sec)")}
              <input type="number" min={0} max={86400} value={ruleCooldownSec} onChange={(e) => setRuleCooldownSec(e.target.value)} />
            </label>
          </div>
          <div>
            <button type="button" className="btn-ghost" disabled={!ruleProvider.trim() || !ruleMatch.trim()} onClick={appendRule}>
              <Plus size={14} />
              <span>{tr("Add rule to list")}</span>
            </button>
          </div>
          <label>
            <span className="muted" style={{ fontSize: 14 }}>
              {tr("Active rules (")}<code>provider | status | substring | scope | reason | cooldownSec</code>)
            </span>
            <textarea
              rows={4}
              aria-label={tr("Custom provider error rules")}
              value={errorRulesText}
              onChange={(e) => setErrorRulesText(e.target.value)}
              placeholder={"codebuddy-cn | 400 | 6000 | model | quota_exhausted | 300"}
            />
          </label>
          {error && <p className="bad">{error}</p>}
          <div>
            <button type="submit" className="btn-add" disabled={!canSave}>
              {busy ? "…" : tr("Save error rules")}
            </button>
          </div>
        </form>
      </section>}
    </div>
  );
}
