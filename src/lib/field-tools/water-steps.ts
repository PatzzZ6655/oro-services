import { asConstructedBusinessDays, type AuthorityId, type ScenarioId, scenarios } from "@/lib/field-tools/water-steps-rules";

export type WaterJob = {
  id: string;
  address: string;
  authority: AuthorityId;
  scenario: ScenarioId;
  councilName: string;
  distributor: "" | "ausnet" | "multinet" | "agn";
  ticks: Record<string, boolean>;
  applicationNumber: string;
  pic: string;
  approvalRef: string;
  worksFinished: string;
  notes: string;
  updatedAt: string;
};

export type WaterJobSummary = { id: string; address: string; scenario: string; updatedAt: string };

export const unverifiedLabel = "unverified - check";

export function authorityFromWater(names: string[]): AuthorityId | null {
  const yvw = names.some((name) => name === "Yarra Valley Water");
  const sew = names.some((name) => name === "South East Water");
  if (yvw && !sew) return "yvw";
  if (sew && !yvw) return "sew";
  return null;
}

export function isScenario(value: string): value is ScenarioId {
  return scenarios.some((item) => item.id === value);
}

/** Weekends are skipped. Public holidays are not in the sources, so they are not skipped. */
export function addBusinessDays(isoDate: string, days: number): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate) || !Number.isInteger(days) || days < 0) return null;
  const [year, month, day] = isoDate.split("-").map(Number);
  const date = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1));
  if (Number.isNaN(date.getTime())) return null;
  let left = days;
  while (left > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    const weekday = date.getUTCDay();
    if (weekday !== 0 && weekday !== 6) left -= 1;
  }
  return date.toISOString().slice(0, 10);
}

export function asConstructedDue(worksFinished: string): string | null {
  if (!worksFinished) return null;
  return addBusinessDays(worksFinished, asConstructedBusinessDays);
}

export function reminderState(worksFinished: string, today: string): { due: string; status: "due" | "soon" | "overdue" | "none" } {
  const due = asConstructedDue(worksFinished);
  if (!due || !/^\d{4}-\d{2}-\d{2}$/.test(today)) return { due: due ?? "", status: "none" };
  if (today > due) return { due, status: "overdue" };
  if (today === due) return { due, status: "due" };
  return { due, status: "soon" };
}
