import "./helpers/test-secrets";
import { expect, test } from "bun:test";
import { createLazyConnectionView } from "../src/lib/db/providers/lazyConnectionView";
import { compareP2CConnections } from "../src/sse/services/auth";

test("P2C ranks an unset or malformed priority behind rank 1", () => {
  const view = (id: string, priority: unknown) => createLazyConnectionView({ id, provider: "codex", priority });
  for (const unset of [null, undefined, "garbage"]) {
    expect(compareP2CConnections("codex", view("a-unset", unset), view("z-first", 1))).toBeGreaterThan(0);
  }
});
