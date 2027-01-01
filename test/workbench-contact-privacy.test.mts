import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import type { Query } from "@/lib/jobs/queries";
import { readPlatformWorkbench } from "@/lib/platform/workbench/connectors/platform-reader";
import { toTrackerJobCard } from "@/lib/platform/workbench/job-facade";

const id="11111111111141118111111111111111";
const fixture={notion_id:id,business:"emoro",status:"Scheduled",status_raw:"Scheduled",address:"99 Fictional Rd",tenant_name:"Fixture Tenant",tenant_phone:"0491 570 006",tenant_email:"fixture@example.test",contact_state:"tenant"};

function reader(failMute=false):Query {
  return async (sql) => {
    if (/to_regclass/i.test(sql)) return [{exists:true}] as never[];
    if (/SELECT j\.notion_id, j\.business, j\.status/.test(sql)) return [fixture] as never[];
    if (/FROM platform\.contact_mutes/.test(sql)) {
      if (failMute) throw new Error("fixture mute table unavailable");
      return [{job_id:"11111111-1111-4111-8111-111111111111",kind:"phone",value:"+61491570006"},
              {job_id:id,kind:"email",value:"FIXTURE@example.test"}] as never[];
    }
    return [];
  };
}
test("workbench hides muted phone and email including dashed job ids, while preserving job identity", async () => {
  const result=await readPlatformWorkbench({query:reader(),strict:true});
  assert.equal(result.mode,"live");
  assert.equal(result.jobs.length,1);
  const job=result.jobs[0]!;
  assert.equal(job.jobId,id);
  assert.equal(job.tenantPhone,"");
  assert.equal(job.tenantEmail,undefined);
  assert.equal(toTrackerJobCard(job).smsHref,"");
});
test("failed mute check keeps compatibility preview job but strips channels; strict persistence holds", async () => {
  const legacy=await readPlatformWorkbench({query:reader(true)});
  assert.equal(legacy.mode,"live");
  assert.equal(legacy.jobs[0]?.tenantPhone,"");
  assert.equal(legacy.jobs[0]?.tenantEmail,undefined);
  const strict=await readPlatformWorkbench({query:reader(true),strict:true});
  assert.equal(strict.mode,"stale");assert.ok(strict.dataStale);
});
test("workbench labels preview mode and sample cards have no live action controls", () => {
  const screen=readFileSync(new URL("../src/components/jobs/workbench-screen.tsx",import.meta.url),"utf8");
  assert.match(screen,/Preview mode: reviews are not saved or sent/);
  assert.match(screen,/actionable=\{!sampleOnly\}/);
  assert.match(screen,/\{actionable \? <div/);
  assert.match(screen,/Preview example only\. No work-order actions/);
  assert.match(screen,/<summary className="cursor-pointer font-semibold">Evidence \(\{summary.evidenceIds.length\}\)<\/summary>/);
});

test("real isolated PostgreSQL projection excludes inactive jobs and applies normalized per-job mutes", async () => {
  const { openIsolatedPg } = await import("./isolated-pg");
  const db = await openIsolatedPg({migrations:[
    "007_platform_schedule_fields.sql","013_platform_job_edits.sql","017_platform_job_status.sql",
    "022_job_contact_party.sql","043_tenant_mute_and_bounce.sql",
  ]});
  try {
    // The working ledger has these visibility columns; the isolated bootstrap predates them.
    await db.query("ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false");
    await db.query("ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false");
    const second="22222222222242228222222222222222", inactive="33333333333343338333333333333333";
    for (const jobId of [id,second,inactive]) {
      await db.query("INSERT INTO platform.jobs(notion_id,business,title,address,status,contact_state,edited_at,inactive) VALUES($1,'emoro','Synthetic work order','99 Fictional Rd','Scheduled','has_contact',now(),$2)",[jobId,jobId===inactive]);
      await db.query("INSERT INTO platform.job_tenants(id,job_id,business,name,phone,email) VALUES($1,$2,'emoro','Fixture Tenant','0491 570 006','fixture@example.test')",["tenant-"+jobId,jobId]);
    }
    await db.query("INSERT INTO platform.contact_mutes(job_id,kind,value) VALUES($1,'phone',$2),($1,'email',$3)",["11111111-1111-4111-8111-111111111111","+61491570006","FIXTURE@example.test"]);
    const result=await readPlatformWorkbench({query:db.query});
    assert.equal(result.mode,"live");
    assert.deepEqual(result.jobs.map(job=>job.jobId).sort(),[id,second]);
    assert.equal(result.jobs.find(job=>job.jobId===id)?.tenantPhone,"");
    assert.equal(result.jobs.find(job=>job.jobId===id)?.tenantEmail,undefined);
    assert.equal(result.jobs.find(job=>job.jobId===second)?.tenantPhone,"0491 570 006");
    assert.equal(result.jobs.find(job=>job.jobId===second)?.tenantEmail,"fixture@example.test");
  } finally { await db.close(); }
});

test("real isolated workbench financial aggregation keeps a stage receipt separate from the unpaid final and excludes another brand",async()=>{
 const {openIsolatedPg}=await import("./isolated-pg");
 const db=await openIsolatedPg({migrations:["007_platform_schedule_fields.sql","013_platform_job_edits.sql","017_platform_job_status.sql","022_job_contact_party.sql","043_tenant_mute_and_bounce.sql"]});
 try{
  await db.query("ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false");
  await db.query("ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false");
  await db.query("INSERT INTO platform.jobs(notion_id,business,title,address,status,contact_state,edited_at) VALUES($1,'emoro','Fixture repair','99 Fictional Rd','Invoicing (final)','has_contact',now())",[id]);
  for(const row of [
   ["fixture-deposit","emoro","FIXTURE_D","deposit","Paid (Deposit)","2026-12-01"],
   ["fixture-final","emoro","FIXTURE_F","final","Sent (Final Tax Invoice)",null],
   ["fixture-foreign","emporo","FIXTURE_X","general","Draft",null],
  ]) await db.query("INSERT INTO platform.invoices(notion_id,business,invoice_number,job_id,invoice_type,status,paid_date) VALUES($1,$2,$3,$7,$4,$5,$6)",[...row,id]);
  await db.query("INSERT INTO platform.quotes(notion_id,business,quote_number,job_id,status) VALUES('fixture-quote','emoro','FIXTURE_Q',$1,'Quote Approved_Webhook'),('fixture-quote-foreign','emporo','FIXTURE_XQ',$1,'Draft')",[id]);
  const result=await readPlatformWorkbench({query:db.query,strict:true});
  assert.equal(result.mode,"live",result.error);
  assert.equal(result.jobs.find(j=>j.jobId===id)?.invoiceState,"sent");
  assert.equal(result.jobs.find(j=>j.jobId===id)?.quoteState,"accepted");
 }finally{await db.close();}
});
