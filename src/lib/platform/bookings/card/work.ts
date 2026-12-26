import { workListLines } from "@/lib/jobs-app/tenant-text";

function asWorkDescription(items: readonly string[] | string): string {
  if (typeof items === "string") return items;
  return items.map((item) => item.trim()).filter(Boolean).join("\n");
}

/** One work item has no marker. Several items use a bullet. Numbered lists are not used. */
export function formatBookingWorkLines(items: readonly string[] | string): string[] {
  return workListLines(asWorkDescription(items));
}

export function formatBookingWorkText(items: readonly string[] | string): string {
  return formatBookingWorkLines(items).join("\n");
}

export function normalizeBookingWorkItems(items: unknown): string[] {
  if (typeof items === "string") {
    return items
      .split(/\n+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  if (!Array.isArray(items)) return [];
  return items.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean);
}
