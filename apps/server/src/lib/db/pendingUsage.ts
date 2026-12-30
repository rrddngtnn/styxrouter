// Streams may finish without awaiting their usage receipt. Policy checks for
// that same key must not read an older token counter or USD total meanwhile.
const pending = new Map<string, Set<Promise<unknown>>>();

export function trackUsageWrite(key: string | null, write: Promise<unknown>) {
  if (!key) return;
  const writes = pending.get(key) ?? new Set<Promise<unknown>>();
  pending.set(key, writes);
  writes.add(write);
  const remove = () => {
    writes.delete(write);
    if (!writes.size) pending.delete(key);
  };
  void write.then(remove, remove);
}

export function hasPendingUsage(key: string): boolean {
  return pending.has(key);
}

export async function waitForUsageWrites(key: string): Promise<void> {
  // Fence receipts submitted before this check. Continuously arriving new
  // requests must not extend the wait indefinitely.
  const writes = pending.get(key);
  if (writes) await Promise.all(writes);
}
