import { getDbInstance } from "@/lib/db/core";
import { getSupervisor } from "./registry";

export const nineRouterAliases: ReadonlySet<string> = new Set(["9router", "nr"]);

export function nineRouterActive(): boolean {
  if (getSupervisor("9router")?.getStatus().state !== "running") return false;
  try {
    return !!getDbInstance()
      .prepare("SELECT 1 FROM version_manager WHERE tool = ? AND provider_expose = 1")
      .get("9router");
  } catch {
    // Exposure cannot be verified during DB initialization or migration.
    return false;
  }
}
