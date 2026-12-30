import test from "node:test";
import assert from "node:assert/strict";
import { openIsolatedPg } from "./isolated-pg";
import { smsPicksFromNeonRoster } from "@/lib/neon-sms-picks";
import { searchSmsPicks } from "@/lib/sms-job-pick";
import type { SmsOpenJob } from "@/lib/sms-reply-jobs";
import { mutePhoneKey } from "@/lib/platform/contacts/mute";

const a="11111111111141118111111111111111",b="22222222222242228222222222222222";
const ids=["3","4","5","6","7","8","9"].map(c=>c.repeat(32));
const job=(jobId:string,business:"emoro"|"emporo"):SmsOpenJob=>({business,jobId,title:"Fixture job",address:"99 Fictional Road",status:"In Progress",scheduled:"",description:"Fixture work"});
test("Neon SMS picker preserves both brand identities, deduplicates tenant mirrors, blocks mutes and cross-brand contacts",async()=>{
 const d=await openIsolatedPg({lifecycle:false,migrations:["013_platform_job_edits.sql","053_job_contacts_note.sql","043_tenant_mute_and_bounce.sql"]});
 try{
  await d.query("ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean DEFAULT false");
  const [pmA,pmB,tenantA,tenantB,temp,muted,wrong]=ids as string[];
  for(const [id,business,name,phone,email,role] of [
    [pmA,"emoro","Fixture PM Alpha","0491570006","pm-a@example.test","customer"],
    [pmB,"emporo","Fixture PM Beta","0491570007","pm-b@example.test","customer"],
    [tenantA,"emoro","Fixture Tenant Alpha","0491570008","alpha@example.test","tenant"],
    [tenantB,"emporo","Fixture Tenant Beta","0491570009","beta@example.test","tenant"],
    [temp,"emoro","Fixture Temporary","0491570010","temp@example.test","other"],
    [muted,"emoro","Fixture Muted","0491570011","muted@example.test","tenant"],
    [wrong,"emporo","Fixture Wrong Brand","0491570012","wrong@example.test","tenant"],
  ])await d.query("INSERT INTO platform.contacts(notion_id,business,name,phone,email,role) VALUES($1,$2,$3,$4,$5,$6)",[id,business,name,phone,email,role]);
  await d.query("INSERT INTO platform.jobs(notion_id,business,title,contact_state,customer_id) VALUES($1,'emoro','Fixture job','has_contact',$3),($2,'emporo','Fixture job','has_contact',$4)",[a,b,pmA,pmB]);
  await d.query("INSERT INTO platform.job_contacts(job_id,contact_id,role,note) VALUES($1,$3,'tenant',''),($1,$4,'other','Fixture temporary access'),($1,$5,'tenant',''),($1,$6,'tenant',''),($2,$7,'tenant','')",[a,b,tenantA,temp,muted,wrong,tenantB]);
  await d.query("INSERT INTO platform.job_tenants(id,job_id,business,name,phone,email) VALUES('mirror-one',$1,'emoro','Fixture Tenant Alpha','+61491570008','alpha@example.test'),('mirror-two',$1,'emporo','Fixture Wrong Brand','0491570012','wrong@example.test')",[a]);
  await d.query("INSERT INTO platform.contact_mutes(job_id,kind,value) VALUES($1,'phone',$2)",["11111111-1111-4111-8111-111111111111",mutePhoneKey("0491570011")]);
  const rows=await smsPicksFromNeonRoster(d.query,[job(a,"emoro"),job(b,"emporo")]);
  assert.equal(rows.length,2);
  assert.deepEqual(rows[0]!.tenants,[{name:"Fixture Tenant Alpha",phone:"+61491570008"}]);
  assert.deepEqual(rows[0]!.temporaryContacts,[{name:"Fixture Temporary",phone:"+61491570010",note:"Fixture temporary access"}]);
  assert.equal(rows[0]!.pmPhone,"+61491570006");
  assert.equal(rows[1]!.pmPhone,"+61491570007");
  assert.deepEqual(rows[1]!.tenants,[{name:"Fixture Tenant Beta",phone:"+61491570009"}]);
  assert.equal(searchSmsPicks(rows,"Fixture Temporary",true).length,1);
  assert.equal(searchSmsPicks(rows,"Wrong Brand",true).length,0);
  await assert.rejects(()=>smsPicksFromNeonRoster(d.query,[job(a,"emoro"),job(a,"emporo")]),/Ambiguous/);
  assert.equal(Number((await d.query<{n:string}>("SELECT count(*) n FROM platform.job_contacts"))[0]!.n),5);
 }finally{await d.close()}
});

test("Neon-only SMS search and select do not require a Notion token or fallback",async t=>{
 const prior=process.env.PLATFORM_NEON_ONLY,token=process.env.NOTION_TOKEN,oldFetch=globalThis.fetch;
 process.env.PLATFORM_NEON_ONLY="1";delete process.env.NOTION_TOKEN;
 let providerCalls=0, dbCalls=0,available=true;
 globalThis.fetch=async()=>{providerCalls++;throw Error("provider must not be called");};
 try{
  const runtime=await import("@/lib/platform/cutover/n2-runtime");
  const jobs=await import("@/lib/sms-reply-jobs");
  const source=await import("@/lib/neon-sms-picks");
  t.mock.module(new URL("../src/lib/platform/cutover/n2-runtime.ts",import.meta.url).href,{namedExports:{...runtime,openN2AggregateRuntime:async()=>available?async()=>[]:null}});
  t.mock.module(new URL("../src/lib/sms-reply-jobs.ts",import.meta.url).href,{namedExports:{...jobs,loadN2RoutedJobs:async()=>[job(a,"emoro"),job(b,"emporo")]}});
  t.mock.module(new URL("../src/lib/neon-sms-picks.ts",import.meta.url).href,{namedExports:{...source,smsPicksFromNeonRoster:async(_query:unknown,roster:SmsOpenJob[])=>{dbCalls++;return roster.map(j=>({id:j.jobId,business:j.business,title:j.title,address:j.address,status:j.status,vacant:false,tenantName:"",tenantPhone:"",pmName:"",pmPhone:"",brand:j.business}));}}});
  const {loadSmsPicks,resolveSmsPick}=await import("@/lib/sms-job-pick-live");
  const loaded=await loadSmsPicks();assert.ok(loaded.ok);if(loaded.ok)assert.equal(loaded.jobs.length,2);
  const selected=await resolveSmsPick(b);assert.equal(selected.job?.business,"emporo");
  assert.equal((await resolveSmsPick("c".repeat(32))).job,null);
  available=false;assert.equal((await loadSmsPicks()).ok,false);assert.equal((await resolveSmsPick(a)).job,null);
  assert.equal(providerCalls,0);assert.equal(dbCalls,3);
 }finally{
  globalThis.fetch=oldFetch;
  if(prior===undefined)delete process.env.PLATFORM_NEON_ONLY;else process.env.PLATFORM_NEON_ONLY=prior;
  if(token===undefined)delete process.env.NOTION_TOKEN;else process.env.NOTION_TOKEN=token;
 }
});
