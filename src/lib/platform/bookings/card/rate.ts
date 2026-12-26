const windowMs = 10 * 60 * 1000;
const maxHits = 8;
const hits = new Map<string, number[]>();

export function allowBookingPublicHit(key: string, now = Date.now()): boolean {
  const id = key.trim().slice(0, 160);
  if (!id) return true;
  const recent = (hits.get(id) ?? []).filter((time) => now - time < windowMs);
  if (recent.length >= maxHits) {
    hits.set(id, recent);
    return false;
  }
  recent.push(now);
  hits.set(id, recent);
  return true;
}

export function resetBookingPublicLimits(): void {
  hits.clear();
}
