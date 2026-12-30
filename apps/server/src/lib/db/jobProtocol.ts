import { trackConversation, type ConversationJob } from "../../../open-sse/services/conversationTracking.ts";
import type { SqliteAdapter } from "./adapters/types.ts";
import { readReport, type ReportFilters } from "./usageAnalytics/report.ts";
import { getProviderDailyUsageRows } from "./usageAnalytics/queries.ts";
import { buildUnifiedSource } from "./usageAnalytics/sources.ts";
import { writeCallLog, writeUsage, type CallLogSummary, type UsageWrite } from "./historyWrites.ts";

type DailyFilters = Pick<ReportFilters, "sinceIso" | "untilIso" | "rawCutoffDate">;
export type DatabaseJob =
  | { kind: "conversation"; input: ConversationJob }
  | { kind: "usage"; input: UsageWrite }
  | { kind: "callLog"; input: CallLogSummary }
  | { kind: "report"; input: ReportFilters }
  | { kind: "daily"; input: DailyFilters };

export interface JobResults {
  conversation: ReturnType<typeof trackConversation>;
  usage: ReturnType<typeof writeUsage>;
  callLog: void;
  report: ReturnType<typeof readReport>;
  daily: ReturnType<typeof getProviderDailyUsageRows>;
}

export interface JobMessage {
  id: number;
  file: string;
  driver: "node:sqlite" | "bun:sqlite";
  job: DatabaseJob;
}

export type JobReply = { id: number; ok: true; result: JobResults[keyof JobResults] }
  | { id: number; ok: false };

export function executeJob(db: SqliteAdapter, job: DatabaseJob): JobResults[keyof JobResults] {
  switch (job.kind) {
    case "conversation": return trackConversation(db, job.input);
    case "usage": return writeUsage(db, job.input);
    case "callLog": return writeCallLog(db, job.input);
    case "report": return readReport(db, job.input);
    case "daily": {
      const { unifiedSource, unifiedParams } = buildUnifiedSource({
        ...job.input, apiKeyWhere: "", apiKeyParams: {},
      });
      return getProviderDailyUsageRows(db, unifiedSource, unifiedParams);
    }
    default: throw new Error("Unknown database operation");
  }
}
