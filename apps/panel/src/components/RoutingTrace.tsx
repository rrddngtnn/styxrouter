import { toast } from "sonner";
import { api } from "../lib/api.ts";
import { int, ms, when } from "../lib/format.ts";
import { useTranslator } from "../lib/useTranslator.ts";
import { TableScroll } from "./TableScroll.tsx";
import "./routing-trace.css";

export interface RoutingTraceEvent {
  time: number;
  kind: "selection" | "outcome";
  provider: string;
  account: string;
  reason: string;
  requestId?: string;
  cooldownMs?: number;
  status?: number;
  source?: string;
  effectiveStrategy?: string;
  selectedPriority?: number;
  pinAgeMs?: number;
  pinTtlMs?: number;
}

export interface RoutingTracePayload {
  scope?: { storage?: string; retention?: string; maxEvents?: number; instanceId?: string };
  events: RoutingTraceEvent[];
}

export function useClearModelLocks(setBusy: (busy: boolean) => void, reload: () => void) {
  const tr = useTranslator();
  return async () => {
    setBusy(true);
    try {
      const { cleared } = await api.post<{ cleared: number }>("/api/process-health/clear-model-locks");
      toast.success(tr("Cleared {0} in-memory model lock(s)", { 0: cleared }));
      reload();
    } catch (e) {
      toast.error(e instanceof Error ? tr(e.message) : String(e));
    } finally {
      setBusy(false);
    }
  };
}

const sourceLabels: Record<string, string> = {
  "new-session-priority": "New session used priority order",
  "existing-session-affinity": "Session kept its pinned account",
  "oauth-capacity": "Switched to an OAuth account with more capacity",
  "quota-filter": "Switched after a quota check",
  "cooldown-failover": "Switched because of a cooldown",
  "explicit-pin": "Explicit account pin",
  "exclusive-lease": "Exclusive account lease",
  "forced-connection": "Routing target specified the account",
  "account-strategy": "Account strategy",
  priority: "Priority order",
};
const skipLabels: Record<string, string> = {
  excluded: "excluded from this attempt",
  modelExcluded: "excluded by account model rule",
  modelNotAdvertised: "model not advertised",
  rateLimited: "account on cooldown",
  terminalStatus: "account unavailable",
  codexScopeLimited: "model scope cooldown",
  modelLocked: "model-locked in this process",
  quotaPolicy: "quota policy threshold reached",
  quotaExhausted: "quota exhausted",
  quotaPreflight: "blocked by quota preflight",
  outsidePin: "different pinned account",
  leaseUnavailable: "reserved for an exclusive lease",
  oauthCapacity: "another OAuth account had more capacity",
  projectPreference: "project availability favored another account",
};

type Translator = ReturnType<typeof useTranslator>;
export function traceExplanation(event: RoutingTraceEvent, tr: Translator) {
  if (event.kind !== "selection") {
    return event.reason === "fastDowngraded" ? tr("Fast was requested, but the upstream processed it at Standard") : null;
  }
  if (event.reason === "selected" && event.source && Object.hasOwn(sourceLabels, event.source)) return tr(sourceLabels[event.source]);
  if (event.reason === "available") return tr("Passed initial checks");
  if (Object.hasOwn(skipLabels, event.reason)) return tr("Skipped: {0}", { 0: tr(skipLabels[event.reason]) });
  return null;
}

function pinDuration(value: number, tr: Translator) {
  return value < 60_000 ? ms(value) : tr("{0} min", { 0: int(Math.round(value / 6_000) / 10) });
}

function TraceReason({ event, tr }: { event: RoutingTraceEvent; tr: Translator }) {
  const explanation = traceExplanation(event, tr);
  return <td className="trace-reason">
    <code>{event.reason}</code>
    {explanation && <div>{explanation}</div>}
    {event.reason === "selected" && <>
      {event.effectiveStrategy && <small className="muted">{tr("Effective strategy")}: <code>{event.effectiveStrategy}</code></small>}
      {event.selectedPriority != null && <small className="muted">{tr("Selected priority")}: #{int(event.selectedPriority)}</small>}
      {event.pinAgeMs != null && <small className="muted">{tr("Pin age")}: {pinDuration(event.pinAgeMs, tr)}</small>}
      {event.pinTtlMs != null && <small className="muted">{tr("Pin TTL (idle)")}: {pinDuration(event.pinTtlMs, tr)}</small>}
    </>}
  </td>;
}

export function RoutingTraceTable({ events }: { events: RoutingTraceEvent[] }) {
  const tr = useTranslator();
  return <div className="card" style={{ padding: 0, overflow: "hidden" }}>
    <TableScroll label={tr("Routing decision trace table")} stickyPrimary>
      <table className="table routing-trace">
        <thead><tr>
          <th>{tr("Time")}</th><th>{tr("Reason")}</th><th>{tr("Kind")}</th><th>{tr("Status")}</th>
          <th>{tr("Cooldown")}</th><th>{tr("Request ID")}</th><th>{tr("Provider / Account")}</th>
        </tr></thead>
        <tbody>{events.map((ev, idx) => (
          <tr key={`${ev.time}-${idx}`}>
            <td className="muted">{when(new Date(ev.time).toISOString())}</td>
            <TraceReason event={ev} tr={tr} />
            <td><span className="vendor-badge">{tr(ev.kind === "selection" ? "Selection" : "Outcome")}</span></td>
            <td>{ev.status ?? "—"}</td>
            <td>{ev.cooldownMs == null ? "—" : `${Math.round(ev.cooldownMs / 1000)}s`}</td>
            <td><code>{ev.requestId ?? "—"}</code></td>
            <td><code>{ev.provider.slice(0, 8)} / {ev.account.slice(0, 8)}</code></td>
          </tr>
        ))}</tbody>
      </table>
    </TableScroll>
  </div>;
}
