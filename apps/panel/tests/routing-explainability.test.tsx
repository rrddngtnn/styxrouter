import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RoutingTraceTable, traceExplanation, type RoutingTraceEvent } from "../src/components/RoutingTrace.tsx";
import { translate } from "../src/lib/preferences-core.ts";

const event: RoutingTraceEvent = {
  time: 1_700_000_000_000, kind: "selection", reason: "selected", provider: "ab1234567890", account: "fe1234567890",
};

test("shared trace table keeps filter codes and shows decision details, including zero pin age", () => {
  const html = renderToStaticMarkup(<RoutingTraceTable events={[
    { ...event, source: "new-session-priority", effectiveStrategy: "priority", selectedPriority: 2, pinAgeMs: 0, pinTtlMs: 1_800_000 },
    { ...event, reason: "quotaPreflight" },
    { ...event, kind: "outcome", reason: "upstreamHttpError", status: 429 },
  ]} />);
  for (const text of ["Routing decision trace table", "<code>selected</code>", "New session used priority order",
    "Effective strategy", "Selected priority: #2", "Pin age: 0ms", "Pin TTL (idle): 30 min", "quotaPreflight",
    "Skipped: blocked by quota preflight", "upstreamHttpError", "429", "ab123456 / fe123456"]) expect(html).toContain(text);
});

test("legacy events and unknown sources do not imply a cause or a session pin", () => {
  const html = renderToStaticMarkup(<RoutingTraceTable events={[event, { ...event, source: "unknown-source" }]} />);
  expect(html).toContain("<code>selected</code>");
  for (const text of ["unknown-source", "priority order", "Pin age", "Pin TTL", "Effective strategy"]) expect(html).not.toContain(text);
});

test("Indonesian trace explains selection and skips while keeping diagnostic identifiers separate", () => {
  const id = (key: string, values?: Record<string, string | number>) => translate("id", key, values);
  expect(traceExplanation({ ...event, source: "existing-session-affinity" }, id)).toBe("Sesi tetap menggunakan akun yang terikat");
  expect(traceExplanation({ ...event, reason: "rateLimited" }, id)).toBe("Dilewati: akun dalam masa jeda");
  for (const source of ["new-session-priority", "oauth-capacity", "quota-filter", "cooldown-failover", "explicit-pin", "exclusive-lease"]) {
    const label = traceExplanation({ ...event, source }, id);
    expect(label).toBeTruthy();
    expect(label).not.toBe(traceExplanation({ ...event, source }, key => key));
  }
  for (const label of ["Effective strategy", "Selected priority", "Pin age", "Pin TTL (idle)"]) expect(id(label)).not.toBe(label);
});

test("a downgraded Fast request is explained in both languages", () => {
  const outcome: RoutingTraceEvent = { ...event, kind: "outcome", reason: "fastDowngraded" };
  const english = traceExplanation(outcome, key => key);
  expect(english).toBe("Fast was requested, but the upstream processed it at Standard");
  expect(traceExplanation(outcome, key => translate("id", key))).not.toBe(english);
  expect(traceExplanation({ ...outcome, reason: "upstreamHttpError" }, key => key)).toBeNull();
});
