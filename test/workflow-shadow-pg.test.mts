import test from "node:test";
import assert from "node:assert/strict";
import {openIsolatedPg} from "./isolated-pg";
import {readLegacyVisitSnapshot} from "@/lib/platform/workflow/visit-evidence";
import {projectWorkflowShadow} from "@/lib/platform/workflow/projection";
test("workflow snapshot uses real PostgreSQL historical schemas and never mutates visits, bookings or job",async()=>{
 const db=await openIsolatedPg({lifecycle:false,migrations:["058_booking_cards.sql"]});
 try{
  // This isolated fixture reproduces the copy-reader's additive inactive flag.
  await db.query("ALTER TABLE platform.job_visits ADD COLUMN inactive boolean NOT NULL DEFAULT false");
  const job="a".repeat(32),other="b".repeat(32);
  await db.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state) VALUES($1,'emoro','Fixture','Complete','has_contact'),($2,'emporo','Another fixture','New Work Order','contact_pending')",[job,other]);
  await db.query("INSERT INTO platform.job_visits(id,job_id,position,visit_date,visit_time) VALUES('v-a',$1,1,'2027-01-05','10:00'),('v-b',$1,2,'2027-01-05','10:00'),('v-c',$2,1,'2027-01-05','10:00')",[job,other]);
  await db.query("INSERT INTO platform.departures(job_id,visit_number,departed_at,notion_visit_id) VALUES($1,1,'2027-01-05T10:00:00+11:00','v-a')",[job]);
  await db.query("INSERT INTO platform.leaves(visit_id,job_id,outcome,left_at) VALUES('v-b',$1,'Job complete','2027-01-05T11:00:00+11:00')",[job]);
  const before=await db.query("SELECT * FROM platform.job_visits ORDER BY id");
  const scope={orgId:"oro",business:"emoro" as const,jobId:job};
  const load=await readLegacyVisitSnapshot(db.query,scope);
  assert.equal(load.kind,"available");
  const projected=projectWorkflowShadow({load,finance:"paid"});
  assert.deepEqual(projected.visits.map(v=>v.id).sort(),["v-a","v-b"]);
  assert.deepEqual(projected.action,{kind:"close_visit",visitIds:["v-a"]});
  assert.equal(projected.finance,"paid");
  assert.equal(projected.work,"aftercare_or_remaining_work");
  assert.deepEqual(await db.query("SELECT * FROM platform.job_visits ORDER BY id"),before);
  assert.equal((await readLegacyVisitSnapshot(db.query,{...scope,business:"emporo"})).kind,"hold");
  await db.query("INSERT INTO platform.booking_cards(org_id,legal_entity_id,business,job_id,token_hash,scheduled_start,scheduled_end) VALUES('oro','emporo','emporo',$1,'fixture','2027-01-05T10:00:00+11:00','2027-01-05T11:00:00+11:00')",[job]);
  assert.equal((await readLegacyVisitSnapshot(db.query,scope)).kind,"hold");
 }finally{await db.close();}
});

test("isolated PG: compare existing application surfaces to new visit facts with paid aftercare",async()=>{
 const db=await openIsolatedPg({lifecycle:false,migrations:["058_booking_cards.sql"]});
 try{
  await db.query("ALTER TABLE platform.job_visits ADD COLUMN inactive boolean NOT NULL DEFAULT false");
  const jobId="c".repeat(32);
  await db.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state,scheduled_at,completed_at) VALUES($1,'emoro','Fixture','Complete','vacant_key_pickup','2027-01-06T10:00','2027-01-01')",[jobId]);
  await db.query("INSERT INTO platform.job_visits(id,job_id,position,visit_date,visit_time) VALUES('return-v',$1,2,'2027-01-06','10:00')",[jobId]);
  const before=await db.query("SELECT * FROM platform.jobs WHERE notion_id=$1",[jobId]);
  const {loadIsolatedWorkflowDiagnostic}=await import("@/lib/platform/workflow/surface-diagnostic");
  const got=await loadIsolatedWorkflowDiagnostic(db.query,{
   scope:{orgId:"oro",business:"emoro",jobId},job:{jobId,business:"emoro",status:"Complete",address:"Fictional fixture",tenantName:"",tenantPhone:"",invoiceState:"paid",scheduled:"2027-01-06T10:00"},
   detail:{status:"Complete"},access:{kind:"no_contact_required",accessConfirmed:true},
   calendarRows:[{job_id:jobId,business:"emoro",status:"Complete",contact_state:"vacant_key_pickup",address:"Fictional fixture",title:"Fictional return",tenants:"",schedule_name:"",schedule_phone:"",job_event:"",scheduled_end:"",visit_id:"return-v",visit_date:"2027-01-06",visit_time:"10:00",visit_event:"",position:"2"}],now:new Date("2027-01-01T06:00:00Z")
  });
  assert.equal(got.legacy.todayLabel,null);
  assert.equal(got.candidate.summary.work,"aftercare_or_remaining_work");
  assert.equal(got.candidate.summary.finance,"paid");
  assert.equal(got.writes,false);assert.equal(got.sends,false);
  assert.deepEqual(await db.query("SELECT * FROM platform.jobs WHERE notion_id=$1",[jobId]),before);
 }finally{await db.close()}
});
