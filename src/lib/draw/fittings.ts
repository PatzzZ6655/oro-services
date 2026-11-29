import { closestOnSegment, deflectionDegrees, distance, type Pt } from "@/lib/draw/geometry";
import { bendIgnoreDegrees, type Service } from "@/lib/draw/standards";

export type BendKind = "bend-22" | "bend-45" | "bend-90";

export type FittingRun = {
  id: string;
  service: Service;
  status: "existing" | "new";
  points: readonly Pt[];
};

export type FittingSymbol = { kind: string; x: number; y: number };

export type FittingTally = {
  bends: Record<BendKind, number>;
  junctions: number;
  symbols: Record<string, number>;
};

export function bendKind(degrees: number): BendKind | null {
  if (degrees < bendIgnoreDegrees) return null;
  if (degrees < 33) return "bend-22";
  if (degrees < 60) return "bend-45";
  return "bend-90";
}

export function bendLabel(kind: BendKind): string {
  if (kind === "bend-22") return "22.5° bend";
  if (kind === "bend-45") return "45° bend";
  return "90° bend";
}

function emptyTally(): FittingTally {
  return { bends: { "bend-22": 0, "bend-45": 0, "bend-90": 0 }, junctions: 0, symbols: {} };
}

function cell(point: Pt, tolerance: number): string {
  return `${Math.round(point.x / tolerance)}:${Math.round(point.y / tolerance)}`;
}

function isTerminal(points: readonly Pt[], point: Pt, tolerance: number): boolean {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) return false;
  return distance(point, first) <= tolerance || distance(point, last) <= tolerance;
}

/** Bends from the angle at each interior vertex. A tee is a branch onto another run, counted once. */
export function countFittings(runs: readonly FittingRun[], symbols: readonly FittingSymbol[], tolerance: number): FittingTally {
  const tally = emptyTally();
  const ordered = runs.filter((run) => run.status === "new" && run.points.length >= 2);
  for (const run of ordered) {
    for (let index = 1; index < run.points.length - 1; index += 1) {
      const before = run.points[index - 1];
      const bend = run.points[index];
      const after = run.points[index + 1];
      if (!before || !bend || !after) continue;
      const kind = bendKind(deflectionDegrees(before, bend, after));
      if (kind) tally.bends[kind] += 1;
    }
  }
  const seen = new Set<string>();
  for (const run of ordered) {
    const ends = [run.points[0], run.points[run.points.length - 1]].filter((point): point is Pt => Boolean(point));
    for (const end of ends) {
      for (const other of ordered) {
        if (other.id === run.id || other.service !== run.service) continue;
        for (let index = 0; index < other.points.length - 1; index += 1) {
          const start = other.points[index];
          const finish = other.points[index + 1];
          if (!start || !finish) continue;
          const hit = closestOnSegment(end, start, finish);
          if (hit.distance > tolerance || isTerminal(other.points, hit.point, tolerance)) continue;
          const key = `${other.service}:${cell(hit.point, tolerance)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          tally.junctions += 1;
        }
      }
    }
  }
  for (const symbol of symbols) {
    tally.symbols[symbol.kind] = (tally.symbols[symbol.kind] ?? 0) + 1;
  }
  return tally;
}
