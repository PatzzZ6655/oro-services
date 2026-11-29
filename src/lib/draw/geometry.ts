export type Pt = { x: number; y: number };

export function distance(a: Pt, b: Pt): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function polylineLength(points: readonly Pt[]): number {
  let total = 0;
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const next = points[index];
    if (previous && next) total += distance(previous, next);
  }
  return total;
}

/** Millimetres represented by one image pixel, from two clicks and a typed distance. */
export function mmPerPixel(a: Pt, b: Pt, realMm: number): number | null {
  const pixels = distance(a, b);
  if (pixels <= 0 || !(realMm > 0)) return null;
  return realMm / pixels;
}

export function lengthMm(points: readonly Pt[], scale: number): number {
  if (!(scale > 0)) return 0;
  return polylineLength(points) * scale;
}

/** Shift locks the next point to the nearest 45° from the previous point. */
export function snapAngle(from: Pt, to: Pt, shift: boolean): Pt {
  if (!shift) return { x: to.x, y: to.y };
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return { x: to.x, y: to.y };
  const step = Math.PI / 4;
  const snapped = Math.round(Math.atan2(dy, dx) / step) * step;
  return { x: from.x + Math.cos(snapped) * length, y: from.y + Math.sin(snapped) * length };
}

/** Degrees turned at `bend`, 0 when the line carries straight on. */
export function deflectionDegrees(before: Pt, bend: Pt, after: Pt): number {
  const incoming = Math.atan2(bend.y - before.y, bend.x - before.x);
  const outgoing = Math.atan2(after.y - bend.y, after.x - bend.x);
  let turn = outgoing - incoming;
  while (turn > Math.PI) turn -= Math.PI * 2;
  while (turn < -Math.PI) turn += Math.PI * 2;
  return Math.abs(turn) * (180 / Math.PI);
}

export function closestOnSegment(point: Pt, start: Pt, end: Pt): { point: Pt; distance: number; t: number } {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq === 0 ? 0 : Math.min(1, Math.max(0, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSq));
  const projected = { x: start.x + dx * t, y: start.y + dy * t };
  return { point: projected, distance: distance(point, projected), t };
}
