import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";
import { revalidateTag } from "next/cache";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { firstBookingNotionProperties } from "@/lib/jobs-app/first-booking-sent";
import { quoteFirstChosen } from "@/lib/jobs-app/job-details";
import { loadIntroDetails } from "@/lib/platform/jobs/intro-details";
import { loadJob, patchJob } from "@/lib/jobs-app/job-record";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { saveChase } from "@/lib/job-status/chase-store";
import { testBranchId } from "@/lib/platform/automations/types";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import type { Business } from "@/lib/jobs-app/types";

export type FirstBookingRecord = {
  ok: true;
  at: string;
  status: string;
  sends: false;
};

/** Record the first booking text. Nothing is sent. A second tap keeps the first time. */
export async function recordFirstBookingSent(input: {
  business: Business;
  jobId: string;
  phone?: string;
  name?: string;
  now?: string;
}): Promise<{ ok: true; at: string; status: string; sends: false } | { ok: false; message: string }> {
  const loaded = await loadJob(input.business, input.jobId);
  if (!loaded.ok) return { ok: false, message: loaded.message };
  const now = input.now ?? new Date().toISOString();
  const details = await loadIntroDetails(input.jobId);
  const plan = firstBookingNotionProperties({
    currentStatus: loaded.job.status,
    existingAt: loaded.job.firstBookingAt ?? "",
    now,
    quoteFirst: quoteFirstChosen(details),
  });
  if (Object.keys(plan.properties).length > 0) {
    const wrote = await patchJob(input.jobId, plan.properties);
    if (!wrote) return { ok: false, message: "The job was not updated. Nothing was sent." };
  }
  const phone = input.phone?.trim() || loaded.job.contacts.find((contact) => contact.role === "tenant" && contact.phone)?.phone || "";
  const name = input.name?.trim() || loaded.job.contacts.find((contact) => contact.role === "tenant" && contact.name)?.name || "";
  const first = !(loaded.job.firstBookingAt ?? "").trim();
  await saveFirstBookingCopy({
    jobId: input.jobId,
    at: plan.at,
    status: plan.status,
    changed: plan.status !== loaded.job.status.trim(),
    remember: first,
    phone,
    name,
    address: loaded.job.address,
    brand: input.business === "emporo" ? "Emporo Plumbing" : "Emoro Building",
  }).catch(() => undefined);
  try {
    revalidateTag("sms-job-picks", "max");
  } catch {
    // The job page reads Notion directly. A cache refresh is extra.
  }
  return { ok: true, at: plan.at, status: plan.status, sends: false };
}

async function saveFirstBookingCopy(input: {
  jobId: string;
  at: string;
  status: string;
  changed: boolean;
  remember: boolean;
  phone: string;
  name: string;
  address: string;
  brand: string;
}): Promise<void> {
  const opened = await openBillingQuery();
  if (!opened || opened.branch !== testBranchId) return;
  if(!await runtimeSchemaVerified(opened.query,"firstBooking")){
    const source = readFileSync(join(process.cwd(), "db/migrations/032_first_booking_sms.sql"), "utf8");
    for (const statement of sqlStatements(source)) {
      if (statement.trim()) await opened.query(statement);
    }
  }
  if (input.changed) {
    await opened.query(
      `UPDATE platform.jobs
       SET first_booking_sms_at = COALESCE(first_booking_sms_at, $2::timestamptz),
           status = $3,
           status_raw = $3
       WHERE replace(notion_id, '-', '') = replace($1, '-', '')`,
      [input.jobId, input.at, input.status],
    );
  }
  if (input.remember) await rememberChase(opened.query, input);
  if (input.changed) return;
  await opened.query(
    `UPDATE platform.jobs
     SET first_booking_sms_at = COALESCE(first_booking_sms_at, $2::timestamptz)
     WHERE replace(notion_id, '-', '') = replace($1, '-', '')`,
    [input.jobId, input.at],
  );
}

async function rememberChase(query: Query, input: { jobId: string; status: string; phone: string; name: string; address: string; brand: string }): Promise<void> {
  const open = await query<{ id: string }>(
    `SELECT id FROM platform.tenant_chases WHERE replace(job_id, '-', '') = replace($1, '-', '') AND stopped_at IS NULL LIMIT 1`,
    [input.jobId],
  );
  if (open.length > 0) return;
  await saveChase(query, {
    jobId: input.jobId,
    step: 1,
    status: input.status,
    phone: input.phone,
    tenantName: input.name,
    address: input.address,
    brand: input.brand,
  });
}
