export type VisitFor = "tenant" | "neighbour" | "none";

export const scheduleTestInbox = "zhuyubskl@gmail.com";
export const scheduleTestCopy = "zhuyubskl@hotmail.com";

export function cleanVisitFor(value: unknown): VisitFor {
  return value === "neighbour" || value === "none" ? value : "tenant";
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
