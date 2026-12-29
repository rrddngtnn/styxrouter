import { modelLookup } from "../lib/modelLookup.ts";
import { ModelName, useModelNames } from "../components/ModelName.tsx";
import { useTranslator } from "../lib/useTranslator.ts";
import { useRef, useState } from "react";
import { ReloadButton } from "../components/PanelControls.tsx";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { api } from "../lib/api.ts";
import { int, num, pctText, ms, usd, when } from "../lib/format.ts";
import { accountProblem, type Analytics, type Connection, type ProviderInfo } from "../lib/types.ts";
import { ReadFreshness } from "../components/OperationalUI";
import { useFetch } from "../lib/useFetch.ts";
import { useNow } from "../lib/useNow.ts";
import { providerHealth } from "./dashboard-data.ts";
import { TrafficGraph, type ChartMetric } from "./dashboard-traffic.tsx";
import "./dashboard.css";

type State<T> = { status: string; data?: T | null; error?: Error | null; stale?: boolean; pending?: boolean };
interface Log { id: string; timestamp: string; model?: string; provider?: string; status?: number; duration?: number; error?: string | null }
type Overview = Pick<Analytics, "summary" | "dailyTrend" | "byModel">;
interface Props {
  range: string; onRange: (range: string) => void; now: number;
  health: State<{ ok: boolean; uptime_seconds?: number }>; stats: State<Overview>;
  conns: State<{ connections?: Connection[] }>; provs: State<{ providers?: ProviderInfo[] }>;
  nodes?: State<{ nodes?: { id: string; name: string; prefix: string | null }[] }>;
  modelNames?: ReadonlyMap<string, string>;
  logs: State<Log[]>;
  onRefresh?: () => void;
}
function statusMessage(state: State<unknown>) {
  const tr = useTranslator();
  return state.status === "error" ? <p role="alert" className="bad">{state.error?.message ?? tr("Data unavailable")}</p> : <p className="muted" role="status">{tr("Loading…")}</p>;
}
export function Dashboard() {
  const [range, setRange] = useState("7d");
  const health = useFetch<{ ok: boolean; uptime_seconds?: number }>("/api/health/ping");
  const stats = useFetch<Overview>(`/api/usage/analytics?range=${range}&view=overview`);
  const conns = useFetch<{ connections?: Connection[] }>("/api/connections");
  const provs = useFetch<{ providers?: ProviderInfo[] }>("/api/providers");
  const nodes = useFetch<{ nodes?: { id: string; name: string; prefix: string | null }[] }>("/api/provider-nodes");
  const logs = useFetch<Log[]>("/api/usage/call-logs?limit=10");
  // Friendly names are optional: prioritize the cards, skip catalog work on
  // empty installs and render raw IDs while the names load.
  const modelNames = useModelNames(stats.status !== "loading" && logs.status !== "loading" &&
    Boolean(stats.data?.byModel?.length || logs.data?.some(row => row.model)));
  const refreshAll = () => {
    health.reload();
    stats.reload();
    conns.reload();
    provs.reload();
    nodes.reload();
    logs.reload();
  };
  return <DashboardView modelNames={modelNames} range={range} onRange={setRange} now={useNow(30000)} health={health} stats={stats} conns={conns} provs={provs} nodes={nodes} logs={logs} onRefresh={refreshAll} />;
}
export function DashboardView({ range, onRange, now, health, stats, conns, provs, nodes, logs, modelNames, onRefresh }: Props) {
  const tr = useTranslator();
  const [metric, setMetric] = useState<ChartMetric>("requests");
  const [busyId, setBusyId] = useState<string | null>(null);
  const actionLock = useRef(false);
  const actionsDisabled = busyId !== null || conns.status !== "ok" || conns.stale || conns.pending;
  const accounts = conns.data?.connections ?? [];
  const names = new Map((provs.data?.providers ?? []).map(p => [p.id, p.name ?? p.id]));
  for (const n of nodes?.data?.nodes ?? []) {
    names.set(n.id, n.prefix ? `${n.name} (${n.prefix})` : n.name);
  }
  const pools = providerHealth(accounts, names, now);
  const problems = accounts.map(account => ({ account, reason: accountProblem(account, now) })).filter(p => p.reason);
  const summary = stats.status === "ok" ? stats.data?.summary : null;
  const lookup = modelLookup(modelNames ?? new Map(), nodes?.data?.nodes);
  const topModels = stats.status === "ok" ? (stats.data?.byModel ?? []).slice(0, 6) : [];
  const maxModelReqs = Math.max(1, ...topModels.map(m => m.requests));

  async function releaseCooldown(id: string) {
    if (actionsDisabled || actionLock.current) return;
    actionLock.current = true;
    setBusyId(id);
    try {
      await api.post(`/api/connections/${encodeURIComponent(id)}/release-cooldown`);
      toast.success(tr("Cooldown cleared"));
      onRefresh?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      actionLock.current = false;
      setBusyId(null);
    }
  }

  async function testAccount(id: string) {
    if (actionsDisabled || actionLock.current) return;
    actionLock.current = true;
    setBusyId(id);
    try {
      const res = await api.post<{ ok: boolean; error?: string | null }>(`/api/connections/${encodeURIComponent(id)}/test`);
      if (res.ok) toast.success(tr("Account test passed"));
      else toast.error(res.error ?? tr("Account test failed"));
      onRefresh?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      actionLock.current = false;
      setBusyId(null);
    }
  }

  return <div className="page dashboard-page">
    <div className="section-head">
      <div>
        <h1 style={{ marginBottom: 4 }}>{tr("Overview")}</h1>
        {health.status !== "ok" || health.stale || !health.data?.ok ? (
          <span className={health.status === "ok" && !health.stale ? "bad" : "muted"}>
            {health.status === "ok" && !health.stale ? tr("Gateway unhealthy") : tr("Gateway status unavailable")}
          </span>
        ) : (
          <p className="muted" style={{ margin: 0 }}>{tr("Process reachable")}. {tr("Historical traffic and credential checks; inference is verified separately.")}</p>
        )}
      </div>
      <div className="row-actions">
        <div className="seg" aria-label={tr("Time range")}>
          {["1d", "7d", "30d", "90d"].map(value => (
            <button key={value} type="button" aria-pressed={range === value} className={range === value ? "seg-on" : ""} onClick={() => onRange(value)}>
              {value}
            </button>
          ))}
        </div>
        {onRefresh && <ReloadButton label={tr("Refresh")} title={tr("Refresh overview")} onClick={onRefresh} />}
      </div>
    </div>
    {health.status === "error" && statusMessage(health)}
    {health.stale && <ReadFreshness resource="Process health" state={health} />}
    <dl className="dashboard-summary">
      <div><dt>{tr("Requests ·")} {range}</dt><dd>{summary ? int(summary.totalRequests) : "—"}</dd><small className="muted">{summary ? tr("{0} est. cost", {0: String(usd(summary.totalCost))}) : "\u00a0"}</small></div>
      <div><dt>{tr("Tokens")}</dt><dd>{summary ? num(summary.totalTokens) : "—"}</dd><small className="muted">{summary ? tr("{0} in · {1} out", {0: String(num(summary.promptTokens)),1: String(num(summary.completionTokens))}) : "\u00a0"}</small></div>
      <div><dt>{tr("Success rate")}</dt><dd>{summary ? pctText(summary.successRatePct) : "—"}</dd><small className="muted">{summary ? tr("{0} failed", {0: String(int(Math.max(0, summary.totalRequests - Math.round(summary.totalRequests * (summary.successRatePct / 100)))))}) : "\u00a0"}</small></div>
      <div><dt>{tr("Average latency")}</dt><dd>{summary ? ms(summary.avgLatencyMs) : "—"}</dd><small className="muted">{tr("end-to-end dispatch")}</small></div>
      <div><dt>{tr("Accounts enabled")}</dt><dd>{conns.status === "ok" ? `${accounts.filter(a => a.isActive).length}/${accounts.length}` : "—"}</dd><small className={problems.length > 0 ? "bad" : "muted"}>{conns.status === "ok" ? (problems.length > 0 ? tr("{0} needing attention", {0: String(problems.length)}) : tr("{0} provider pools", {0: String(pools.length)})) : "\u00a0"}</small></div>
    </dl>
    <div className="dashboard-primary">
      <section className="dashboard-region">
        <div className="section-head">
          <h2>{tr("Traffic")}</h2>
          <div className="row-actions">
            <div className="seg" role="group" aria-label={tr("Chart metric")}>
              {(["requests", "totalTokens", "cost"] as const).map(m => (
                <button key={m} type="button" aria-pressed={metric === m} className={metric === m ? "seg-on" : ""} onClick={() => setMetric(m)}>
                  {tr(m === "totalTokens" ? "tokens" : m)}
                </button>
              ))}
            </div>
            <Link to="/usage">{tr("Usage report →")}</Link>
          </div>
        </div>
        {stats.stale && <ReadFreshness resource="Traffic" state={stats} />}
        {stats.status === "ok" ? <TrafficGraph days={stats.data?.dailyTrend ?? []} metric={metric} /> : statusMessage(stats)}
      </section>
      <section className="dashboard-region">
        <div className="section-head"><h2>{tr("Credential checks")}</h2><Link to="/providers">{tr("Manage →")}</Link></div>
        {conns.stale && <ReadFreshness resource="Provider accounts" state={conns} />}
        {conns.status !== "ok" ? statusMessage(conns) : pools.length ? (
          <ul className="dashboard-list">
            {pools.map(pool => {
              const pct = pool.active > 0 ? Math.round((pool.healthy / pool.active) * 100) : 0;
              const barTone = pool.problems ? "bad" : pool.healthy > 0 ? "ok" : pool.unchecked > 0 ? "warn" : "ok";
              return (
                <li key={pool.id}>
                  <div className="section-head" style={{ marginBottom: 2 }}>
                    <Link to={`/providers/${encodeURIComponent(pool.id)}`}><strong>{pool.name}</strong></Link>
                    <small>{pool.active}/{pool.total} {tr("enabled")}</small>
                  </div>
                  <span className={pool.problems ? "bad" : "muted"}>
                    {pool.healthy} {tr("credential checks passed ·")} {pool.unchecked} {tr("unchecked")}{pool.problems ? ` · ${pool.problems} ${tr("problems")}` : ""}
                  </span>
                  <div className="meter" style={{ marginTop: 4 }}>
                    <div className={`meter-fill ${barTone}`} style={{ width: `${pct}%` }} />
                  </div>
                </li>
              );
            })}
          </ul>
        ) : <p className="muted">{tr("Connect a provider to start routing requests.")}</p>}
      </section>
    </div>
    <div className="dashboard-secondary">
      <section className="dashboard-region">
        <div className="section-head"><h2>{tr("Recent activity")}</h2><Link to="/activity?errors=true">{tr("View errors →")}</Link></div>
        {logs.stale && <ReadFreshness resource="Recent activity" state={logs} />}
        {logs.status !== "ok" ? statusMessage(logs) : logs.data?.length ? (
          <ul className="dashboard-list">
            {logs.data.slice(0, 6).map(log => (
              <li key={log.id}>
                <div className="section-head" style={{ marginBottom: 0 }}>
                  <Link to={`/activity?q=${encodeURIComponent(log.model ?? "")}`} style={{ textDecoration: "none" }}>
                    <ModelName id={log.model ?? tr("Unknown model")} name={lookup(log.model ?? "", log.provider)} />
                  </Link>
                  <Link className={log.status && log.status >= 400 ? "bad" : "ok"} to={log.status && log.status >= 400 ? "/activity?errors=true" : "/activity"}>
                    {log.status ?? "—"}
                  </Link>
                </div>
                <small>{when(log.timestamp)} · {ms(log.duration)}</small>
              </li>
            ))}
          </ul>
        ) : <p className="muted">{tr("No recent requests")}</p>}
      </section>

      <section className="dashboard-region">
        <div className="section-head"><h2>{tr("Top models ·")} {range}</h2><Link to="/models">{tr("Catalog →")}</Link></div>
        {stats.status !== "ok" ? statusMessage(stats) : topModels.length ? (
          <ul className="dashboard-list">
            {topModels.map((m: Analytics["byModel"][number] & { rawModel?: string }) => {
              const widthPct = Math.max(4, Math.round((m.requests / maxModelReqs) * 100));
              return (
                <li key={`${m.provider}-${m.model}`}>
                  <div className="section-head" style={{ marginBottom: 2 }}>
                    <Link to={`/activity?q=${encodeURIComponent(m.model)}`} style={{ textDecoration: "none" }}>
                      <ModelName id={m.model} name={lookup(m.rawModel || m.model, m.provider)} />
                    </Link>
                    <small>{int(m.requests)} {tr("req")} · {num(m.totalTokens)} {tr("tok")}</small>
                  </div>
                  <div className="meter">
                    <div className="meter-fill ok" style={{ width: `${widthPct}%`, background: "var(--accent-bright)" }} />
                  </div>
                </li>
              );
            })}
          </ul>
        ) : <p className="muted">{tr("No model usage recorded in this range.")}</p>}
      </section>

      <section className="dashboard-region">
        <div className="section-head"><h2>{tr("Account problems")}</h2><Link to="/quota">{tr("Quotas →")}</Link></div>
        {conns.status !== "ok" ? statusMessage(conns) : problems.length ? (
          <ul className="dashboard-list">
            {problems.slice(0, 6).map(({ account, reason }) => (
              <li key={account.id}>
                <div className="section-head" style={{ marginBottom: 2 }}>
                  <Link to={`/providers/${encodeURIComponent(account.provider)}`}>{account.name ?? account.id}</Link>
                  <div className="row-actions" style={{ gap: 4 }}>
                    <button type="button" className="btn-ghost" style={{ padding: "2px 7px", fontSize: 14 }} disabled={actionsDisabled} onClick={() => void releaseCooldown(account.id)}>{tr("Clear")}</button>
                    <button type="button" className="btn-ghost" style={{ padding: "2px 7px", fontSize: 14 }} disabled={actionsDisabled} onClick={() => void testAccount(account.id)}>{tr("Test")}</button>
                  </div>
                </div>
                <span className="bad">{reason}</span>
              </li>
            ))}
          </ul>
        ) : <p className="muted">{tr("No account problems reported. Unchecked accounts are listed in provider health.")}</p>}
      </section>
    </div>
  </div>;
}
