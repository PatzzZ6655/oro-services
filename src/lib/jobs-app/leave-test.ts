import { isSmsTestJob } from "@/lib/sms-job-statuses";
import { listAllNotionJobs, smsJobContacts } from "@/lib/sms-reply-jobs";
import { businessLabel, isBusiness, type Business, type LeaveResult } from "@/lib/jobs-app/types";
import { cleanJobId } from "@/lib/jobs-app/webhooks";

export function leaveShowsSmsPicker(result: { testLeave?: boolean; hidePersonalSms?: boolean }): boolean {
  return result.testLeave !== true && result.hidePersonalSms !== true;
}

export const testLeaveNote = "TEST job: nothing sent to Make";
export const testWordDraftNote = "TEST job: Word draft not generated, Make not called";

export { isDepartStyleTestJob } from "@/lib/jobs-app/depart-test-job";
import { isDepartStyleTestJob } from "@/lib/jobs-app/depart-test-job";

function sameJob(left: string, right: string): boolean {
  return left.replace(/-/g, "").toLowerCase() === right.replace(/-/g, "").toLowerCase();
}

export type LeaveJobFacts = { title: string; address: string; phones: string[] };

/** Looks the job up the way Depart does. A failed lookup is not a TEST job, so a real leave still calls Make. */
export async function lookupLeaveJob(business: Business, jobId: string): Promise<LeaveJobFacts | null> {
  const listed = await listAllNotionJobs();
  if (!listed.body.ok) return null;
  const job = listed.body.jobs.find((item) => item.business === business && sameJob(item.jobId, jobId));
  if (!job) return null;
  if (isSmsTestJob(job.title) || isSmsTestJob(job.address)) return { title: job.title, address: job.address, phones: [] };
  const contacts = await smsJobContacts(business, job.jobId);
  const phones = contacts.body.ok ? contacts.body.contacts.map((contact) => contact.phone) : [];
  return { title: job.title, address: job.address, phones };
}

export function testLeaveResult(input: { business: Business; outcome: "return" | "complete"; title: string; address: string }): LeaveResult {
  return {
    ok: true,
    business: input.business,
    brand: businessLabel(input.business),
    outcome: input.outcome,
    visit: "",
    jobTitle: input.title,
    address: input.address,
    tenant: "",
    contacts: [],
    sms: "",
    driveLink: "",
    checklist: "",
    issues: "",
    summary: testLeaveNote,
    reviewLinkConfigured: false,
    pmEmailedTo: "",
    voucherCode: "",
    voucherExpiry: "",
    leftAt: "",
    testLeave: true,
  };
}

/** A TEST leave skips Make. Anything we cannot identify still calls Make. */
export async function testLeaveInstead(form: FormData, factsFor: (business: Business, jobId: string) => Promise<LeaveJobFacts | null> = lookupLeaveJob): Promise<LeaveResult | null> {
  const business = form.get("business");
  const jobId = cleanJobId(form.get("jobId"));
  const outcome = form.get("outcome");
  if (!isBusiness(business) || !jobId || (outcome !== "return" && outcome !== "complete")) return null;
  const facts = await factsFor(business, jobId);
  if (!facts || !isDepartStyleTestJob(facts)) return null;
  return testLeaveResult({ business, outcome, title: facts.title, address: facts.address });
}
