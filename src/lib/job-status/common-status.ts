import { notionStatusOptions, type BusinessId } from "@/lib/job-status/map";

/** Options Pat uses. Every other Notion option stays available under More. */
export const commonStatusLabels = [
  "Quoting",
  "Quoting (Contacting Tenant)",
  "Quoting (Scheduled)",
  "Contacting Tenant 0",
  "Contacting Tenant 1",
  "Contacting Tenant 2",
  "Contacting Tenant 3 Cc PM",
  "Scheduled",
  "In Progress",
  "In Progress (Contacting Tenant)",
  "In Progress (Waiting)",
  "In Progress (Customer Service)",
  "Variation 1",
  "Mark as Job Finish",
  "Invoicing (final)",
  "Complete",
  "Cancelled",
  "Overdued",
] as const;

export function statusPickerLists(business: BusinessId): { common: string[]; more: string[] } {
  const all = notionStatusOptions[business] as readonly string[];
  const allowed = new Set<string>(all);
  const common = commonStatusLabels.filter((label) => allowed.has(label));
  const chosen = new Set<string>(common);
  const more = all.filter((label) => !chosen.has(label));
  return { common: [...common], more: [...more] };
}
