import { firstBookingAtField } from "@/lib/jobs-app/first-booking-sent";
import { loadJob, patchJob, type JobRecord } from "@/lib/jobs-app/job-record";
import { fallbackNote } from "@/lib/jobs-app/job-notes";
import { saveJobNote, storedFromParsed } from "@/lib/jobs-app/job-notes-store";
import type { Business } from "@/lib/jobs-app/types";
import { mapStatus } from "@/lib/job-status/map";
import { insertChase, type ChaseStep } from "@/lib/job-status/chase";
import { savePlatformStatus } from "@/lib/job-status/status-store";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { saveStatusStepMode } from "@/lib/platform/jobs/step-marks";
import { applySmsPurpose, type SmsPurposeApplyDeps, type SmsPurposeApplyResult } from "@/lib/sms-purpose-apply";
import { smsPurposeSuccessLabel } from "@/lib/sms-purpose";

async function rememberStatus(business: Business, jobId: string, from: string, to: string): Promise<void> {
  const mapped = mapStatus(to);
  if (!mapped) return;
  await savePlatformStatus({
    ok: true,
    jobId,
    pageId: jobId,
    business,
    from,
    label: to,
    main: mapped.main,
    sub: mapped.sub,
    phone: "",
  }, "jobs").catch(() => undefined);
}

async function recordChase(input: { job: JobRecord; business: Business; step: ChaseStep; status: string }): Promise<void> {
  const opened = await openBillingQuery().catch(() => null);
  if (!opened) return;
  const phone = input.job.contacts.find((contact) => contact.role === "tenant" && contact.phone)?.phone ?? "";
  const name = input.job.contacts.find((contact) => contact.role === "tenant" && contact.name)?.name ?? "";
  await opened.query(
    `UPDATE platform.tenant_chases SET stopped_at = now() WHERE replace(job_id, '-', '') = replace($1, '-', '') AND stopped_at IS NULL`,
    [input.job.jobId],
  ).catch(() => undefined);
  const row = insertChase({
    jobId: input.job.jobId,
    step: input.step,
    status: input.status,
    phone,
    tenantName: name,
    address: input.job.address,
    brand: input.business === "emporo" ? "Emporo Plumbing" : "Emoro Building",
  });
  await opened.query(row.text, row.params).catch(() => undefined);
}

async function recordAfterSales(input: { job: JobRecord; business: Business; at: string }): Promise<{ ok: boolean; message: string }> {
  const stamped = await patchJob(input.job.jobId, { [firstBookingAtField]: { date: { start: input.at } } });
  const opened = await openBillingQuery().catch(() => null);
  if (opened) {
    await opened.query(
      `UPDATE platform.jobs SET first_booking_sms_at = $2::timestamptz, edited_at = now()
       WHERE replace(notion_id, '-', '') = replace($1, '-', '')`,
      [input.job.jobId, input.at],
    ).catch(() => undefined);
  }
  const text = `After-sales / Warranty SMS · ${input.at}`;
  const note = await saveJobNote(storedFromParsed({
    text,
    parsed: fallbackNote(text),
    jobId: input.job.jobId,
    type: "job",
    needsReview: false,
    draft: false,
    address: input.job.address,
    business: input.business,
  })).catch(() => ({ ok: false as const, status: 502, message: "The note could not be saved." }));
  if (!stamped && !note.ok) return { ok: false, message: "The after-sales contact was not recorded." };
  return { ok: true, message: smsPurposeSuccessLabel("after-sales", input.job.status) };
}

const liveDeps: SmsPurposeApplyDeps = {
  loadJob,
  patchJob,
  rememberStatus,
  recordChase,
  recordAfterSales,
  saveStepMode: (jobId) => saveStatusStepMode(jobId, "kept"),
  now: () => new Date().toISOString(),
};

export async function applySmsPurposeLive(input: { business: Business; jobId: string; purpose: string }): Promise<SmsPurposeApplyResult> {
  return applySmsPurpose(input, liveDeps);
}
