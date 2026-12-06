import { situationNotionProperties, type SituationPlan } from "@/lib/jobs-app/situation";
import { patchJob } from "@/lib/jobs-app/job-record";
import { insertChase, newChaseId } from "@/lib/job-status/chase";
import { mapStatus } from "@/lib/job-status/map";
import { logSkippedNotTest, passesTestJobGate } from "@/lib/platform/test-job";

/** Writes the situation onto a TEST job only. A real job is left as Make created it. */
export async function applyNewJobSituation(input: {
  jobId: string;
  business: "emoro" | "emporo";
  phone: string;
  address: string;
  name: string;
  pmEmail: string;
  plan: SituationPlan;
}): Promise<{ saved: boolean; reason: string }> {
  if (!passesTestJobGate(input.phone)) {
    logSkippedNotTest();
    return { saved: false, reason: "skipped_not_test" };
  }
  const notion = await patchJob(input.jobId, situationNotionProperties(input.plan)).catch(() => false);
  const { openChaseQuery } = await import("@/lib/job-status/chase-store");
  const opened = await openChaseQuery().catch(() => ({ note: "The test database is not connected." }));
  if ("note" in opened) return { saved: notion, reason: opened.note };
  const query = opened.query;
  const mapped = input.plan.status ? mapStatus(input.plan.status) : null;
  await query(
    `UPDATE platform.jobs
     SET contact_party = $2, emergency = $3,
         status = CASE WHEN $4 <> '' THEN $4 ELSE status END,
         status_raw = CASE WHEN $4 <> '' THEN $4 ELSE status_raw END,
         status_main = CASE WHEN $5 <> '' THEN $5 ELSE status_main END,
         status_sub = CASE WHEN $4 <> '' THEN $4 ELSE status_sub END
     WHERE notion_id = $1`,
    [input.jobId, input.plan.contactParty, input.plan.emergency, input.plan.status, mapped?.main ?? ""],
  ).catch(() => []);
  if (input.plan.chase === "emergency") {
    const row = insertChase({
      id: newChaseId(),
      jobId: input.jobId,
      step: 1,
      status: "Contacting Tenant 0",
      phone: input.phone,
      tenantName: input.name,
      address: input.address,
      brand: input.business === "emporo" ? "Emporo Plumbing" : "Emoro Building",
      pmEmail: input.pmEmail,
    });
    await query(row.text, row.params).catch(() => []);
    await query(`UPDATE platform.tenant_chases SET flow = 'emergency' WHERE id = $1`, [row.id]).catch(() => []);
  }
  return { saved: true, reason: notion ? "saved" : "platform_only" };
}
