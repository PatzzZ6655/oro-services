import { closestOnSegment, distance, type Pt } from "@/lib/draw/geometry";
import type { Run, SegmentProps } from "@/lib/draw/model";

export function splitRunAt(run: Run, index: number, point: Pt): Run {
  const start = run.points[index];
  const end = run.points[index + 1];
  const segment = run.segments[index];
  if (!start || !end || !segment) return run;
  if (distance(point, start) < 4 || distance(point, end) < 4) return run;
  const points = [...run.points.slice(0, index + 1), point, ...run.points.slice(index + 1)];
  const copy: SegmentProps = { ...segment };
  const segments = [...run.segments.slice(0, index + 1), copy, ...run.segments.slice(index + 1)];
  return { ...run, points, segments };
}

export function splitRunAtSymbols(run: Run, symbols: readonly Pt[], tolerance: number): Run {
  let next = run;
  for (const symbol of symbols) {
    for (let index = 0; index < next.points.length - 1; index += 1) {
      const start = next.points[index];
      const end = next.points[index + 1];
      if (!start || !end) continue;
      const hit = closestOnSegment(symbol, start, end);
      if (hit.distance > tolerance || hit.t < 0.05 || hit.t > 0.95) continue;
      next = splitRunAt(next, index, hit.point);
      break;
    }
  }
  return next;
}
