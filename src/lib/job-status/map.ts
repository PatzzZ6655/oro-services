/**
 * Source of truth for Notion Jobs Status options, read 1 Dec 2026.
 * Emoro: collection e2a99c4d-87e9-4f3d-a99f-35d777781c32
 * Emporo: collection e9b91037-f9ca-8388-abb9-87e3f743cb6d
 * `label` is the exact Notion option. It is never shortened.
 */

export type BusinessId = "emoro" | "emporo";

export type MainStatus =
  | "new"
  | "contacting"
  | "quoting"
  | "in_progress"
  | "finished"
  | "invoicing"
  | "complete"
  | "closed";

export const mainStatusLabels: Record<MainStatus, string> = {
  new: "新工单 New",
  contacting: "联系租客 Contacting Tenant",
  quoting: "报价 Quoting",
  in_progress: "施工中 In Progress",
  finished: "完工待开票 Finished, to invoice",
  invoicing: "开票收款 Invoicing",
  complete: "完成 Complete",
  closed: "关闭 Closed",
};

export type StatusOption = {
  /** Exact Notion Status option. Also the sub-status label. */
  label: string;
  main: MainStatus;
  emoro: boolean;
  emporo: boolean;
  /** Included in the SMS helper dropdown. */
  sms: boolean;
};

const both = { emoro: true, emporo: true };
const emoroOnly = { emoro: true, emporo: false };
const emporoOnly = { emoro: false, emporo: true };

function row(label: string, main: MainStatus, who: { emoro: boolean; emporo: boolean }, sms: boolean): StatusOption {
  return { label, main, ...who, sms };
}

export const statusOptions: readonly StatusOption[] = [
  row("Draft", "new", both, false),
  row("New Work Order", "new", both, true),
  row("Contacting Tenant 0", "contacting", both, true),
  row("Contacting Tenant 1", "contacting", both, true),
  row("Contacting Tenant 2", "contacting", both, true),
  row("Contacting Tenant 3 Cc PM", "contacting", both, true),
  row("Contacting Tenant (Waiting)", "contacting", both, true),
  row("Time Confirming", "contacting", both, true),
  row("Scheduled", "contacting", both, true),
  row("Job Key Appointing", "contacting", both, true),
  row("Quoting (Collect Key)", "quoting", both, true),
  row("Quoting (Contacting Tenant)", "quoting", both, true),
  row("Quoting (Time Confirming)", "quoting", both, true),
  row("Quoting (Scheduled)", "quoting", both, true),
  row("Quoting", "quoting", both, true),
  row("Awaiting Approval", "quoting", both, false),
  row("Quote (Approved)", "quoting", both, true),
  row("In Progress (Collect Key)", "in_progress", both, true),
  row("In Progress", "in_progress", both, true),
  row("In Progress (Contacting Tenant)", "in_progress", both, true),
  row("In Progress (Time Confirming)", "in_progress", both, true),
  row("In Progress (Scheduled)", "in_progress", both, true),
  row("In Progress (Waiting)", "in_progress", both, true),
  row("In Progress (Purchase Material)", "in_progress", both, true),
  row("In Progress (Customer Service)", "in_progress", both, true),
  row("In Progress (Return Key)", "in_progress", both, true),
  row("Return Visit", "in_progress", both, false),
  row("Variation 1", "in_progress", both, false),
  row("Variation 2", "in_progress", both, false),
  row("Mark as Job Finish", "finished", both, false),
  row("Invoicing (deposit)", "invoicing", both, false),
  row("Invoicing (deposit)_received", "invoicing", both, false),
  row("Invoicing (Stage 1)", "invoicing", both, false),
  row("Invoicing (Stage 1)_received", "invoicing", both, false),
  row("Invoicing (Stage 2)", "invoicing", both, false),
  row("Invoicing (Stage 2)_received", "invoicing", both, false),
  row("Invoicing (final)", "invoicing", both, false),
  row("Overdued", "invoicing", both, false),
  row("Complete", "complete", both, false),
  row("Aftercare", "complete", both, false),
  row("Aftercare (Contacting Tenant)", "complete", both, true),
  row("Aftercare (Time Confirming)", "complete", both, true),
  row("Aftercare (Scheduled)", "complete", both, true),
  row("Cancelled", "closed", both, false),
  row("Bad Debt", "closed", both, false),
  row("Refund", "closed", emoroOnly, false),
  row("Combined", "closed", emporoOnly, false),
];

/** Copied from the Notion Status property. A new option must be added to statusOptions or the test fails. */
export const notionStatusOptions = {
  emoro: [
    "Draft",
    "New Work Order",
    "Quoting (Collect Key)",
    "Quoting (Contacting Tenant)",
    "Quoting (Time Confirming)",
    "Quoting (Scheduled)",
    "Quoting",
    "Quote (Approved)",
    "Job Key Appointing",
    "Contacting Tenant 0",
    "Contacting Tenant 1",
    "Contacting Tenant 2",
    "Contacting Tenant 3 Cc PM",
    "Contacting Tenant (Waiting)",
    "Time Confirming",
    "Scheduled",
    "Awaiting Approval",
    "In Progress (Collect Key)",
    "In Progress",
    "In Progress (Contacting Tenant)",
    "In Progress (Time Confirming)",
    "In Progress (Scheduled)",
    "In Progress (Waiting)",
    "In Progress (Purchase Material)",
    "In Progress (Customer Service)",
    "In Progress (Return Key)",
    "Variation 1",
    "Variation 2",
    "Return Visit",
    "Mark as Job Finish",
    "Invoicing (deposit)",
    "Invoicing (deposit)_received",
    "Invoicing (Stage 1)",
    "Invoicing (Stage 1)_received",
    "Invoicing (Stage 2)",
    "Invoicing (Stage 2)_received",
    "Invoicing (final)",
    "Aftercare",
    "Aftercare (Contacting Tenant)",
    "Aftercare (Time Confirming)",
    "Aftercare (Scheduled)",
    "Complete",
    "Refund",
    "Overdued",
    "Cancelled",
    "Bad Debt",
  ],
  emporo: [
    "Draft",
    "New Work Order",
    "Quoting (Collect Key)",
    "Quoting (Contacting Tenant)",
    "Quoting (Time Confirming)",
    "Quoting (Scheduled)",
    "Quoting",
    "Quote (Approved)",
    "Job Key Appointing",
    "Contacting Tenant 0",
    "Contacting Tenant 1",
    "Contacting Tenant 2",
    "Contacting Tenant 3 Cc PM",
    "Contacting Tenant (Waiting)",
    "Time Confirming",
    "Scheduled",
    "Awaiting Approval",
    "In Progress (Collect Key)",
    "In Progress",
    "In Progress (Contacting Tenant)",
    "In Progress (Time Confirming)",
    "In Progress (Scheduled)",
    "In Progress (Waiting)",
    "In Progress (Purchase Material)",
    "In Progress (Customer Service)",
    "In Progress (Return Key)",
    "Variation 1",
    "Variation 2",
    "Return Visit",
    "Mark as Job Finish",
    "Invoicing (deposit)",
    "Invoicing (deposit)_received",
    "Invoicing (Stage 1)",
    "Invoicing (Stage 1)_received",
    "Invoicing (Stage 2)",
    "Invoicing (Stage 2)_received",
    "Invoicing (final)",
    "Aftercare",
    "Aftercare (Contacting Tenant)",
    "Aftercare (Time Confirming)",
    "Aftercare (Scheduled)",
    "Complete",
    "Combined",
    "Overdued",
    "Cancelled",
    "Bad Debt",
  ],
} as const;

const byLabel = new Map(statusOptions.map((option) => [option.label, option]));

export type MappedStatus = { main: MainStatus; sub: string; label: string; mainLabel: string };

export function mapStatus(option: string): MappedStatus | null {
  const found = byLabel.get(option.trim());
  if (!found) return null;
  return { main: found.main, sub: found.label, label: found.label, mainLabel: mainStatusLabels[found.main] };
}

export function requireStatus(option: string): MappedStatus {
  const found = mapStatus(option);
  if (!found) throw new Error(`Unmapped Notion status: ${option}`);
  return found;
}

export function smsStatuses(business: BusinessId): string[] {
  return statusOptions.filter((option) => option.sms && option[business]).map((option) => option.label);
}

/** Dropdown order. Contacting Tenant (Waiting) sits with the other contact steps. */
export const smsJobStageOrder = [
  "New Work Order",
  "Contacting Tenant 0",
  "Contacting Tenant 1",
  "Contacting Tenant 2",
  "Contacting Tenant 3 Cc PM",
  "Contacting Tenant (Waiting)",
  "Quoting (Collect Key)",
  "Quoting (Contacting Tenant)",
  "Quoting",
  "Quote (Approved)",
  "Time Confirming",
  "Scheduled",
  "Quoting (Time Confirming)",
  "Quoting (Scheduled)",
  "Job Key Appointing",
  "In Progress (Collect Key)",
  "In Progress",
  "In Progress (Contacting Tenant)",
  "In Progress (Time Confirming)",
  "In Progress (Scheduled)",
  "In Progress (Waiting)",
  "In Progress (Purchase Material)",
  "In Progress (Customer Service)",
  "In Progress (Return Key)",
  "Aftercare (Contacting Tenant)",
  "Aftercare (Time Confirming)",
  "Aftercare (Scheduled)",
] as const;

export const finishStatus = "Mark as Job Finish";
export const returnVisitStatus = "Return Visit";
/** A locked time in 联系租客. Other stages use their own "(Scheduled)" option. */
export const bookedStatus = "Scheduled";
export const reachedStatus = "Time Confirming";

export const contactingTenantStatusOrder = [
  "Contacting Tenant 0",
  "Contacting Tenant 1",
  "Contacting Tenant 2",
  "Contacting Tenant 3 Cc PM",
  "Contacting Tenant (Waiting)",
] as const;

/** Same colour groups the jobs board already uses. Quoting (Contacting Tenant) stays with contacting. */
export function boardGroup(option: string): "contacting_tenant" | "in_progress" | "to_invoice" | "scheduled" | "bad_debt" | null {
  const name = option.trim();
  if (!name) return null;
  if (name === "Bad Debt") return "bad_debt";
  if (name === "Time Confirming" || name.endsWith("(Time Confirming)")) return "contacting_tenant";
  if (name === "Scheduled" || name.endsWith("(Scheduled)")) return "scheduled";
  if (/contacting/i.test(name)) return "contacting_tenant";
  if (name.startsWith("In Progress")) return "in_progress";
  if (name === "Mark as Job Finish" || name.startsWith("Invoicing")) return "to_invoice";
  const mapped = mapStatus(name);
  if (
    mapped?.main === "new" && name !== "Draft" ||
    name === "Job Key Appointing" ||
    name === "Quote (Approved)" ||
    name === "Awaiting Approval" ||
    name === "Return Visit" ||
    name.startsWith("Quoting") ||
    name.startsWith("Variation")
  ) {
    return "scheduled";
  }
  return null;
}

export function renderOroCommonPy(): string {
  const lines = statusOptions.map((option) => {
    const companies = [option.emoro ? "emoro" : "", option.emporo ? "emporo" : ""].filter(Boolean).join(", ");
    return `    ${JSON.stringify(option.label)}: {"main": ${JSON.stringify(option.main)}, "label": ${JSON.stringify(option.label)}, "companies": ${JSON.stringify(companies)}},`;
  });
  return [
    "# Generated from src/lib/job-status/map.ts. Do not edit by hand.",
    "# Not deployed. OpenClaw can copy this table.",
    "STATUS_MAP = {",
    ...lines,
    "}",
    "",
  ].join("\n");
}
