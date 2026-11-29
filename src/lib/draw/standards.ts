/**
 * Figures used while drawing. `unverified` means this repo has not read the
 * licensed standard. A public summary or an older edition is not a substitute
 * for the copy Pat lodges against.
 *
 * Confirmed in the ABCB report "Sanitary plumbing and drainage pipe sizing"
 * (LCE17364-004, 11 September 2019), which quotes AS/NZS 3500.2:2018:
 * basin 1 FU, shower 2 FU, sink 3 FU, WC 4 FU with a cistern and 6 FU with a flush valve.
 *
 * Other numbers are the figures a public summary of AS/NZS 3500.2:2025 gives
 * (Archidocky, citing the clauses named on each row). They are unverified.
 */
export type StandardFigure = { unverified: boolean; source: string };

export const abcbFixtureSource = "ABCB report LCE17364-004, quoting AS/NZS 3500.2:2018";
export const summarySource = "Public summary of AS/NZS 3500.2:2025 (not the licensed standard)";

export const minDrainGrades: { sizeMm: number; oneIn: number; percent: number; unverified: true; source: string }[] = [
  { sizeMm: 65, oneIn: 40, percent: 2.5, unverified: true, source: `${summarySource}, Table 3.4.1` },
  { sizeMm: 80, oneIn: 60, percent: 1.65, unverified: true, source: `${summarySource}, Table 3.4.1` },
  { sizeMm: 100, oneIn: 60, percent: 1.65, unverified: true, source: `${summarySource}, Table 3.4.1` },
  { sizeMm: 125, oneIn: 80, percent: 1.25, unverified: true, source: `${summarySource}, Table 3.4.1` },
  { sizeMm: 150, oneIn: 100, percent: 1, unverified: true, source: `${summarySource}, Table 3.4.1` },
  { sizeMm: 225, oneIn: 154, percent: 0.65, unverified: true, source: `${summarySource}, Table 3.4.1` },
];

/** A bend flatter than this is treated as straight and is not counted. */
export const bendIgnoreDegrees = 15;

/** Planning allowance only. Not a clause in AS/NZS 3500. */
export const pipeLengthMetres = 6;

/** Planning allowance: one tin of solvent cement per this many PVC joints. */
export const solventJointsPerTin = 12;

export const solventTinLabel = "250 ml solvent cement (estimate)";

export const services = ["water", "drainage", "gas"] as const;
export type Service = (typeof services)[number];

export const serviceLabel: Record<Service, string> = {
  water: "Water",
  drainage: "Drainage",
  gas: "Gas",
};

export const serviceColour: Record<Service, string> = {
  water: "#1d4ed8",
  drainage: "#9a3412",
  gas: "#a16207",
};

export const pipeSizes: Record<Service, number[]> = {
  water: [15, 20, 25, 32, 40, 50],
  drainage: [40, 50, 65, 80, 100, 150],
  gas: [15, 20, 25, 32, 40],
};

export const pipeMaterials: Record<Service, string[]> = {
  water: ["PEX", "Copper", "PVC"],
  drainage: ["PVC DWV", "PVC"],
  gas: ["Copper", "PEX", "PE"],
};

export const defaultSize: Record<Service, number> = { water: 20, drainage: 100, gas: 20 };
export const defaultMaterial: Record<Service, string> = { water: "PEX", drainage: "PVC DWV", gas: "Copper" };

export const routes = ["underground", "wall", "ceiling", "above"] as const;
export type Route = (typeof routes)[number];

export const routeLabel: Record<Route, string> = {
  underground: "Underground",
  wall: "In wall",
  ceiling: "Ceiling / roof space",
  above: "Above ground",
};

export function defaultGrade(sizeMm: number): { oneIn: number; percent: number } | null {
  const exact = minDrainGrades.find((row) => row.sizeMm === sizeMm);
  if (exact) return { oneIn: exact.oneIn, percent: exact.percent };
  const smaller = [...minDrainGrades].reverse().find((row) => row.sizeMm <= sizeMm);
  if (smaller) return { oneIn: smaller.oneIn, percent: smaller.percent };
  const smallest = minDrainGrades[0];
  return smallest ? { oneIn: smallest.oneIn, percent: smallest.percent } : null;
}

export function gradeText(oneIn: number, percent: number, assumed: boolean): string {
  const label = `1:${oneIn} (${percent}%)`;
  return assumed ? `${label} unverified` : label;
}

export type FixtureKind = "wc" | "basin" | "shower" | "bath" | "sink" | "trough" | "dishwasher" | "washing-machine";

export const fixtureUnitRatings: Record<FixtureKind, { units: number; unverified: boolean; source: string; ownPipeMm: number }> = {
  wc: { units: 4, unverified: false, source: abcbFixtureSource, ownPipeMm: 100 },
  basin: { units: 1, unverified: false, source: abcbFixtureSource, ownPipeMm: 40 },
  shower: { units: 2, unverified: false, source: abcbFixtureSource, ownPipeMm: 40 },
  sink: { units: 3, unverified: false, source: abcbFixtureSource, ownPipeMm: 50 },
  bath: { units: 4, unverified: true, source: `${summarySource}, Table 6.3(A)`, ownPipeMm: 40 },
  trough: { units: 5, unverified: true, source: `${summarySource}, Table 6.3(A)`, ownPipeMm: 40 },
  dishwasher: { units: 3, unverified: true, source: `${summarySource}, Table 6.3(A)`, ownPipeMm: 40 },
  "washing-machine": { units: 5, unverified: true, source: `${summarySource}, Table 6.3(A)`, ownPipeMm: 40 },
};

/** Most fixture units a vented drain may carry at its least grade. Unverified. */
export const drainCapacityAtMinGrade: { sizeMm: number; fixtureUnits: number; unverified: true; source: string }[] = [
  { sizeMm: 65, fixtureUnits: 25, unverified: true, source: `${summarySource}, Table 3.3.1` },
  { sizeMm: 80, fixtureUnits: 61, unverified: true, source: `${summarySource}, Table 3.3.1` },
  { sizeMm: 100, fixtureUnits: 165, unverified: true, source: `${summarySource}, Table 3.3.1` },
  { sizeMm: 150, fixtureUnits: 855, unverified: true, source: `${summarySource}, Table 3.3.1` },
];

/** Longest unvented fixture pipe to a vented drain, in metres. A blank means the summary gives no figure. */
export const unventedToDrainMetres: Partial<Record<FixtureKind, number>> = {
  basin: 10,
  shower: 10,
  sink: 10,
  trough: 10,
  "washing-machine": 10,
  wc: 10,
};

export const ioNearWcMetres = 2.5;
export const ioSpacingMetres = 30;
export const otherPipeCoverMm = 300;
export const vehicleCoverMm = 500;

/** Planning volume only. Not a clause. Trench width is the pipe plus 300 mm, bedding 100 mm deep. */
export const beddingSideMm = 150;
export const beddingDepthMm = 100;

export function isFixtureKind(kind: string): kind is FixtureKind {
  return kind in fixtureUnitRatings;
}

export function suggestedDrainSize(fixtureUnits: number): number {
  const row = drainCapacityAtMinGrade.find((item) => fixtureUnits <= item.fixtureUnits);
  return row?.sizeMm ?? 150;
}

export function sizeLabel(sizeMm: number): string {
  return `DN ${sizeMm}`;
}
