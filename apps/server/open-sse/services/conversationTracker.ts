import { runDatabaseJob } from "../../src/lib/db/databaseJobs.ts";
import { prepareConversation, type ResolveConversationIdInput, type ResolveConversationIdResult } from "./conversationTracking.ts";

export * from "./conversationTracking.ts";

export async function resolveConversationId(
  input: ResolveConversationIdInput
): Promise<ResolveConversationIdResult> {
  // Submit before yielding: preserve arrival order, the caller's transaction
  // and the reset fence. Workers import only the connection-explicit module.
  return runDatabaseJob({ kind: "conversation", input: prepareConversation(input) });
}
