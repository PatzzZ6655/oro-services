import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import pg from "pg";
import {randomBytes,createHash} from "node:crypto";
import {openIsolatedPg,isolatedPgUrl} from "./isolated-pg";
import {runQueryTransaction,attachPgPoolTransaction} from "@/lib/platform/invoices/query-transaction";
import type {Query} from "@/lib/jobs/queries";
import {transitionN2Authority} from "@/lib/platform/cutover/n2-authority";
import {executeVisitCommand,type WorkflowActor,type VisitCommand} from "@/lib/platform/workflow/authority";
import {createWorkflowSchedulePost} from "@/lib/platform/workflow/schedule-http";
import {JOBS_COOKIE,signJobsSession} from "@/lib/jobs-app/session";
import {attestWorkflowActor,resolveWorkflowActor} from "@/lib/platform/workflow/runtime-principal";
import {jobNextView,jobsToDo,deskStepItems,jobStepLinks} from "@/lib/jobs-app/next-step";
import {readWorkflowDisplay} from "@/lib/platform/workflow/runtime-read";
import {workflowFenceInstalled,legacyWorkflowHeld,assertLegacyWorkflowJob} from "@/lib/platform/workflow/legacy-fence";
import {workflowWriterUrl} from "@/lib/platform/workflow/runtime";
import {projectWorkCase} from "@/lib/platform/workflow/work-scope";
import {relationalWorkflowProof} from "./workflow-relational-store";

const sha=(sql:string)=>createHash("sha256").update(sql).digest("hex");

async function applyN2AndWorkflow(db:Awaited<ReturnType<typeof openIsolatedPg>>){
  await db.query("ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean DEFAULT false");
  const prior=readFileSync(new URL("../db/migrations/073_a12_workbench_persistence.sql",import.meta.url),"utf8");
  await db.query("SELECT platform.register_schema_migration('073_a12_workbench_persistence.sql',$1,'fixture','isolated prerequisite metadata')",[sha(prior)]);
  await runQueryTransaction(db.query,async q=>{
    await q("SET LOCAL oro.n2_apply_approved='1'");
    const sql=readFileSync(new URL("../db/migrations/074_n2_authority_registry.sql",import.meta.url),"utf8");
    await q(sql);
    await q("SELECT platform.register_schema_migration('074_n2_authority_registry.sql',$1,'fixture','isolated rehearsal')",[sha(sql)]);
  });
  const schema=readFileSync(new URL("../db/drafts/078-workflow-schema-rehearsal.sql",import.meta.url),"utf8");
  await runQueryTransaction(db.query,async q=>{
    await q("SET LOCAL oro.workflow_schema_rehearsal_approved='1'");
    await q(schema);
    await q("SELECT platform.register_schema_migration('078-workflow-schema-rehearsal.sql',$1,'fixture','isolated schema rehearsal only')",[sha(schema)]);
  });
}

test("practical isolated workflow: multi-job, cross-company, visits, fence, stale revision, AI-off runtime pin",async()=>{
  const db=await openIsolatedPg({lifecycle:false,migrations:["007_platform_schedule_fields.sql","019_platform_job_times.sql","071_a11_link_persistence.sql","054_job_step_log.sql","063_schema_migration_ledger.sql"]});
  const suffix=db.schema.slice(3);
  const writer="wf_writer_"+suffix;
  const roles:string[]=[];
  const pools=new Map<string,pg.Pool>();
  const previousAllowedEmails=process.env.JOBS_ALLOWED_EMAILS;
  const previousSessionSecret=process.env.JOBS_SESSION_SECRET;
  try{
    // The actor gate is exercised before cookie creation. Pin the entire
    // fixture environment up front; never depend on the developer shell.
    process.env.JOBS_ALLOWED_EMAILS="fixture.staff@example.test,fixture.other@example.test";
    process.env.JOBS_SESSION_SECRET="isolated-fixture-secret";
    await applyN2AndWorkflow(db);
    const emoroA="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1";
    const emoroSameAddr="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa2";
    const emporoA="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb1";
    const vacant="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa3";
    const rework="ccccccccccccccccccccccccccccccc1";
    await db.query(`INSERT INTO platform.jobs(notion_id,business,title,status,contact_state,address) VALUES
      ($1,'emoro','TEST Normal','In Progress','has_contact','TEST 10 Synthetic St'),
      ($2,'emoro','TEST Same address second job','Waiting for Booking','has_contact','TEST 10 Synthetic St'),
      ($3,'emporo','TEST Plumbing split','Quoting','has_contact','TEST 10 Synthetic St'),
      ($4,'emoro','TEST Vacant','In Progress','vacant_key_pickup','TEST 22 Empty Rd'),
      ($5,'emoro','TEST Rework','In Progress','has_contact','TEST 55 Callback Cct')`,
      [emoroA,emoroSameAddr,emporoA,vacant,rework]);
    await db.query(`INSERT INTO platform.invoices(notion_id,business,invoice_number,job_id,status,amount_ex_gst) VALUES
      ('inv-emoro','emoro','TEST_INV_E1',$1,'Sent',110),
      ('inv-emporo','emporo','TEST_INV_P1',$2,'Sent',220)`,[emoroA,emporoA]);
    await db.query(`INSERT INTO platform.quotes(notion_id,business,quote_number,job_id,status,quoted_amount_ex_gst) VALUES
      ('q-emoro','emoro','TEST_Q_E1',$1,'Accepted',400)`,[emoroA]);
    const financialBefore=await Promise.all(["invoices","quotes"].map(table=>db.query(`SELECT * FROM platform.${table} ORDER BY 1`)));

    for(const job of [emoroA,emoroSameAddr,emporoA,vacant,rework]){
      const business=job===emporoA?"emporo":"emoro";
      await transitionN2Authority(db.query,{jobId:job,business,evidenceSha256:"e".repeat(64),approvalRef:"fixture approval",aliases:[],expectedRevision:0,to:"prepared"});
      await transitionN2Authority(db.query,{jobId:job,business,evidenceSha256:"e".repeat(64),approvalRef:"fixture approval",aliases:[],expectedRevision:1,to:"promoted"});
      await db.query("UPDATE platform.jobs SET wf_org='oro',wf_phase='prepared',wf_authority_revision=1 WHERE notion_id=$1",[job]);
      await db.query("UPDATE platform.jobs SET wf_phase='active',wf_authority_revision=2 WHERE notion_id=$1",[job]);
    }

    await db.query(`INSERT INTO workflow_rel.work_item(org_id,business,job_id,id,description,authority,approval_ref,progress,charging,report_required) VALUES
      ('oro','emoro',$1,'repair','Fix leaking tap','approved','quote-v1','in_progress','chargeable',false),
      ('oro','emoro',$1,'paint','Make good after repair','approved','quote-v1','not_started','chargeable',true),
      ('oro','emoro',$2,'book','Second job same address','approved','quote-v1','not_started','chargeable',false),
      ('oro','emporo',$3,'pipe','Replace washer','approved','quote-v1','not_started','chargeable',false),
      ('oro','emoro',$4,'vacant-work','Vacant inspect','approved','quote-v1','not_started','no_charge',false),
      ('oro','emoro',$5,'callback','Return after callback','approved','quote-v1','not_started','no_charge',false)`,
      [emoroA,emoroSameAddr,emporoA,vacant,rework]);

    const password=randomBytes(24).toString("hex");
    await db.query(`CREATE ROLE "${writer}" LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
    roles.push(writer);
    const url=new URL(db.url);url.username=writer;url.password=password;
    const pool=new pg.Pool({connectionString:url.href,max:4});pool.on("error",()=>undefined);pools.set(writer,pool);
    await db.query(`INSERT INTO workflow_rel.writer_acl VALUES
      ($1,'oro','emoro',$2),($1,'oro','emoro',$3),($1,'oro','emporo',$4),($1,'oro','emoro',$5),($1,'oro','emoro',$6)`,
      [writer,emoroA,emoroSameAddr,emporoA,vacant,rework]);
    await db.query(`INSERT INTO workflow_rel.actor_acl VALUES
      ('fixture.staff@example.test','oro','emoro',true),
      ('fixture.staff@example.test','oro','emporo',true),
      ('fixture.other@example.test','oro','emoro',false)`);
    await db.query(`GRANT USAGE ON SCHEMA platform,workflow_rel TO "${writer}";
      GRANT SELECT ON workflow_rel.writer_acl,workflow_rel.actor_acl,platform.job_source_alias,platform.job_source_authority,platform.job_calendar_historical_holds TO "${writer}";
      GRANT SELECT(notion_id,business,wf_org,wf_phase,wf_authority_revision,wf_case_revision), UPDATE(wf_case_revision) ON platform.jobs TO "${writer}";
      GRANT SELECT(id,job_id,position,visit_date,visit_time,wf_org,wf_business,wf_status,wf_revision,wf_access,wf_access_evidence,wf_appointment_evidence),
        INSERT(id,job_id,position,visit_date,visit_time,wf_org,wf_business,wf_status,wf_revision,wf_access,wf_access_evidence,wf_appointment_evidence),
        UPDATE(visit_date,visit_time,wf_status,wf_revision,wf_access,wf_access_evidence,wf_appointment_evidence) ON platform.job_visits TO "${writer}";
      GRANT SELECT ON workflow_rel.work_item,workflow_rel.visit_item,workflow_rel.visit_history,workflow_rel.receipt,workflow_rel.calendar_intent TO "${writer}";
      GRANT INSERT ON workflow_rel.visit_item,workflow_rel.visit_history,workflow_rel.receipt,workflow_rel.calendar_intent TO "${writer}";
      ALTER TABLE workflow_rel.writer_acl ENABLE ROW LEVEL SECURITY;
      CREATE POLICY wf_acl_self ON workflow_rel.writer_acl TO "${writer}" USING(role_name=current_user);
      ALTER TABLE workflow_rel.actor_acl ENABLE ROW LEVEL SECURITY;
      CREATE POLICY wf_actor_scoped ON workflow_rel.actor_acl TO "${writer}" USING(EXISTS(SELECT 1 FROM workflow_rel.writer_acl a WHERE a.role_name=current_user AND a.org_id=actor_acl.org_id AND a.business=actor_acl.business));
      ALTER TABLE platform.jobs ENABLE ROW LEVEL SECURITY;
      ALTER TABLE platform.job_visits ENABLE ROW LEVEL SECURITY;
      CREATE POLICY wf_writer_jobs ON platform.jobs TO "${writer}" USING(workflow_rel.writer_allowed(wf_org,business,notion_id)) WITH CHECK(workflow_rel.writer_allowed(wf_org,business,notion_id));
      CREATE POLICY wf_writer_visit_read ON platform.job_visits FOR SELECT TO "${writer}" USING(workflow_rel.writer_allowed(wf_org,wf_business,job_id));
      CREATE POLICY wf_writer_visit_add ON platform.job_visits FOR INSERT TO "${writer}" WITH CHECK(workflow_rel.writer_allowed(wf_org,wf_business,job_id));
      CREATE POLICY wf_writer_visit_change ON platform.job_visits FOR UPDATE TO "${writer}" USING(workflow_rel.writer_allowed(wf_org,wf_business,job_id)) WITH CHECK(workflow_rel.writer_allowed(wf_org,wf_business,job_id));`);
    for(const table of ["job_source_authority","job_source_alias","job_calendar_historical_holds"]){
      await db.query(`ALTER TABLE platform.${table} ENABLE ROW LEVEL SECURITY;
        CREATE POLICY wf_n2_writer ON platform.${table} FOR SELECT TO "${writer}" USING(EXISTS(SELECT 1 FROM workflow_rel.writer_acl a WHERE a.role_name=current_user AND a.job_id=${table}.job_id))`);
    }
    for(const table of ["work_item","visit_item","visit_history","receipt","calendar_intent"]){
      await db.query(`ALTER TABLE workflow_rel.${table} ENABLE ROW LEVEL SECURITY; CREATE POLICY wf_scoped ON workflow_rel.${table} TO "${writer}" USING(workflow_rel.writer_allowed(org_id,business,job_id)) WITH CHECK(workflow_rel.writer_allowed(org_id,business,job_id))`);
    }

    const writerQuery:Query=attachPgPoolTransaction(async(sql,params=[])=>(await pool.query(sql,params)).rows as never[],pool);
    const store=relationalWorkflowProof(writerQuery,writer);
    const actor=(jobId:string,business:"emoro"|"emporo"):WorkflowActor=>({scope:{orgId:"oro",legalEntityId:business,jobId},actorId:"fixture.staff@example.test",canEditVisit:true});
    const command=(intentId:string,expectedCaseRevision:number,change:VisitCommand["change"]):VisitCommand=>({intentId,expectedAuthorityRevision:2,expectedCaseRevision,change});

    assert.equal(await workflowFenceInstalled(db.query,{PLATFORM_WORKFLOW_LEGACY_FENCE_REQUIRED:"1"}),true);
    assert.equal(await legacyWorkflowHeld(db.query,emoroA,"emoro"),true);
    assert.equal(await legacyWorkflowHeld(db.query,emporoA,"emporo"),true);
    await assert.rejects(assertLegacyWorkflowJob(db.query,{jobId:emoroA,business:"emoro"},{PLATFORM_WORKFLOW_LEGACY_FENCE_REQUIRED:"1"}),/protected/);
    await assert.rejects(db.query("UPDATE platform.jobs SET status='Complete' WHERE notion_id=$1",[emoroA]),/fenced/);

    // Same address, two Emoro jobs stay separate identities.
    await executeVisitCommand(store,actor(emoroA,"emoro"),command("add-a",0,{kind:"add",visitId:"visit-a",itemIds:["repair"]}));
    await executeVisitCommand(store,actor(emoroSameAddr,"emoro"),command("add-b",0,{kind:"add",visitId:"visit-b",itemIds:["book"]}));
    const visits=await db.query<{job_id:string;id:string}>("SELECT job_id,id FROM platform.job_visits WHERE id IN ('visit-a','visit-b') ORDER BY id");
    assert.deepEqual(visits,[{job_id:emoroA,id:"visit-a"},{job_id:emoroSameAddr,id:"visit-b"}]);

    // Cross-company writer cannot see the other entity's job through RLS? writer ACL includes both; actor resolve still scopes by business.
    assert.equal(await resolveWorkflowActor(writerQuery,"fixture.staff@example.test","emporo",emoroA,"oro"),null);
    assert.ok(await resolveWorkflowActor(writerQuery,"fixture.staff@example.test","emoro",emoroA,"oro"));
    assert.equal(await resolveWorkflowActor(writerQuery,"fixture.other@example.test","emoro",emoroA,"oro"),null);

    // Vacant / unverified access cannot confirm a booking.
    await executeVisitCommand(store,actor(vacant,"emoro"),command("vacant-add",0,{kind:"add",visitId:"visit-vacant",itemIds:["vacant-work"]}));
    await assert.rejects(executeVisitCommand(store,actor(vacant,"emoro"),command("vacant-book",1,{kind:"reschedule",visitId:"visit-vacant",expectedVisitRevision:0,date:"2027-01-05",time:"morning",agreed:true,appointmentEvidenceRef:"no-access",reason:"try confirm"})),/access/);

    // Normal path: access, book, reschedule, additional visit for remaining paint (split work / later visit).
    await executeVisitCommand(store,actor(emoroA,"emoro"),command("access-a",1,{kind:"record_access",visitId:"visit-a",expectedVisitRevision:0,reason:"Tenant confirmed",evidenceRef:"sms-fixture"}));
    await executeVisitCommand(store,actor(emoroA,"emoro"),command("book-a",2,{kind:"reschedule",visitId:"visit-a",expectedVisitRevision:1,date:"2027-01-05",time:"morning",agreed:true,appointmentEvidenceRef:"call-fixture",reason:"Booked"}));
    await executeVisitCommand(store,actor(emoroA,"emoro"),command("move-a",3,{kind:"reschedule",visitId:"visit-a",expectedVisitRevision:2,date:"2027-01-06",time:"14:30",agreed:false,reason:"Tenant asked to move"}));
    await executeVisitCommand(store,actor(emoroA,"emoro"),command("add-paint",4,{kind:"add",visitId:"visit-paint",itemIds:["paint"],additionalReason:"second attendance after tap repair"}));

    // Duplicate intent is idempotent; stale case revision is rejected.
    const again=await executeVisitCommand(store,actor(emoroA,"emoro"),command("book-a",2,{kind:"reschedule",visitId:"visit-a",expectedVisitRevision:1,date:"2027-01-05",time:"morning",agreed:true,appointmentEvidenceRef:"call-fixture",reason:"Booked"}));
    assert.equal(again.intentId,"book-a");
    await assert.rejects(executeVisitCommand(store,actor(emoroA,"emoro"),command("stale",3,{kind:"cancel",visitId:"visit-a",expectedVisitRevision:3,reason:"stale"})),/changed/);

    // Cancel only the selected visit; remaining paint visit stays.
    await executeVisitCommand(store,actor(emoroA,"emoro"),command("cancel-a",5,{kind:"cancel",visitId:"visit-a",expectedVisitRevision:3,reason:"No longer needed"}));
    const afterCancel=await db.query<{id:string;wf_status:string}>("SELECT id,wf_status FROM platform.job_visits WHERE job_id=$1 ORDER BY id",[emoroA]);
    assert.equal(afterCancel.find(v=>v.id==="visit-a")?.wf_status,"cancelled");
    assert.equal(afterCancel.find(v=>v.id==="visit-paint")?.wf_status,"needs_booking");

    // Rework/callback is an additional visit with explicit reason, not a new status.
    await executeVisitCommand(store,actor(rework,"emoro"),command("rework-add",0,{kind:"add",visitId:"visit-rework",itemIds:["callback"]}));
    await executeVisitCommand(store,actor(rework,"emoro"),command("rework-again",1,{kind:"add",visitId:"visit-rework-2",itemIds:["callback"],additionalReason:"callback after leak returned"}));

    // Concurrent identical adds collapse to one receipt.
    const pair=await Promise.all([
      executeVisitCommand(store,actor(emporoA,"emporo"),command("pipe-add",0,{kind:"add",visitId:"visit-pipe",itemIds:["pipe"]})),
      executeVisitCommand(store,actor(emporoA,"emporo"),command("pipe-add",0,{kind:"add",visitId:"visit-pipe",itemIds:["pipe"]})),
    ]);
    assert.deepEqual(pair[0],pair[1]);
    assert.equal((await db.query("SELECT id FROM platform.job_visits WHERE id='visit-pipe'")).length,1);

    const display=await readWorkflowDisplay(writerQuery,async()=>undefined,{email:"fixture.staff@example.test",orgId:"oro",business:"emoro",jobId:emoroA});
    assert.equal(display?.kind,"verified");
    const links=jobStepLinks({jobId:emoroA,business:"emoro"});
    const facts={jobId:emoroA,business:"emoro" as const,address:"TEST 10 Synthetic St",tenant:"",status:"Complete",invoiceState:"paid" as const,operationalWorkflow:display!};
    assert.equal(jobNextView(facts,links).notice,display!.nextLabel);
    assert.equal(jobsToDo([facts],()=>links)[0]?.label,display!.nextLabel);
    assert.equal(deskStepItems(facts,links)[0]?.text,display!.nextLabel);

    // Partial completion + required report stay operationally independent of issued invoices.
    const partial=projectWorkCase({
      identity:{orgId:"oro",legalEntityId:"emoro",jobId:emoroA},
      revision:1,
      items:[
        {orgId:"oro",legalEntityId:"emoro",jobId:emoroA,id:"repair",description:"Fix leaking tap",authority:"approved",approvalRef:"quote-v1",progress:"complete",charging:"chargeable",blockers:[],reportRequired:false},
        {orgId:"oro",legalEntityId:"emoro",jobId:emoroA,id:"paint",description:"Make good after repair",authority:"approved",approvalRef:"quote-v1",progress:"not_started",charging:"chargeable",blockers:[],reportRequired:true},
      ],
      visits:[],
    },{orgId:"oro",legalEntityId:"emoro",jobId:emoroA});
    assert.equal(partial.work,"partially_complete");
    assert.equal(partial.next,"book_visit");
    const reportPending=projectWorkCase({
      identity:{orgId:"oro",legalEntityId:"emoro",jobId:emoroA},
      revision:2,
      items:[
        {orgId:"oro",legalEntityId:"emoro",jobId:emoroA,id:"repair",description:"Fix leaking tap",authority:"approved",approvalRef:"quote-v1",progress:"complete",charging:"chargeable",blockers:[],reportRequired:false},
        {orgId:"oro",legalEntityId:"emoro",jobId:emoroA,id:"paint",description:"Make good after repair",authority:"approved",approvalRef:"quote-v1",progress:"complete",charging:"chargeable",blockers:[],reportRequired:true},
      ],
      visits:[],
    },{orgId:"oro",legalEntityId:"emoro",jobId:emoroA});
    assert.equal(reportPending.next,"review_report");

    const cookie=JOBS_COOKIE+"="+await signJobsSession("fixture.staff@example.test");
    const post=createWorkflowSchedulePost({
      storeForActor:a=>relationalWorkflowProof(writerQuery,writer,async(tx,scope)=>{await attestWorkflowActor(tx,a,scope)}),
      resolveActor:(email,business,jobId)=>resolveWorkflowActor(writerQuery,email,business,jobId,"oro"),
    });
    const req=(body:unknown,who=cookie)=>new Request("https://fixture.example.test/jobs/api/schedule",{method:"POST",headers:{cookie:who,origin:"https://fixture.example.test","content-type":"application/json"},body:JSON.stringify(body)});
    const otherCookie=JOBS_COOKIE+"="+await signJobsSession("fixture.other@example.test");
    assert.equal((await post(req({mode:"workflow",business:"emporo",jobId:emoroA,notify:false,intentId:"cross",expectedAuthorityRevision:2,expectedCaseRevision:0,change:{kind:"add",visitId:"x",itemIds:["repair"]}}))).status,403);
    assert.equal((await post(req({mode:"workflow",business:"emoro",jobId:emoroA,notify:false,intentId:"revoked",expectedAuthorityRevision:2,expectedCaseRevision:6,change:{kind:"add",visitId:"y",itemIds:["paint"]}},otherCookie))).status,403);
    assert.equal((await post(new Request("https://fixture.example.test/jobs/api/schedule",{method:"POST",headers:{origin:"https://fixture.example.test","content-type":"application/json"},body:JSON.stringify({mode:"workflow"})}))).status,401);

    await db.query("UPDATE workflow_rel.actor_acl SET can_edit_visit=false WHERE actor_email=$1 AND business='emoro'",["fixture.staff@example.test"]);
    assert.equal(await resolveWorkflowActor(writerQuery,"fixture.staff@example.test","emoro",emoroA,"oro"),null);
    await db.query("UPDATE platform.jobs SET wf_phase='hold',wf_authority_revision=3 WHERE notion_id=$1",[emoroA]);
    await assert.rejects(executeVisitCommand(store,actor(emoroA,"emoro"),command("held",6,{kind:"add",visitId:"held-visit",itemIds:["paint"]})),/not admitted/);

    assert.equal(workflowWriterUrl({PLATFORM_WORKFLOW_RUNTIME_ENABLED:"1",PLATFORM_WORKFLOW_LEGACY_FENCE_REQUIRED:"1",WORKFLOW_DATABASE_URL:db.url}),null);
    assert.deepEqual(await Promise.all(["invoices","quotes"].map(table=>db.query(`SELECT * FROM platform.${table} ORDER BY 1`))),financialBefore);
  }finally{
    if(previousAllowedEmails===undefined)delete process.env.JOBS_ALLOWED_EMAILS;else process.env.JOBS_ALLOWED_EMAILS=previousAllowedEmails;
    if(previousSessionSecret===undefined)delete process.env.JOBS_SESSION_SECRET;else process.env.JOBS_SESSION_SECRET=previousSessionSecret;
    for(const p of pools.values())await p.end().catch(()=>undefined);
    await db.close();
    const cleanup=new pg.Client({connectionString:isolatedPgUrl()});
    try{await cleanup.connect();for(const role of roles)await cleanup.query(`DROP ROLE IF EXISTS "${role}"`)}finally{await cleanup.end()}
  }
});

test("legacy fence stays off when workflow flags are unset and schema is absent",async()=>{
  const db=await openIsolatedPg({lifecycle:false,migrations:["063_schema_migration_ledger.sql"]});
  try{
    assert.equal(await workflowFenceInstalled(db.query,{}),false);
    await db.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state) VALUES($1,'emoro','TEST Legacy','In Progress','has_contact')",["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1"]);
    await db.query("UPDATE platform.jobs SET status='Complete' WHERE notion_id=$1",["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1"]);
    assert.equal((await db.query<{status:string}>("SELECT status FROM platform.jobs WHERE notion_id=$1",["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1"]))[0]?.status,"Complete");
  }finally{
    await db.close();
  }
});
