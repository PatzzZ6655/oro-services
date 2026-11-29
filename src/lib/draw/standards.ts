/**
 * Minimum drain grades used as the assumed grade on a new drainage segment.
 *
 * AS/NZS 3500.2 clause 3.4 (minimum grade of drains). The ratios below are the
 * figures commonly applied in practice: DN 65 at 1:40 (2.5%) and DN 100 at
 * 1:60 (1.65%). 1:60 is exactly 1.666…% and is written here as 1.65%.
 * TO VERIFY against the licensed copy of the current standard before this
 * is used on a lodged drawing. Other sizes in this table are the same kind
 * of working figure and are also TO VERIFY.
 */
export const minDrainGrades = [
  { sizeMm: 65, oneIn: 40, percent: 2.5 },
  { sizeMm: 80, oneIn: 60, percent: 1.65 },
  { sizeMm: 100, oneIn: 60, percent: 1.65 },
  { sizeMm: 150, oneIn: 100, percent: 1 },
  { sizeMm: 225, oneIn: 150, percent: 0.67 },
] as const;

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
  return assumed ? `${label} assumed` : label;
}
