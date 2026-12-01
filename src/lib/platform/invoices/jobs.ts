import { mapStatus } from "@/lib/job-status/map";
import type { BoardLoad } from "@/lib/platform-jobs/read";
import type { SampleJob } from "@/lib/platform-jobs/sample";
import type { IssueJob } from "@/lib/platform/invoices/issue";

export type ListedJob = IssueJob & { amountEx: string; status: string };

/** Shown only when Notion cannot be read. These are examples, not live jobs. */
export const exampleIssueJobs: ListedJob[] = [
  { id: "example-emoro", business: "emoro", title: "Example · 34 Darwin Rd, Boronia", customer: "Test Client", address: "34 Darwin Rd, Boronia", description: "Roof vent", amountEx: "", status: "Example" },
];

function invoiceStage(job: SampleJob): boolean {
  if (job.scan === "paid") return false;
  if (job.scan === "to_invoice" || job.scan === "invoiced") return true;
  const status = job.notionStatus.trim();
  const mapped = mapStatus(status);
  if (mapped?.label === "Mark as Job Finish" || mapped?.label.startsWith("Invoicing")) return true;
  if (status === "Completed" || status === "Job Completed") return true;
  if (/^job complete/i.test(status)) return true;
  return status === "Invoicing" || status.startsWith("Invoicing ") || status.startsWith("Invoicing(") || status.startsWith("Invoicing_") || /^invoiced\b/i.test(status);
}

function newest(job: SampleJob): string {
  return job.completedOn || job.invoice?.issueDate || job.scheduledOn || "";
}

function customerName(job: SampleJob): string {
  if (job.pmName && job.pmName !== "No agency") return job.pmName;
  if (job.tenantName && !["Vacant", "Unknown", "No name"].includes(job.tenantName)) return job.tenantName;
  return "";
}

/** Ready to invoice, job complete, or already invoiced. Newest completed job first. Paid jobs stay off this list. */
export function jobsReadyToInvoice(jobs: readonly SampleJob[]): ListedJob[] {
  return jobs.filter(invoiceStage).sort((left, right) => newest(right).localeCompare(newest(left)) || right.id.localeCompare(left.id)).map((job) => ({
    id: job.id,
    business: job.business,
    title: job.address && job.address !== "No address" ? job.address : job.title,
    customer: customerName(job),
    address: job.address === "No address" ? "" : job.address,
    description: job.description,
    amountEx: job.invoice && job.invoice.amountExGst > 0 ? job.invoice.amountExGst.toFixed(2) : "",
    status: job.notionStatus,
  }));
}

/** Real jobs when Notion answered. The example row is only for an unreachable jobs list. */
export function invoiceJobsFromBoard(load: BoardLoad): ListedJob[] {
  if (load.status !== "ready") return exampleIssueJobs;
  if (load.unreadable.some((name) => name.endsWith(" jobs"))) return exampleIssueJobs;
  return jobsReadyToInvoice(load.read.jobs);
}
