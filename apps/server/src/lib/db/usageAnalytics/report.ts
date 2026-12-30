import type { SqliteAdapter } from "../adapters/types.ts";
import { getErrorTypeBreakdown, getFallbackStats } from "../callLogQueries.ts";
import { buildPresetUnifiedSource, buildUnifiedSource } from "./sources.ts";
import * as queries from "./queries.ts";

// Only filter values cross the worker boundary. Build all SQL, including the
// placeholder lists, here rather than accepting statements from a message.
export interface ReportFilters {
  overview: boolean;
  provider: string | null;
  apiKeyIds: string[];
  sinceIso: string | null;
  untilIso: string | null;
  rawCutoffDate: string;
  heatmapStart: string;
  presets: Array<{ range: string; sinceIso: string | null }>;
}

export function readReport(db: SqliteAdapter, filters: ReportFilters) {
  const { overview, provider, sinceIso, untilIso, rawCutoffDate, heatmapStart, apiKeyIds } = filters;
  const apiKeyParams: Record<string, string> = {};
  const slots = apiKeyIds.map((id, i) => {
    apiKeyParams[`apiKey${i}`] = id;
    return `@apiKey${i}`;
  }).join(",");
  const apiKeyWhere = slots ? `(api_key_name IN (${slots}) OR api_key_id IN (${slots}))` : "";
  const source = { sinceIso, untilIso, rawCutoffDate, provider, apiKeyWhere, apiKeyParams };
  const { unifiedSource: sql, unifiedParams: bind } = buildUnifiedSource(source);
  const conditions: string[] = [];
  const params: Record<string, string> = { ...apiKeyParams };
  const heatmapConditions = ["timestamp >= @heatmapStart"];
  const heatmapParams: Record<string, string> = { heatmapStart, ...apiKeyParams };
  if (provider) {
    conditions.push("LOWER(provider) = LOWER(@provider)");
    heatmapConditions.push("LOWER(provider) = LOWER(@provider)");
    params.provider = heatmapParams.provider = provider;
  }
  if (sinceIso) {
    conditions.push("timestamp >= @since");
    params.since = sinceIso;
  }
  if (untilIso) {
    conditions.push("timestamp <= @until");
    params.until = untilIso;
  }
  if (apiKeyWhere) {
    conditions.push(apiKeyWhere);
    heatmapConditions.push(apiKeyWhere);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const keyWhere = `${where ? where + " AND" : "WHERE"} ((api_key_id IS NOT NULL AND api_key_id != '') OR (api_key_name IS NOT NULL AND api_key_name != ''))`;

  const read = () => ({
    // The API-key facade also initializes schema and loads key material. The
    // report only needs the current labels, from the same snapshot as usage.
    apiKeys: overview ? [] : db.prepare("SELECT id, name FROM api_keys").all() as { id: string; name: string }[],
    summaryRow: queries.getUsageSummary(db, sql, bind),
    dailyRows: queries.getDailyUsage(db, sql, bind),
    dailyCostRows: queries.getDailyCostRows(db, sql, bind),
    modelRows: queries.getModelUsageRows(db, sql, bind),
    heatmapRows: overview ? [] : queries.getHeatmapRows(db, heatmapConditions, heatmapParams),
    providerRows: overview ? [] : queries.getProviderUsageRows(db, sql, bind),
    accountCostRows: overview ? [] : queries.getAccountCostRows(db, where, params),
    accountRows: overview ? [] : queries.getAccountUsageRows(db, where, params),
    apiKeyRows: overview ? [] : queries.getApiKeyUsageRows(db, keyWhere, params),
    apiKeyMetadataRows: overview ? [] : queries.getApiKeyMetadataRows(db, keyWhere, params),
    weeklyRows: overview ? [] : queries.getWeeklyPatternRows(db, sql, bind),
    fallbackRow: overview ? null : getFallbackStats(db, where, params),
    errorBreakdown: overview ? [] : getErrorTypeBreakdown(db, where, params),
    presetRows: overview ? [] : filters.presets.map(({ range, sinceIso }) => {
      const preset = buildPresetUnifiedSource({ ...source, sinceIso, untilIso: null });
      return { range, rows: queries.getPresetCostModelRows(db, preset.unifiedSource, preset.unifiedParams) };
    }),
  });
  // One read snapshot even if the host saves usage mid-report. The sql.js
  // fallback has no second connection and schedules a save on transaction().
  return db.driver === "sql.js" ? read() : db.transaction(read)();
}
