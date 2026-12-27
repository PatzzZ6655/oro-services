import { mapsHref } from "@/lib/jobs-app/address";
import { normalisePropertyAddress } from "@/lib/jobs-app/job-place";
import { siteUrl } from "@/lib/content";
import { mapStatus } from "@/lib/job-status/map";
import { missedOccurrence } from "@/lib/platform/aftercare/mute";
import { nativeAftercareEnabled } from "@/lib/platform/drive/aftercare-quote";
import { invoiceExcludedFromAutomatedChasing } from "@/lib/platform/invoices/lifecycle-map";

/** Defaults Pat can change later. Listed in the pull request. */
export const missedStepThresholds = {
  contactingNoBookingDays: 3,
  inProgressNoLeaveDays: 1,
  finishedNoInvoiceDays: 2,
  invoiceUnpaidDays: 45,
} as const;

export type MissedKind = "booking" | "leave" | "invoice" | "unpaid";

export type MissedJob = {
  id: string;
  business: "emoro" | "emporo";
  address: string;
  status: string;
  scheduledDate: string;
  since: string;
  completedDate: string;
  hasInvoice: boolean;
  invoiceIssueDate: string;
  /** True when Paid Date is set. A Paid status also counts, even with an empty date. */
  invoicePaid: boolean;
  /** Status of the invoice used for the unpaid check. Bad Debt is skipped. */
  invoiceStatus?: string;
  /** Latest booked visit. The leave rule uses this, not an earlier visit. */
  latestVisitDate?: string;
  /** Leave or Departed At is already on that latest visit. */
  visitRecorded?: boolean;
  /** Latest visit row. A later visit is a new leave reminder. */
  visitId?: string;
  /** The open invoice. A later invoice is a new unpaid reminder. */
  invoiceId?: string;
};

export type MissedAlert = {
  jobId: string;
  business: "emoro" | "emporo";
  kind: MissedKind;
  days: number;
  /** Visit id, invoice id, or the date this gap started. A new value alerts again. */
  occurrence: string;
  text: string;
  button: { text: string; url: string };
};

const kindOrder: MissedKind[] = ["unpaid", "invoice", "leave", "booking"];

const titles: Record<MissedKind, string> = {
  booking: "📞 <b>No booking</b>",
  leave: "🚪 <b>No leave</b>",
  invoice: "🧾 <b>No tax invoice</b>",
  unpaid: "💸 <b>Invoice unpaid</b>",
};

function dayParts(value: string): [number, number, number] | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Whole Melbourne dates. Null when either date is missing. */
export function daysSince(earlier: string, today: string): number | null {
  const start = dayParts(earlier);
  const end = dayParts(today);
  if (!start || !end) return null;
  const from = Date.UTC(start[0], start[1] - 1, start[2]);
  const to = Date.UTC(end[0], end[1] - 1, end[2]);
  return Math.round((to - from) / 86_400_000);
}

function esc(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Two lines: the bold title, then the address and how long it has waited. */
export function missedStepText(kind: MissedKind, address: string, days: number): string {
  const place = normalisePropertyAddress(address) || address.trim() || "No address";
  const linked = `<a href="${esc(mapsHref(place))}">${esc(place)}</a>`;
  const wait = `${days} ${days === 1 ? "day" : "days"}`;
  return [titles[kind], `${linked} · ${wait}`].join("\n");
}

export function missedStepButton(jobId: string, business: "emoro" | "emporo"): { text: string; url: string } {
  const origin = siteUrl.replace(/\/$/, "");
  return { text: "Open job", url: `${origin}/jobs/job/${jobId}?business=${business}` };
}

/** Paid (Final) and the other Paid statuses count even when Paid Date is empty. */
export function invoiceCountsAsPaid(status: string, paidDate: string): boolean {
  if (/^paid\b/i.test(status.trim())) return true;
  return paidDate.trim().length > 0;
}

/** The invoice's own status. A Bad Debt job status is not required. */
export function invoiceIsBadDebt(status: string): boolean {
  return /bad debt/i.test(status);
}

/** Still collectable. Age is the issue date, not the paid date. */
export function invoiceIsOpen(status: string, paidDate: string): boolean {
  if (invoiceExcludedFromAutomatedChasing({ status, paidDate, invoicePresent: Boolean(status.trim() || paidDate.trim()) })) return false;
  if (invoiceIsBadDebt(status) || invoiceCountsAsPaid(status, paidDate)) return false;
  return true;
}

/** Waiting and Variation stay in progress on purpose. */
export function leaveStatusSkipped(status: string): boolean {
  return /waiting|variation/i.test(status);
}

function consider(job: MissedJob, today: string, thresholds = missedStepThresholds): { kind: MissedKind; days: number } | null {
  const mapped = mapStatus(job.status);
  const found: { kind: MissedKind; days: number }[] = [];
  if (mapped?.main === "contacting" && !job.scheduledDate.trim()) {
    const days = daysSince(job.since, today);
    if (days !== null && days >= thresholds.contactingNoBookingDays) found.push({ kind: "booking", days });
  }
  const visitDate = (job.latestVisitDate || job.scheduledDate).trim();
  if (mapped?.main === "in_progress" && !leaveStatusSkipped(job.status) && visitDate && job.visitRecorded !== true) {
    const days = daysSince(visitDate, today);
    if (days !== null && days >= thresholds.inProgressNoLeaveDays) found.push({ kind: "leave", days });
  }
  if (job.status.trim() === "Mark as Job Finish" && !job.hasInvoice) {
    const days = daysSince(job.completedDate, today);
    if (days !== null && days >= thresholds.finishedNoInvoiceDays) found.push({ kind: "invoice", days });
  }
  if (job.invoiceIssueDate.trim() && invoiceIsOpen(job.invoiceStatus ?? "", job.invoicePaid ? job.invoiceIssueDate : "")) {
    const days = daysSince(job.invoiceIssueDate, today);
    if (days !== null && days >= thresholds.invoiceUnpaidDays) found.push({ kind: "unpaid", days });
  }
  found.sort((left, right) => kindOrder.indexOf(left.kind) - kindOrder.indexOf(right.kind));
  return found[0] ?? null;
}

/** One alert per job. A job with two gaps keeps the more urgent one. */
export function findMissedSteps(jobs: readonly MissedJob[], today: string, thresholds = missedStepThresholds): MissedAlert[] {
  return jobs.flatMap((job) => {
    const hit = consider(job, today, thresholds);
    if (!hit) return [];
    return [{
      jobId: job.id,
      business: job.business,
      kind: hit.kind,
      days: hit.days,
      occurrence: missedOccurrence(job, hit.kind),
      text: missedStepText(hit.kind, job.address, hit.days),
      button: missedStepButton(job.id, job.business),
    }];
  });
}

/** The dry-run body. Nothing is posted. */
export function missedStepDryRun(jobs: readonly MissedJob[], today: string): { ok: true; dryRun: true; flag: boolean; thresholds: typeof missedStepThresholds; alerts: MissedAlert[] } {
  return {
    ok: true,
    dryRun: true,
    flag: nativeAftercareEnabled(),
    thresholds: missedStepThresholds,
    alerts: findMissedSteps(jobs, today),
  };
}
