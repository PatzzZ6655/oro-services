import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import {neonOnlyOn} from "@/lib/platform/cutover/flags";
import {assertLegacyRuntimeSchema} from "./schema-ready";
import { assertShadowBranch } from "@/lib/platform/automations/types";

const files = [
  "004_platform.sql",
  "005_platform_automations.sql",
  "006_platform_shadow_fields.sql",
  "007_platform_schedule_fields.sql",
  "008_platform_invoice_numbers.sql",
  "009_platform_invoice_number_fixes.sql",
  "012_platform_invoice_issue.sql",
  "013_platform_job_edits.sql",
  "014_platform_parallel_reports.sql",
  "015_platform_feedback.sql",
  "016_platform_follow_up.sql",
  "017_platform_job_status.sql",
  "018_platform_key_flow.sql",
  "019_platform_job_times.sql",
  "020_platform_job_visits.sql",
  "022_job_contact_party.sql",
  "023_visit_alerts.sql",
  "024_pat_alert_seed.sql",
  "032_first_booking_sms.sql",
];

/** Additive platform migrations. Refuses any branch except the test branch. */
export async function applyPlatformMigrations(query: Query, branchId: string, source?: string): Promise<void> {
  assertShadowBranch(branchId);
  if(neonOnlyOn()){await assertLegacyRuntimeSchema(query);return;}
  const sql = source ?? files.map((file) => readFileSync(join(process.cwd(), "db/migrations", file), "utf8")).join("\n");
  for (const statement of sqlStatements(sql)) {
    if (/\bDROP\b/i.test(statement)) throw new Error("Refusing a migration that drops something.");
    await query(statement);
  }
}
