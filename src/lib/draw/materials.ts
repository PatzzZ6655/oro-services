import { countFittings, type FittingRun, type FittingSymbol, type FittingTally } from "@/lib/draw/fittings";
import { lengthMm, type Pt } from "@/lib/draw/geometry";
import { pipeLengthMetres, serviceLabel, solventJointsPerTin, solventTinLabel, type Service } from "@/lib/draw/standards";

export type MeasuredSegment = {
  service: Service;
  status: "existing" | "new";
  sizeMm: number;
  material: string;
  points: readonly Pt[];
};

export type MaterialRow = {
  service: Service;
  serviceLabel: string;
  sizeMm: number;
  material: string;
  metres: number;
  lengths: number;
};

export type GlueRow = { service: Service; serviceLabel: string; tins: number; label: string };

export type MaterialList = { rows: MaterialRow[]; glue: GlueRow[]; fittings: FittingTally };

function roundMetres(mm: number): number {
  return Math.round((mm / 1000) * 1000) / 1000;
}

export function lengthsOf(metres: number): number {
  if (!(metres > 0)) return 0;
  return Math.ceil(metres / pipeLengthMetres - 1e-9);
}

function usesSolvent(material: string): boolean {
  return /pvc|dwv/i.test(material);
}

export function materialList(
  segments: readonly MeasuredSegment[],
  runs: readonly FittingRun[],
  symbols: readonly FittingSymbol[],
  mmPerPx: number,
  tolerance: number,
): MaterialList {
  const grouped = new Map<string, MaterialRow>();
  const solventServices = new Set<Service>();
  for (const segment of segments) {
    if (segment.status !== "new" || !(mmPerPx > 0)) continue;
    const metres = roundMetres(lengthMm(segment.points, mmPerPx));
    if (!(metres > 0)) continue;
    const key = `${segment.service}|${segment.sizeMm}|${segment.material}`;
    const current = grouped.get(key) ?? {
      service: segment.service,
      serviceLabel: serviceLabel[segment.service],
      sizeMm: segment.sizeMm,
      material: segment.material,
      metres: 0,
      lengths: 0,
    };
    current.metres = Math.round((current.metres + metres) * 1000) / 1000;
    current.lengths = lengthsOf(current.metres);
    grouped.set(key, current);
    if (usesSolvent(segment.material)) solventServices.add(segment.service);
  }
  const fittings = countFittings(runs, symbols, tolerance);
  const glue: GlueRow[] = [];
  for (const service of solventServices) {
    const tally = countFittings(runs.filter((run) => run.service === service), [], tolerance);
    const joints = Object.values(tally.bends).reduce((sum, count) => sum + count, 0) + tally.junctions;
    if (joints <= 0) continue;
    glue.push({
      service,
      serviceLabel: serviceLabel[service],
      tins: Math.ceil(joints / solventJointsPerTin),
      label: solventTinLabel,
    });
  }
  const rows = [...grouped.values()].sort((left, right) => left.service.localeCompare(right.service) || left.sizeMm - right.sizeMm || left.material.localeCompare(right.material));
  return { rows, glue, fittings };
}
