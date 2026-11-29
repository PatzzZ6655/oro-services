import type { Pt } from "@/lib/draw/geometry";
import { defaultGrade, defaultMaterial, defaultSize, type Route, type Service } from "@/lib/draw/standards";
import type { MeasuredSegment } from "@/lib/draw/materials";
import type { FittingRun } from "@/lib/draw/fittings";

export type FloorId = "gf" | "ff";
export type Status = "existing" | "new";
export type Purpose = "design" | "as-laid";
export type CompanyId = "emoro" | "emporo";

export type SegmentProps = {
  sizeMm: number;
  material: string;
  route: Route;
  gradeOneIn: number | null;
  gradeAssumed: boolean;
  invert: string;
};

export type Run = {
  id: string;
  service: Service;
  status: Status;
  points: Pt[];
  segments: SegmentProps[];
};

export type PlacedSymbol = { id: string; kind: string; x: number; y: number; label: string };
export type NoteItem = { id: string; x: number; y: number; text: string };
export type DimensionItem = { id: string; a: Pt; b: Pt };

export type Sheet = {
  background: string;
  runs: Run[];
  symbols: PlacedSymbol[];
  notes: NoteItem[];
  dimensions: DimensionItem[];
};

export type Drawing = {
  version: 1;
  purpose: Purpose;
  company: CompanyId;
  address: string;
  job: string;
  drawnBy: string;
  date: string;
  northDeg: number;
  mmPerPx: number | null;
  active: FloorId;
  floors: Record<FloorId, Sheet>;
};

export const companyName: Record<CompanyId, string> = {
  emoro: "Emoro Building",
  emporo: "Emporo Plumbing",
};

export const floorLabel: Record<FloorId, string> = {
  gf: "Ground floor — interior and exterior",
  ff: "First floor — interior only",
};

export const symbolCatalogue = [
  { kind: "io", label: "IO", group: "Drainage" },
  { kind: "org", label: "ORG", group: "Drainage" },
  { kind: "fwg", label: "FWG", group: "Drainage" },
  { kind: "sewer", label: "Sewer connection", group: "Drainage" },
  { kind: "vent", label: "Vent / riser (VP)", group: "Drainage" },
  { kind: "rise", label: "Rises to roof", group: "Drainage" },
  { kind: "drop", label: "Drops underground", group: "Drainage" },
  { kind: "wc", label: "WC", group: "Fixtures" },
  { kind: "basin", label: "Basin", group: "Fixtures" },
  { kind: "shower", label: "Shower", group: "Fixtures" },
  { kind: "bath", label: "Bath", group: "Fixtures" },
  { kind: "sink", label: "Sink", group: "Fixtures" },
  { kind: "trough", label: "Laundry trough", group: "Fixtures" },
  { kind: "dishwasher", label: "Dishwasher", group: "Fixtures" },
  { kind: "washing-machine", label: "Washing machine", group: "Fixtures" },
  { kind: "hws", label: "HWS, PTR, TMV", group: "Fixtures" },
  { kind: "gas-meter", label: "Gas meter", group: "Meters" },
  { kind: "regulator", label: "Regulator", group: "Meters" },
  { kind: "water-meter", label: "Water meter", group: "Meters" },
  { kind: "stop-valve", label: "Stop / isolation valve", group: "Meters" },
  { kind: "backflow", label: "Backflow device", group: "Meters" },
  { kind: "other", label: "Other", group: "Other" },
] as const;

export function emptySheet(): Sheet {
  return { background: "", runs: [], symbols: [], notes: [], dimensions: [] };
}

export function emptyDrawing(drawnBy: string, date: string): Drawing {
  return {
    version: 1,
    purpose: "design",
    company: "emporo",
    address: "",
    job: "",
    drawnBy,
    date,
    northDeg: 0,
    mmPerPx: null,
    active: "gf",
    floors: { gf: emptySheet(), ff: emptySheet() },
  };
}

export function segmentDefaults(service: Service): SegmentProps {
  const grade = service === "drainage" ? defaultGrade(defaultSize.drainage) : null;
  return {
    sizeMm: defaultSize[service],
    material: defaultMaterial[service],
    route: "underground",
    gradeOneIn: grade?.oneIn ?? null,
    gradeAssumed: service === "drainage",
    invert: "",
  };
}

export function makeRun(id: string, service: Service, status: Status, points: Pt[]): Run {
  const segments = points.slice(1).map(() => segmentDefaults(service));
  return { id, service, status, points, segments };
}

export function measuredSegments(runs: readonly Run[]): MeasuredSegment[] {
  const rows: MeasuredSegment[] = [];
  for (const run of runs) {
    run.segments.forEach((segment, index) => {
      const start = run.points[index];
      const end = run.points[index + 1];
      if (!start || !end) return;
      rows.push({
        service: run.service,
        status: run.status,
        sizeMm: segment.sizeMm,
        material: segment.material,
        points: [start, end],
      });
    });
  }
  return rows;
}

export function fittingRuns(runs: readonly Run[]): FittingRun[] {
  return runs.map((run) => ({ id: run.id, service: run.service, status: run.status, points: run.points }));
}

export function parseDrawing(value: unknown, fallback: Drawing): Drawing {
  if (!value || typeof value !== "object") return fallback;
  const row = value as Partial<Drawing>;
  if (row.version !== 1 || !row.floors?.gf || !row.floors?.ff) return fallback;
  return {
    ...fallback,
    ...row,
    floors: {
      gf: { ...emptySheet(), ...row.floors.gf },
      ff: { ...emptySheet(), ...row.floors.ff },
    },
  };
}
