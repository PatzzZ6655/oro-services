import test from "node:test";
import assert from "node:assert/strict";
import {openIsolatedPg} from "./isolated-pg";
import {runQueryTransaction} from "@/lib/platform/invoices/query-transaction";
import {applyPlatformMigrations} from "@/lib/platform/parallel/migrate";
import {assertRuntimeSchemaGroup} from "@/lib/platform/parallel/schema-ready";
import {ensureLibrarySchema} from "@/lib/platform/library/store";
import {loadStoredVisits} from "@/lib/job-status/visit-for";
import {testBranchId} from "@/lib/platform/automations/types";
test("real PG installed schema is reviewed in READ ONLY transactions; no invoice reseed or recreated library rows",async()=>{
 const db=await openIsolatedPg({lifecycle:false,migrations:["004_platform.sql","005_platform_automations.sql","006_platform_shadow_fields.sql","007_platform_schedule_fields.sql","008_platform_invoice_numbers.sql","009_platform_invoice_number_fixes.sql","012_platform_invoice_issue.sql","013_platform_job_edits.sql","014_platform_parallel_reports.sql","015_platform_feedback.sql","016_platform_follow_up.sql","017_platform_job_status.sql","018_platform_key_flow.sql","019_platform_job_times.sql","020_platform_job_visits.sql","022_job_contact_party.sql","023_visit_alerts.sql","024_pat_alert_seed.sql","032_first_booking_sms.sql","041_visit_for.sql","044_notes_library_and_price_index.sql","045_price_reference_stats.sql"]});
 const previous=process.env.PLATFORM_NEON_ONLY;
 try{
  await db.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state) VALUES('fixture-job','emoro','Fixture','Scheduled','has_contact')");
  await db.query("INSERT INTO platform.job_visits(id,job_id,position,visit_date,visit_time,audience,neighbour_email) VALUES('fixture-visit','fixture-job',1,'2027-01-02','09:00','neighbour','neighbour@example.test')");
  await db.query("DELETE FROM platform.notes_library WHERE source_notion_id='seed:bathroom-testing'");
  await db.query("UPDATE platform.invoice_sequences SET next_invoice=200 WHERE business='emoro'");
  const before=await db.query("SELECT business,next_invoice,next_credit FROM platform.invoice_sequences ORDER BY business");
  process.env.PLATFORM_NEON_ONLY="1";
  await runQueryTransaction(db.query,async q=>{
   await q("SET TRANSACTION READ ONLY");
   await applyPlatformMigrations(q,testBranchId);
   await ensureLibrarySchema(q);
   const visits=await loadStoredVisits(q,"fixture-job");
   assert.equal(visits.columns,true);assert.equal(visits.visits[0]?.audience,"neighbour");
  });
  assert.deepEqual(await db.query("SELECT business,next_invoice,next_credit FROM platform.invoice_sequences ORDER BY business"),before);
  assert.equal((await db.query("SELECT 1 FROM platform.notes_library WHERE source_notion_id='seed:bathroom-testing'")).length,0);
  // Fixture-only missing-column rehearsal: runtime doesn't auto-heal the schema.
  await db.query("ALTER TABLE platform.job_visits DROP COLUMN mention_tenant");
  await assert.rejects(assertRuntimeSchemaGroup(db.query,"visitFor"),/maintenance/);
  assert.equal((await db.query("SELECT 1 FROM information_schema.columns WHERE table_schema='platform' AND table_name='job_visits' AND column_name='mention_tenant'")).length,0);
 }finally{if(previous===undefined)delete process.env.PLATFORM_NEON_ONLY;else process.env.PLATFORM_NEON_ONLY=previous;await db.close()}
});
