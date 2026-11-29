import { fieldConstants, type StairKind } from "@/lib/field-tools/constants";

export type StairCheck = {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  pass: boolean;
};

export type FractionInches = {
  whole: number;
  numerator: number;
  denominator: number;
  text: string;
};

function finite(value: number): boolean {
  return Number.isFinite(value);
}

export function hypotenuse(a: number, b: number): number | null {
  if (!finite(a) || !finite(b) || a <= 0 || b <= 0) return null;
  return Math.hypot(a, b);
}

export function rightAngleDelta(a: number, b: number, measured: number): number | null {
  const expected = hypotenuse(a, b);
  if (expected == null || !finite(measured) || measured <= 0) return null;
  return measured - expected;
}

export function triangle345(multiple: number): { three: number; four: number; five: number } | null {
  if (!finite(multiple) || multiple <= 0) return null;
  return { three: 3 * multiple, four: 4 * multiple, five: 5 * multiple };
}

export function parseInches(text: string): number | null {
  const cleaned = text.trim().replace(/-/g, " ").replace(/\s+/g, " ");
  if (!cleaned) return null;
  const mixed = /^(\d+) (\d+)\/(\d+)$/.exec(cleaned);
  if (mixed) {
    const denominator = Number(mixed[3]);
    if (denominator === 0) return null;
    return Number(mixed[1]) + Number(mixed[2]) / denominator;
  }
  const fraction = /^(\d+)\/(\d+)$/.exec(cleaned);
  if (fraction) {
    const denominator = Number(fraction[2]);
    if (denominator === 0) return null;
    return Number(fraction[1]) / denominator;
  }
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  return Number(cleaned);
}

function gcd(a: number, b: number): number {
  let left = Math.abs(a);
  let right = Math.abs(b);
  while (right) {
    const next = right;
    right = left % right;
    left = next;
  }
  return left || 1;
}

export function inchesToMm(inches: number): number | null {
  if (!finite(inches) || inches < 0) return null;
  return inches * fieldConstants.inchToMm.mm;
}

export function mmToInches(mm: number): number | null {
  if (!finite(mm) || mm < 0) return null;
  return mm / fieldConstants.inchToMm.mm;
}

export function nearestFraction(inches: number, denominator = 16): FractionInches | null {
  if (!finite(inches) || inches < 0 || !Number.isInteger(denominator) || denominator <= 0) return null;
  const scaled = Math.round(inches * denominator);
  const whole = Math.floor(scaled / denominator);
  const remainder = scaled - whole * denominator;
  const divisor = gcd(remainder, denominator);
  const numerator = remainder / divisor;
  const reduced = denominator / divisor;
  const text =
    numerator === 0 ? String(whole) : whole === 0 ? `${numerator}/${reduced}` : `${whole} ${numerator}/${reduced}`;
  return { whole, numerator, denominator: reduced, text };
}

/** Fall in millimetres for a run at a gradient of 1:oneIn. */
export function pipeFallMm(lengthM: number, oneIn: number): number | null {
  if (!finite(lengthM) || !finite(oneIn) || lengthM <= 0 || oneIn <= 0) return null;
  return (lengthM * 1000) / oneIn;
}

export function rectangularVolumeM3(lengthM: number, widthM: number, depthM: number): number | null {
  if (![lengthM, widthM, depthM].every((value) => finite(value) && value > 0)) return null;
  return lengthM * widthM * depthM;
}

export function bagCount(volumeM3: number, yieldM3: number): number | null {
  if (!finite(volumeM3) || !finite(yieldM3) || volumeM3 < 0 || yieldM3 <= 0) return null;
  if (volumeM3 === 0) return 0;
  return Math.ceil(volumeM3 / yieldM3);
}

export function rectangleAreaM2(lengthM: number, widthM: number): number | null {
  if (!finite(lengthM) || !finite(widthM) || lengthM <= 0 || widthM <= 0) return null;
  return lengthM * widthM;
}

export function paintLitres(areaM2: number, coats: number, coverageM2PerLitre: number): number | null {
  if (!finite(areaM2) || !finite(coats) || !finite(coverageM2PerLitre)) return null;
  if (areaM2 < 0 || coats <= 0 || coverageM2PerLitre <= 0) return null;
  return (areaM2 * coats) / coverageM2PerLitre;
}

/** Internal volume in litres from the internal diameter, not the nominal DN. */
export function pipeInternalLitres(diameterMm: number, lengthM: number): number | null {
  if (!finite(diameterMm) || !finite(lengthM) || diameterMm <= 0 || lengthM <= 0) return null;
  const radiusM = diameterMm / 2000;
  return Math.PI * radiusM * radiusM * lengthM * 1000;
}

export function addGst(exGst: number): number | null {
  if (!finite(exGst) || exGst < 0) return null;
  return Math.round(exGst * (1 + fieldConstants.gst.rate) * 100) / 100;
}

export function removeGst(incGst: number): number | null {
  if (!finite(incGst) || incGst < 0) return null;
  return Math.round((incGst / (1 + fieldConstants.gst.rate)) * 100) / 100;
}

function within(value: number, min: number, max: number): boolean {
  return value >= min && value <= max;
}

export function stairCheck(
  riserMm: number,
  goingMm: number,
  kind: StairKind,
  riserCount?: number | null,
): StairCheck[] | null {
  if (!finite(riserMm) || !finite(goingMm) || riserMm <= 0 || goingMm <= 0) return null;
  const table = fieldConstants.stairs.tables[kind];
  const slope = 2 * riserMm + goingMm;
  const checks: StairCheck[] = [
    { id: "riser", label: "Riser", value: riserMm, min: table.riser.min, max: table.riser.max, pass: within(riserMm, table.riser.min, table.riser.max) },
    { id: "going", label: "Going", value: goingMm, min: table.going.min, max: table.going.max, pass: within(goingMm, table.going.min, table.going.max) },
    { id: "slope", label: "2R + G", value: slope, min: table.slope.min, max: table.slope.max, pass: within(slope, table.slope.min, table.slope.max) },
  ];
  if (riserCount != null) {
    if (!finite(riserCount) || !Number.isInteger(riserCount) || riserCount <= 0) return null;
    const flight = fieldConstants.stairs.flightRisers;
    checks.push({
      id: "flight",
      label: "Risers in the flight",
      value: riserCount,
      min: flight.min,
      max: flight.max,
      pass: within(riserCount, flight.min, flight.max),
    });
  }
  return checks;
}
