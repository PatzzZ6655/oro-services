import { chaseNextStatus, type ChaseStep } from "@/lib/job-status/chase-shared";
import { returnVisitStatus } from "@/lib/job-status/map";
import { isBusiness, type Business } from "@/lib/jobs-app/types";

/** Casual SMS never changes the job. This is always the first selected option. */
export const smsPurposeNone = "none";

export const smsPurposeIds = [
  smsPurposeNone,
  "contacting-1",
  "contacting-2",
  "contacting-3",
  "quoting",
  "in-progress",
  "return-visit",
  "after-sales",
] as const;

export type SmsPurposeId = (typeof smsPurposeIds)[number];

export type SmsPurposeOption = {
  id: SmsPurposeId;
  label: string;
  labelZh: string;
};

export const smsPurposeOptions: readonly SmsPurposeOption[] = [
  { id: smsPurposeNone, label: "Do not change job status (SMS only)", labelZh: "不改变工单状态（只发短信）" },
  { id: "contacting-1", label: "Contacting 1", labelZh: "Contacting 1" },
  { id: "contacting-2", label: "Contacting 2", labelZh: "Contacting 2" },
  { id: "contacting-3", label: "Contacting 3", labelZh: "Contacting 3" },
  { id: "quoting", label: "Quoting", labelZh: "Quoting" },
  { id: "in-progress", label: "In Progress", labelZh: "In Progress" },
  { id: "return-visit", label: "Return Visit", labelZh: "Return Visit" },
  { id: "after-sales", label: "After-sales / Warranty", labelZh: "After-sales / Warranty" },
];

export type SmsPurposePending = {
  jobId: string;
  business: Business;
  purpose: SmsPurposeId;
  openedAt: string;
};

export type SmsPurposePlan =
  | { kind: "none" }
  | { kind: "status"; status: string; chaseStep?: ChaseStep }
  | { kind: "after-sales" };

const pendingPrefix = "oro.smsPurpose.pending.";

export function isSmsPurposeId(value: unknown): value is SmsPurposeId {
  return typeof value === "string" && (smsPurposeIds as readonly string[]).includes(value);
}

export function smsPurposeOption(id: string): SmsPurposeOption | null {
  return smsPurposeOptions.find((option) => option.id === id) ?? null;
}

export function smsPurposeLabel(id: string): string {
  return smsPurposeOption(id)?.label ?? "";
}

/** The status updater is only for a linked job. A bare /sms?to= link stays SMS-only. */
export function smsPurposeLinked(jobId: string, business: string): boolean {
  return Boolean(jobId.trim()) && isBusiness(business);
}

export function smsBusinessFromBrand(brand: string): Business | "" {
  const text = brand.trim().toLowerCase();
  if (text.includes("emporo")) return "emporo";
  if (text.includes("emoro")) return "emoro";
  return "";
}

export function smsPurposeFromBrand(business: string, brand: string): Business | "" {
  if (isBusiness(business)) return business;
  return smsBusinessFromBrand(brand);
}

/**
 * Map a dropdown choice onto the existing Notion status and chase step.
 * After-sales never returns a status, including for Complete or Invoicing jobs.
 */
export function planSmsPurpose(purpose: string, currentStatus = ""): SmsPurposePlan | null {
  if (!isSmsPurposeId(purpose) || purpose === smsPurposeNone) return purpose === smsPurposeNone ? { kind: "none" } : null;
  if (purpose === "after-sales") return { kind: "after-sales" };
  if (purpose === "contacting-1") return { kind: "status", status: chaseNextStatus(1, currentStatus), chaseStep: 1 };
  if (purpose === "contacting-2") return { kind: "status", status: chaseNextStatus(2, currentStatus), chaseStep: 2 };
  if (purpose === "contacting-3") return { kind: "status", status: chaseNextStatus(3, currentStatus), chaseStep: 3 };
  if (purpose === "quoting") return { kind: "status", status: "Quoting" };
  if (purpose === "in-progress") return { kind: "status", status: "In Progress" };
  if (purpose === "return-visit") return { kind: "status", status: returnVisitStatus };
  return null;
}

export function smsPurposePendingKey(jobId: string): string {
  return `${pendingPrefix}${jobId.replace(/-/g, "").trim()}`;
}

export function readSmsPurposePending(storage: Pick<Storage, "getItem"> | null, jobId: string): SmsPurposePending | null {
  if (!storage || !jobId.trim()) return null;
  try {
    const raw = storage.getItem(smsPurposePendingKey(jobId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SmsPurposePending>;
    if (!parsed || parsed.jobId !== jobId || !isBusiness(parsed.business) || !isSmsPurposeId(parsed.purpose) || parsed.purpose === smsPurposeNone) return null;
    return { jobId: parsed.jobId, business: parsed.business, purpose: parsed.purpose, openedAt: typeof parsed.openedAt === "string" ? parsed.openedAt : "" };
  } catch {
    return null;
  }
}

export function writeSmsPurposePending(storage: Pick<Storage, "setItem"> | null, pending: SmsPurposePending): void {
  if (!storage || pending.purpose === smsPurposeNone) return;
  storage.setItem(smsPurposePendingKey(pending.jobId), JSON.stringify(pending));
}

export function clearSmsPurposePending(storage: Pick<Storage, "removeItem"> | null, jobId: string): void {
  if (!storage || !jobId.trim()) return;
  storage.removeItem(smsPurposePendingKey(jobId));
}

/** Opening Messages only records intent. Status changes wait for the confirm tap. */
export function smsPurposeAfterOpen(purpose: string): "idle" | "pending" {
  return isSmsPurposeId(purpose) && purpose !== smsPurposeNone ? "pending" : "idle";
}

export function smsPurposeConfirmLabel(purpose: string, language: "en" | "zh" = "en"): string {
  const label = smsPurposeLabel(purpose);
  return language === "zh" ? `已发送，更新为 ${label}` : `Sent — update to ${label}`;
}

export function smsPurposeCancelLabel(language: "en" | "zh" = "en"): string {
  return language === "zh" ? "未发送 / 取消" : "Did not send / Cancel";
}

export function smsPurposeSuccessLabel(purpose: string, status: string): string {
  if (purpose === "after-sales") return "Updated to After-sales / Warranty";
  const label = smsPurposeLabel(purpose) || status;
  return `Updated to ${label}`;
}
