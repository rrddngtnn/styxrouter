import type { SqliteAdapter } from "./adapters/types.ts";
import { getDbInstance } from "./core";

// Public synchronous helpers resolve the current singleton at call time, even
// after a reset. The worker imports only the connection-explicit query modules.
export function mainQuery<Args extends unknown[], Result>(
  query: (db: SqliteAdapter, ...args: Args) => Result
): (...args: Args) => Result {
  return (...args) => query(getDbInstance(), ...args);
}
