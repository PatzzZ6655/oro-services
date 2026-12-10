/** Exact Notion Status option after the first tenant text. It is the first chase step. */
export const firstBookingNotionStatus = "Contacting Tenant 0";

/** Exact Notion Status option when the job is already in quoting. */
export const firstBookingQuoteStatus = "Quoting (Contacting Tenant)";

/** Existing Notion date. Make uses it for contact reminders. It is not renamed. */
export const firstBookingAtField = "Last Contact Attempt At";

/** Status to write, or null when the job has already left the first-contact step. */
export function statusAfterFirstBooking(current: string): string | null {
  const name = current.trim();
  if (name === "New Work Order" || name === "Draft" || name === "") return firstBookingNotionStatus;
  if (name === "Quoting") return firstBookingQuoteStatus;
  return null;
}

export function firstBookingNotionProperties(input: { currentStatus: string; existingAt: string; now: string }): {
  properties: Record<string, unknown>;
  status: string;
  at: string;
} {
  const at = input.existingAt.trim() || input.now;
  const next = statusAfterFirstBooking(input.currentStatus);
  const properties: Record<string, unknown> = {};
  if (!input.existingAt.trim()) properties[firstBookingAtField] = { date: { start: at } };
  if (next) properties.Status = { select: { name: next } };
  return { properties, status: next ?? input.currentStatus.trim(), at };
}
