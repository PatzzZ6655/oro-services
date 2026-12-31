/** A synchronous gate: React state alone cannot stop two clicks in the same render. */
export async function withExclusiveAction(lock: { current: boolean }, action: () => Promise<void>): Promise<boolean> {
  if (lock.current) return false;
  lock.current = true;
  try {
    await action();
    return true;
  } finally {
    lock.current = false;
  }
}
