import { toast } from "sonner";
import { api } from "../lib/api.ts";
import { when } from "../lib/format.ts";
import { useTranslator } from "../lib/useTranslator.ts";
import { TableScroll } from "./TableScroll.tsx";

export interface RoutingTraceEvent {
  time: number;
  kind: "selection" | "outcome";
  provider: string;
  account: string;
  reason: string;
  requestId?: string;
  cooldownMs?: number;
  status?: number;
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

export function RoutingTraceTable({ events }: { events: RoutingTraceEvent[] }) {
  const tr = useTranslator();
  return <div className="card" style={{ padding: 0, overflow: "hidden" }}>
    <TableScroll label={tr("Routing decision trace table")} stickyPrimary>
      <table className="table">
        <thead><tr>
          <th>{tr("Time")}</th><th>{tr("Kind")}</th><th>{tr("Reason")}</th><th>{tr("Status")}</th>
          <th>{tr("Cooldown")}</th><th>{tr("Request ID")}</th><th>{tr("Provider / Account")}</th>
        </tr></thead>
        <tbody>{events.map((ev, idx) => (
          <tr key={`${ev.time}-${idx}`}>
            <td className="muted">{when(new Date(ev.time).toISOString())}</td>
            <td><span className="vendor-badge">{ev.kind}</span></td>
            <td><code>{ev.reason}</code></td>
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
