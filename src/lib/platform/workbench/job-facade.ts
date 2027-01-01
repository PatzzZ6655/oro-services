import {operationalWorkLabel} from "@/lib/platform/workflow/display";
import { mapsHref, shortAddress } from "@/lib/jobs-app/address";
import { firstName } from "@/lib/jobs-app/contact-groups";
import { deskMainLabels, deskMainOf, deskMainTone } from "@/lib/jobs-app/desk-list";
import { jobNextView, jobStepLinks } from "@/lib/jobs-app/next-step";
import { formatPhone } from "@/lib/jobs-app/phones";
import { statusDisplayLabel } from "@/lib/jobs-app/status-display";
import { businessLabel, type Business } from "@/lib/jobs-app/types";
import { placeholderContactName, placeholderContactPhone } from "@/lib/platform/automations/flows";
import { australianSmsNumber } from "@/lib/sms-link";
import type { JobCoreRecord, TrackerJobCard, WorkbenchBusinessFilter } from "@/lib/platform/workbench/types";

const closedMain = new Set(["complete", "closed"]);

export function companyTone(business: Business): "ochre" | "blue" {
  return business === "emoro" ? "ochre" : "blue";
}

export function companyLabel(business: Business): string {
  return business === "emoro" ? "Emoro" : "Emporo";
}

/** Unknown, Unknow, Vacant, or a repeated-digit phone hides name, phone, and SMS. */
export function hidePlaceholderTenant(name: string, phone: string): boolean {
  if (placeholderContactName(name) || /^(unknown|unknow|vacant)/i.test(name.trim())) return true;
  if (phone.trim() && placeholderContactPhone(phone)) return true;
  return false;
}

export function isUrgentJob(job: Pick<JobCoreRecord, "priority" | "status">): boolean {
  const haystack = `${job.priority ?? ""} ${job.status}`.toLowerCase();
  return /\b(urgent|safety|emergency|gas leak|high)\b/.test(haystack);
}

export function isActiveJob(job: Pick<JobCoreRecord, "status"|"operationalWorkflow">): boolean {
  if(job.operationalWorkflow?.needsAction)return true;
  const main = deskMainOf(job.status);
  if (!main) return true;
  return !closedMain.has(main);
}

export function formatMelbourneStamp(iso: string): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZoneName: "short",
  }).format(new Date(at));
}

function smsHelperHref(job: JobCoreRecord): string {
  if (!australianSmsNumber(job.tenantPhone)) return "";
  // Use the authenticated chooser; it rechecks the current roster and mutes.
  // Never put a cached recipient number in a workbench link.
  if (!/^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(job.jobId.trim())) return "";
  return `/sms/choose?job=${encodeURIComponent(job.jobId)}&business=${encodeURIComponent(job.business)}`;
}

/** Workbench suggestions respect the current official workflow stage without
 * inventing completed historical steps. The job detail retains its full checklist. */
export function workbenchNextStepLabel(job: JobCoreRecord): string {
  if(job.operationalWorkflow)return job.operationalWorkflow.nextLabel;
  const status = job.status.trim();
  const main = deskMainOf(status);
  if (!status || !main) return "Confirm job status";
  if (main === "invoicing") {
    if (/_received$/i.test(status)) return "Review next project stage";
    if(job.invoiceState==="partial")return "Review stage payments";
    if(job.invoiceState==="review")return "Verify invoice and payment status";
    if (job.invoiceState === "paid") return "Review payment and job status";
    if (job.invoiceState === "sent" || /^overdue/i.test(status)) return "Review outstanding payment";
    if (job.invoiceState === "draft") return "Review invoice draft";
    return "Verify invoice and payment status";
  }
  if (main === "finished") return "Review completion and invoice";
  if (main === "closed" || main === "complete") return "Review job status";
  if(/^Variation\s+[12]$/i.test(status)||job.quoteState==="review"&&main==="quoting")return "Review quotation or variation";
  if (/^awaiting approval$/i.test(status) || job.quoteState === "sent" && main === "quoting") return "Review quotation approval";
  if (/^quote \(approved\)$/i.test(status)) return "Review booking and access";
  if (/^(?:scheduled|.*\(scheduled\))$/i.test(status)) return "Review scheduled visit";
  if (main === "in_progress") return /contacting tenant|time confirming|collect key/i.test(status) ? "Review access and booking" : "Review work progress";
  if (main === "quoting") return /contacting tenant|time confirming|collect key/i.test(status) ? "Review quotation visit access" : "Prepare or review quotation";
  if (/^draft$/i.test(status)) return "Complete job details";
  const view = jobNextView(
    {
      status: job.status,
      createdAt: job.createdAt,
      introStatus: job.introStatus,
      emailThreadId: job.emailThreadId,
      hasTenantEmail: Boolean(job.tenantEmail?.trim()),
      scheduled: job.scheduled,
      quoteState: job.quoteState === "draft" || job.quoteState === "sent" || job.quoteState === "accepted" || job.quoteState === "variation" || job.quoteState === "none" || job.quoteState === "review" ? job.quoteState : "",
      invoiceState: job.invoiceState === "draft" || job.invoiceState === "sent" || job.invoiceState === "paid" || job.invoiceState === "none" || job.invoiceState === "partial" || job.invoiceState === "review" ? job.invoiceState : "",
      vacant: job.vacant,
      hasTenantPhone: Boolean(job.tenantPhone.trim()) && !hidePlaceholderTenant(job.tenantName, job.tenantPhone),
      tenant: job.tenantName,
    },
    jobStepLinks({ jobId: job.jobId, business: job.business }),
  );
  return view.action?.label || view.stage || "Review job";
}

export function toTrackerJobCard(
  job: JobCoreRecord,
  extras: { bookingUnverified?: boolean } = {},
): TrackerJobCard {
  const hideTenant = job.vacant === true || hidePlaceholderTenant(job.tenantName, job.tenantPhone);
  const main = job.operationalWorkflow?.needsAction?"in_progress":deskMainOf(job.status);
  const rawAddress = shortAddress(job.address) || job.address.trim();
  const addressUsable = Boolean(rawAddress && /[a-z]/i.test(rawAddress));
  const displayAddress = addressUsable ? rawAddress : "Address needs verification";
  const updatedAt = job.updatedAt || job.createdAt || "";
  const verified = job.operationalWorkflow?job.operationalWorkflow.visits.length>0:job.bookingConfirmed === true && Boolean(job.calendarEventId?.trim() || job.scheduled?.trim());
  const bookingBadge = job.operationalWorkflow?verified?"verified":"none":extras.bookingUnverified ? "unverified" : verified ? "verified" : "none";
  return {
    jobId: job.jobId,
    business: job.business,
    companyLabel: companyLabel(job.business),
    companyTone: companyTone(job.business),
    status: job.status,
    statusLabel: job.operationalWorkflow?operationalWorkLabel(job.operationalWorkflow):statusDisplayLabel(job.status) || job.status,
    statusMain: main,
    statusTone: main ? deskMainTone[main] : "bg-slate-200 text-slate-800",
    nextStep: workbenchNextStepLabel(job),
    addressDisplay: displayAddress,
    mapsHref: addressUsable ? mapsHref(job.address.trim() || rawAddress) : "",
    tenantFirstName: hideTenant ? "" : firstName(job.tenantName),
    tenantPhone: hideTenant ? "" : (job.tenantPhone.trim() ? formatPhone(job.tenantPhone) : ""),
    smsHref: hideTenant || job.operationalWorkflow ? "" : smsHelperHref(job),
    hideTenant,
    urgent: isUrgentJob(job),
    bookingBadge,
    bookingBadgeLabel: bookingBadge === "unverified" ? "Booking Unverified" : bookingBadge === "verified" ? "Booking verified" : "",
    lastUpdatedAt: updatedAt,
    lastUpdatedLabel: updatedAt ? formatMelbourneStamp(updatedAt) : "",
    invoiceHref: `/jobs/job/${encodeURIComponent(job.jobId)}?business=${job.business}&from=workbench&invoice=1`,
    reportHref: `/jobs/reports/plumbing?business=${job.business}&jobId=${encodeURIComponent(job.jobId)}`,
    jobHref: `/jobs/job/${encodeURIComponent(job.jobId)}?business=${encodeURIComponent(job.business)}`,
    workOrderNumber:job.workOrderNumber,scheduledAt:job.operationalWorkflow?job.operationalWorkflow.visits[0]?.date??"":job.scheduled,
  };
}

export function filterTrackerJobs(
  jobs: readonly JobCoreRecord[],
  business: WorkbenchBusinessFilter,
): JobCoreRecord[] {
  return jobs.filter((job) => isActiveJob(job) && (business === "all" || job.business === business));
}

export function sortTrackerCards(cards: readonly TrackerJobCard[]): TrackerJobCard[] {
  return [...cards].sort((left, right) => {
    if (left.urgent !== right.urgent) return left.urgent ? -1 : 1;
    if (left.business !== right.business) return left.business === "emoro" ? -1 : 1;
    return left.addressDisplay.localeCompare(right.addressDisplay);
  });
}

export function groupTrackerCards(cards: readonly TrackerJobCard[]) {
  const groups = new Map<string, {
    business: Business;
    companyLabel: string;
    companyTone: "ochre" | "blue";
    statusMain: TrackerJobCard["statusMain"];
    statusLabel: string;
    jobs: TrackerJobCard[];
  }>();
  for (const card of sortTrackerCards(cards)) {
    const key = `${card.business}:${card.statusMain || card.statusLabel}`;
    const existing = groups.get(key);
    if (existing) {
      existing.jobs.push(card);
      continue;
    }
    groups.set(key, {
      business: card.business,
      companyLabel: card.companyLabel,
      companyTone: card.companyTone,
      statusMain: card.statusMain,
      statusLabel: card.statusMain ? deskMainLabels[card.statusMain] : card.statusLabel,
      jobs: [card],
    });
  }
  return [...groups.values()];
}

/** Platform job status always wins. Email or AI inference never replaces it. */
export function officialJobStatus(job: JobCoreRecord, inferredStatus = ""): string {
  if (job.status.trim()) return job.status;
  if(job.manualStatusConfirmed)return "Unconfirmed";
  return inferredStatus.trim();
}

export { businessLabel };
