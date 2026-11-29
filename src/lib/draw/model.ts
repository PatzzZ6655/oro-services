import type { Pt } from "@/lib/draw/geometry";
import { defaultGrade, defaultMaterial, defaultSize, type Route, type Service } from "@/lib/draw/standards";
import type { MeasuredSegment } from "@/lib/draw/materials";
import type { FittingRun } from "@/lib/draw/fittings";

export type FixtureRoute = "wall" | "slab" | "mixed";
export type CheckState = "open" | "fixed" | "intentional";

export type SuggestedRoute = {
  id: string;
  fixtureId: string;
  choice: FixtureRoute;
  points: Pt[];
  kept: boolean[];
};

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
  vertical: "flat" | "rise" | "drop";
};

export type Run = {
  id: string;
  service: Service;
  status: Status;
  points: Pt[];
  segments: SegmentProps[];
};

export type PlacedSymbol = {
  id: string;
  kind: string;
  x: number;
  y: number;
  label: string;
  fixtureRoute?: FixtureRoute;
  suggested?: boolean;
};
export type NoteItem = { id: string; x: number; y: number; text: string };
export type DimensionItem = { id: string; a: Pt; b: Pt };

export type Sheet = {
  background: string;
  runs: Run[];
  symbols: PlacedSymbol[];
  notes: NoteItem[];
  dimensions: DimensionItem[];
  suggestions: SuggestedRoute[];
};

export type Drawing = {
  version: 1;
  id: string;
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
  checks: Record<string, CheckState>;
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
  { kind: "vent", label: "Vent riser (VP)", group: "Drainage" },
  { kind: "rise", label: "Rises", group: "Drainage" },
  { kind: "drop", label: "Drops", group: "Drainage" },
  { kind: "wc", label: "WC", group: "Fixtures" },
  { kind: "basin", label: "Basin", group: "Fixtures" },
  { kind: "shower", label: "Shower", group: "Fixtures" },
  { kind: "bath", label: "Bath", group: "Fixtures" },
  { kind: "sink", label: "Sink", group: "Fixtures" },
  { kind: "trough", label: "Laundry trough", group: "Fixtures" },
  { kind: "dishwasher", label: "Dishwasher", group: "Fixtures" },
  { kind: "washing-machine", label: "Washing machine", group: "Fixtures" },
  { kind: "hws", label: "HWS", group: "Hot water" },
  { kind: "ptr", label: "PTR", group: "Hot water" },
  { kind: "tmv", label: "TMV", group: "Hot water" },
  { kind: "gas-meter", label: "Gas meter", group: "Meters" },
  { kind: "regulator", label: "Regulator", group: "Meters" },
  { kind: "water-meter", label: "Water meter", group: "Meters" },
  { kind: "stop-valve", label: "Stop valve", group: "Valves" },
  { kind: "gate-valve", label: "Gate valve", group: "Valves" },
  { kind: "ball-valve", label: "Ball valve", group: "Valves" },
  { kind: "check-valve", label: "Check valve", group: "Valves" },
  { kind: "backflow", label: "Backflow", group: "Valves" },
  { kind: "other", label: "Other", group: "Other" },
] as const;

export function emptySheet(): Sheet {
  return { background: "", runs: [], symbols: [], notes: [], dimensions: [], suggestions: [] };
}

export function drawingTitle(address: string): string {
  const title = address.replace(/\s+/g, " ").trim();
  return title.slice(0, 160) || "Untitled drawing";
}

export function emptyDrawing(drawnBy: string, date: string, id = ""): Drawing {
  return {
    version: 1,
    id,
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
    checks: {},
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
    vertical: "flat",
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
        route: segment.route,
        points: [start, end],
      });
    });
  }
  return rows;
}

export function fittingRuns(runs: readonly Run[]): FittingRun[] {
  return runs.map((run) => ({ id: run.id, service: run.service, status: run.status, points: run.points }));
}

function asPoint(value: unknown): Pt | null {
  if (!value || typeof value !== "object") return null;
  const point = value as Pt;
  if (typeof point.x !== "number" || typeof point.y !== "number") return null;
  return { x: point.x, y: point.y };
}

function normalizeSheet(value: Partial<Sheet> | undefined): Sheet {
  const sheet = { ...emptySheet(), ...value };
  sheet.runs = (value?.runs ?? []).map((run) => ({
    ...run,
    segments: (run.segments ?? []).map((segment) => ({ ...segmentDefaults(run.service), ...segment, vertical: segment.vertical === "rise" || segment.vertical === "drop" ? segment.vertical : "flat" as const })),
  }));
  sheet.suggestions = (value?.suggestions ?? []).flatMap((item) => {
    const points = (item.points ?? []).map(asPoint).filter((point): point is Pt => Boolean(point));
    if (points.length < 2 || (item.choice !== "wall" && item.choice !== "slab" && item.choice !== "mixed")) return [];
    return [{ ...item, points, kept: points.slice(1).map((_, index) => item.kept?.[index] === true) }];
  });
  return sheet;
}

export function parseDrawing(value: unknown, fallback: Drawing): Drawing {
  if (!value || typeof value !== "object") return fallback;
  const row = value as Partial<Drawing>;
  if (row.version !== 1 || !row.floors?.gf || !row.floors?.ff) return fallback;
  const id = typeof row.id === "string" && row.id.trim() ? row.id.trim() : fallback.id;
  const checks: Record<string, CheckState> = {};
  if (row.checks && typeof row.checks === "object") {
    for (const [key, state] of Object.entries(row.checks)) {
      if (state === "fixed" || state === "intentional" || state === "open") checks[key] = state;
    }
  }
  return {
    ...fallback,
    ...row,
    id,
    address: typeof row.address === "string" ? row.address.slice(0, 160) : fallback.address,
    checks,
    floors: {
      gf: normalizeSheet(row.floors.gf),
      ff: normalizeSheet(row.floors.ff),
    },
  };
}

/** Wait after the last change, but never go longer than the window between server saves. */
export function nextSaveDelay(msSinceLastSave: number, windowMs = 20_000): number {
  if (!Number.isFinite(msSinceLastSave) || msSinceLastSave < 0) return windowMs;
  if (msSinceLastSave >= windowMs) return 0;
  return windowMs - msSinceLastSave;
}

export function fittedSize(width: number, height: number, maxEdge = 1600): { width: number; height: number } {
  const edge = Math.max(width, height);
  if (!(edge > maxEdge) || edge <= 0) return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
  const scale = maxEdge / edge;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
