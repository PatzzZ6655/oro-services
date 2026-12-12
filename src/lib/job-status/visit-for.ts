import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Query } from "@/lib/jobs/queries";
import { isTestJob } from "@/lib/platform/test-job";

export type VisitFor = "tenant" | "neighbour" | "none";

export const scheduleTestInbox = "zhuyubskl@gmail.com";

export function cleanVisitFor(value: unknown): VisitFor {
  return value === "neighbour" || value === "none" ? value : "tenant";
}

/** A test booking may email only the test inbox. A real booking keeps the address it was given. */
export function scheduleMailAllowed(phone: string, to: string): boolean {
  if (!to.includes("@")) return false;
  if (!isTestJob(phone)) return true;
  return to.trim().toLowerCase() === scheduleTestInbox;
}

/** One soft sentence. Empty when the tenant's name was not stored. */
export function neighbourTenantLine(tenantName: string): string {
  const name = tenantName.trim().split(/\s+/)[0] ?? "";
  if (!name || name.toLowerCase() === "there") return "";
  return `${name} at the property knows about this visit.`;
}

export function neighbourScheduleEmail(input: {
  address: string;
  when: string;
  tenantName: string;
  mention: boolean;
  brand: string;
  cancelled: boolean;
}): string {
  const place = input.address.trim() || "the property";
  const when = input.when.trim() || "the arranged time";
  const brand = input.brand.trim() || "ORO";
  const lead = input.cancelled
    ? `Just letting you know we've cancelled the visit at ${place} on ${when}.`
    : `We've booked a visit at ${place} for ${when}.`;
  const mention = input.mention ? neighbourTenantLine(input.tenantName) : "";
  return [
    "Hi there,",
    "",
    lead,
    mention,
    "",
    "Kind regards,",
    brand,
  ].filter((line, index, all) => line !== "" || all[index - 1] !== "").join("\n");
}

/** Adds the visit-for columns. Safe to run more than once. */
export async function ensureVisitForColumns(query: Query): Promise<void> {
  const source = readFileSync(join(process.cwd(), "db/migrations/041_visit_for.sql"), "utf8");
  for (const statement of source.split(";").map((part) => part.trim()).filter(Boolean)) {
    await query(statement);
  }
}
