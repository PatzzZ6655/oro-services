import { mainStatusLabels, mapStatus, notionStatusOptions, statusOptions, type BusinessId, type MainStatus } from "@/lib/job-status/map";
import { realSwitchOn } from "@/lib/platform/real-switch";
import { passesTestJobGate } from "@/lib/platform/test-job";

const mainOrder: readonly MainStatus[] = ["new", "contacting", "quoting", "in_progress", "finished", "invoicing", "complete", "closed"];

export function statusEditEnabled(env: object = process.env): boolean {
  const value = (env as { STATUS_EDIT_ENABLED?: string }).STATUS_EDIT_ENABLED;
  return typeof value === "string" && value.trim() === "1";
}

export function notionPageId(id: string): string {
  const compact = id.replace(/-/g, "").toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(compact)) return "";
  return `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`;
}

/** Exact Notion option for this company, or null. A different case or a shortened label is rejected. */
export function exactStatus(business: BusinessId, raw: string): string | null {
  const trimmed = raw.trim();
  const found = statusOptions.find((option) => option.label === trimmed && option[business]);
  if (!found) return null;
  const listed = notionStatusOptions[business] as readonly string[];
  return listed.includes(found.label) ? found.label : null;
}

export function mainChoices(business: BusinessId): { main: MainStatus; label: string }[] {
  return mainOrder.flatMap((main) => {
    const any = statusOptions.some((option) => option.main === main && option[business]);
    return any ? [{ main, label: mainStatusLabels[main] }] : [];
  });
}

/** Full Notion option strings. Nothing here is shortened to "Collect Key". */
export function subChoices(business: BusinessId, main: MainStatus): string[] {
  return statusOptions.filter((option) => option.main === main && option[business]).map((option) => option.label);
}

export type StatusEditInput = {
  business: BusinessId;
  jobId: string;
  from: string;
  to: string;
  phone: string;
  env?: object;
  /** Booking may write Scheduled / Time Confirming for a real job when PLATFORM_REAL_CALENDAR is 1. */
  booking?: boolean;
};

export type PlannedStatus = {
  ok: true;
  jobId: string;
  pageId: string;
  business: BusinessId;
  from: string;
  label: string;
  main: MainStatus;
  sub: string;
  phone: string;
};

export function planStatusEdit(input: StatusEditInput): PlannedStatus | { ok: false; message: string } {
  const env = input.env ?? process.env;
  if (!input.booking && !statusEditEnabled(env)) return { ok: false, message: "Status editing is off." };
  const bookingReal = input.booking === true && realSwitchOn(env, "calendar");
  if (!passesTestJobGate(input.phone, env) && !bookingReal) return { ok: false, message: "Only a TEST job can change status while the test guard is on." };
  const label = exactStatus(input.business, input.to);
  if (!label) return { ok: false, message: "That status is not a Notion option for this company." };
  const mapped = mapStatus(label);
  if (!mapped) return { ok: false, message: "That status is not a Notion option for this company." };
  const pageId = notionPageId(input.jobId);
  if (!pageId) return { ok: false, message: "That job is not a Notion page." };
  return { ok: true, jobId: input.jobId, pageId, business: input.business, from: input.from.trim(), label, main: mapped.main, sub: mapped.sub, phone: input.phone };
}

/** The only Status body we send. The name is the mapped option, unchanged. */
export function notionStatusBody(label: string): { properties: { Status: { select: { name: string } } } } {
  return { properties: { Status: { select: { name: label } } } };
}

export async function commitStatusEdit(input: StatusEditInput, deps: {
  ready: () => Promise<{ ok: true } | { ok: false; message: string }>;
  writeNotion: (pageId: string, body: ReturnType<typeof notionStatusBody>) => Promise<{ ok: boolean; message: string }>;
  writePlatform: (change: PlannedStatus) => Promise<{ ok: boolean; message: string }>;
}): Promise<{ ok: boolean; notion: boolean; platform: boolean; message: string; label?: string }> {
  const plan = planStatusEdit(input);
  if (!plan.ok) return { ok: false, notion: false, platform: false, message: plan.message };
  const ready = await deps.ready();
  if (!ready.ok) return { ok: false, notion: false, platform: false, message: ready.message };
  const notion = await deps.writeNotion(plan.pageId, notionStatusBody(plan.label));
  if (!notion.ok) return { ok: false, notion: false, platform: false, message: notion.message || "Notion did not save the status." };
  const platform = await deps.writePlatform(plan);
  if (!platform.ok) return { ok: false, notion: true, platform: false, message: platform.message || "Notion was updated. The platform copy was not." };
  return { ok: true, notion: true, platform: true, message: "Status saved.", label: plan.label };
}
