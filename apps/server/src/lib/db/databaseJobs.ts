import { getDbInstance } from "./core";
import { canUseWorker, enqueueDatabaseJob } from "./jobQueue.ts";
import { executeJob, type DatabaseJob, type JobResults } from "./jobProtocol.ts";

export async function runDatabaseJob<Job extends DatabaseJob>(job: Job): Promise<JobResults[Job["kind"]]> {
  const db = getDbInstance();
  // Memory databases, non-native adapters and caller-owned transactions must
  // keep using the original connection. Never retry a dispatched operation.
  const pending = canUseWorker(db) ? enqueueDatabaseJob(db, job) : null;
  const result = pending ? await pending : executeJob(db, job);
  return result as JobResults[Job["kind"]];
}
