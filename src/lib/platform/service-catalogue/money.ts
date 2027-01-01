/** Australian GST is 10 percent. All money in this module is integer cents. */

export const GST_PERCENT = 10;
export const MATERIALS_ALLOWANCE_PERCENT = 30;
export const CONSUMABLES_INCLUDED_LIMIT_CENTS = 1000;
export const DEFAULT_INCREMENT_MINUTES = 15;

export function assertCents(value: number, label = "amount"): number {
  if (!Number.isInteger(value)) {
    throw new Error(`${label} must be an integer number of cents.`);
  }
  return value;
}

/** Parse a decimal dollar string into cents without floating-point drift. */
export function dollarsToCents(value: string): number {
  const trimmed = value.trim().replace(/,/g, "");
  const match = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(trimmed);
  if (!match) throw new Error(`Invalid dollar amount: ${value}`);
  const sign = match[1] ? -1 : 1;
  const whole = Number(match[2]);
  const frac = (match[3] ?? "").padEnd(2, "0");
  return sign * (whole * 100 + Number(frac));
}

export function centsToDollarString(cents: number): string {
  assertCents(cents);
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** GST is 10% of the ex-GST cents, rounded half away from zero via Math.round. */
export function gstOnCents(exGstCents: number, gstApplicable = true): number {
  assertCents(exGstCents, "ex-GST amount");
  if (!gstApplicable || exGstCents === 0) return 0;
  const sign = exGstCents < 0 ? -1 : 1;
  return sign * Math.round((Math.abs(exGstCents) * GST_PERCENT) / 100);
}

export function withGst(exGstCents: number, gstApplicable = true): {
  amountExGstCents: number;
  gstCents: number;
  amountIncGstCents: number;
} {
  const gstCents = gstOnCents(exGstCents, gstApplicable);
  return {
    amountExGstCents: exGstCents,
    gstCents,
    amountIncGstCents: exGstCents + gstCents,
  };
}

/**
 * Recover the unique ex-GST cents whose 10% GST reconstructs the published
 * inc-GST amount. $550.00 inc GST is $500.00 ex GST. $750.00 inc GST is
 * $681.82 ex GST, because $681.82 + $68.18 GST = $750.00.
 */
export function exGstFromIncCents(incGstCents: number, gstApplicable = true): number {
  assertCents(incGstCents, "inc-GST amount");
  if (!gstApplicable) return incGstCents;
  const sign = incGstCents < 0 ? -1 : 1;
  const target = Math.abs(incGstCents);
  const candidate = Math.round((target * 10) / 11);
  for (const delta of [0, -1, 1, -2, 2]) {
    const ex = candidate + delta;
    if (ex >= 0 && ex + gstOnCents(ex, true) === target) return sign * ex;
  }
  throw new Error(`No lossless ex-GST amount reconstructs ${incGstCents} inc-GST cents.`);
}

/** Apply a whole-number percent and round half away from zero. */
export function applyPercentCents(cents: number, percent: number): number {
  assertCents(cents);
  if (!Number.isInteger(percent)) throw new Error("percent must be an integer.");
  const sign = cents < 0 ? -1 : 1;
  return sign * Math.round((Math.abs(cents) * percent) / 100);
}

export function roundUpToIncrement(minutes: number, incrementMinutes = DEFAULT_INCREMENT_MINUTES): number {
  if (!Number.isFinite(minutes) || minutes < 0) {
    throw new Error("On-site minutes must be a non-negative number.");
  }
  if (!Number.isInteger(incrementMinutes) || incrementMinutes <= 0) {
    throw new Error("Increment minutes must be a positive integer.");
  }
  if (minutes === 0) return 0;
  return Math.ceil(minutes / incrementMinutes) * incrementMinutes;
}

export function formatHoursLabel(minutes: number): string {
  const hours = minutes / 60;
  if (Number.isInteger(hours)) return hours === 1 ? "1 hr" : `${hours} hrs`;
  const rounded = Math.round(hours * 100) / 100;
  return `${rounded} hrs`;
}

export function formatMinutesLabel(minutes: number): string {
  if (minutes === 60) return "1-hr";
  if (minutes % 60 === 0) return `${minutes / 60}-hr`;
  return `${minutes} mins`;
}

/** Preserve a GST-inclusive advertised price exactly; round the GST component, not the gross price. */
export function splitInclusiveGst(incGstCents: number, gstApplicable = true) {
  assertCents(incGstCents, "inclusive amount");
  const gstCents=gstApplicable?Math.sign(incGstCents)*Math.round(Math.abs(incGstCents)/11):0;
  return {amountIncGstCents:incGstCents,gstCents,amountExGstCents:incGstCents-gstCents};
}
