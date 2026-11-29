/** Serialize mutations for one Local request without blocking other requests. */
const pending = new Map<string, Promise<void>>();

export async function withRequestLock<T>(id: string, operation: () => Promise<T>): Promise<T> {
  const previous = pending.get(id) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  pending.set(id, current);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (pending.get(id) === current) pending.delete(id);
  }
}
