import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {fieldDraftEnabled,validAttendanceDate,emptyFieldDraft,fieldDraftInputProblem,bindFieldDraft,saveFieldDraft,readFieldDraft,listFieldDrafts,type FieldDraftIdentity} from "@/lib/platform/reports/plumbing/field-draft-store";
import {blankReportLocation} from "@/lib/platform/reports/plumbing/locations";
import {FIELD_DRAFT_MIGRATION,FIELD_DRAFT_MIGRATION_SHA256,fieldDraftSchemaStatus} from "@/lib/platform/reports/plumbing/field-draft-schema";
import {computeMigrationChecksum} from "@/lib/platform/migrations/ledger";
import {runQueryTransaction} from "@/lib/platform/invoices/query-transaction";
import {openIsolatedPg} from "./isolated-pg";
const id="a".repeat(32),id2="b".repeat(32);
const identity:FieldDraftIdentity={orgId:"oro",business:"emoro",jobId:id,address:"Fictional property",agencyCompanyName:"Fixture Agency"};
const date="2027-01-01",photoId="fixturephoto1001";
const sample=()=>({...emptyFieldDraft(identity,date),locationDetails:[{...blankReportLocation("loc-1","building_defects"),area:"Living room",measurementKind:"crack" as const,measurements:{length:"125"}}],selectedModules:["building_defects","recommendations_compliance"] as const,photos:[{id:"photo-1",fileId:photoId,caption:"Example",evidenceNote:"",moduleId:"" as const,locationRecordId:"loc-1"}]});
test("field draft flag is off by default, requires Neon sole authority and guard, dates are exact",()=>{
 assert.equal(fieldDraftEnabled({}),false);assert.equal(fieldDraftEnabled({PLATFORM_REPORT_FIELD_DRAFT_ENABLED:"1"}),false);
 assert.equal(fieldDraftEnabled({PLATFORM_REPORT_FIELD_DRAFT_ENABLED:"1",PLATFORM_NEON_ONLY:"1",PLATFORM_NOTION_EXIT_GUARD_ENABLED:"1"}),true);
 assert.equal(validAttendanceDate("2027-02-29"),false);assert.equal(validAttendanceDate("2028-02-29"),true);
});
test("incomplete work can be saved, but identity drift, malformed measurements and unverified photos fail closed",()=>{
 const input=sample(),allowed=new Set([photoId]);
 assert.equal(fieldDraftInputProblem(input,identity,date,allowed),null);
 for(const patch of [{jobId:id2},{propertySummary:"Other property"},{billingEntity:"emporo"},{agencyCompanyName:"Other agency"},{inspectionDate:"2027-01-02"},{orgId:"other"}])assert.ok(fieldDraftInputProblem({...input,...patch},identity,date,allowed));
 assert.match(fieldDraftInputProblem({...input,locationDetails:[{...input.locationDetails[0],measurements:{length:"125 mm"}}]},identity,date,allowed)??"",/measurement/);
 assert.match(fieldDraftInputProblem(input,identity,date,new Set())??"",/photo/);
 assert.match(fieldDraftInputProblem({...input,photos:[{...input.photos[0],locationRecordId:"wrong"}]},identity,date,allowed)??"",/missing/);
 const bound=bindFieldDraft(identity,date,input);
 assert.equal(bound.locationDetails?.[0]?.measurements.length,"125");
 assert.equal(bound.locationDetails?.[0]?.observation,"");
 assert.equal(bound.photos[0]?.locationRecordId,"loc-1");
});
test("a field draft is explicitly saved; date, revision and origin are bound into review",()=>{
 const ui=readFileSync(new URL("../src/components/jobs/field-report-draft-screen.tsx",import.meta.url),"utf8");
 const editor=readFileSync(new URL("../src/components/jobs/plumbing-report-builder.tsx",import.meta.url),"utf8");
 const route=readFileSync(new URL("../src/app/jobs/api/reports/plumbing/field-draft/route.ts",import.meta.url),"utf8");
 const invoice=readFileSync(new URL("../src/app/jobs/api/invoice/route.ts",import.meta.url),"utf8");
 assert.match(ui,/expectedRevision:revision.current/);
 assert.match(ui,/attendanceDate:selected/);
 assert.match(editor,/Save attendance draft/);assert.match(editor,/Leave without saving/);
 assert.match(route,/requireJobsUser/);assert.match(route,/opened.branch!==testBranchId/);assert.match(route,/fieldDraftEnabled/);
 assert.doesNotMatch(route,/deliverInvoiceEmail|sendGmail|patchJob/);
 assert.match(invoice,/fieldDrafts.length>1/);assert.match(invoice,/current.revision!==origin.revision/);assert.match(invoice,/fieldOrigin/);
});
test("PG field drafts isolate brands and visits with optimistic revision conflicts and immutable original creation",async()=>{
 const db=await openIsolatedPg({lifecycle:false,migrations:["063_schema_migration_ledger.sql"]});
 try{
  const migration=readFileSync(new URL("../db/migrations/076_job_report_field_drafts.sql",import.meta.url),"utf8");
  assert.equal(FIELD_DRAFT_MIGRATION_SHA256,computeMigrationChecksum(migration));
  assert.equal(await fieldDraftSchemaStatus(db.query),"absent");
  await assert.rejects(db.query(migration),/explicit transactional admission/);
  await db.query("SELECT platform.register_schema_migration($1,$2,'fixture','isolated ledger fixture only')",["074_n2_authority_registry.sql","74f8ad65214d1b7cfc5a4437b0909ad253e201c4ba6ef6d1b46774fcbb65780a"]);
  await runQueryTransaction(db.query,async q=>{await q("SET LOCAL oro.report_field_draft_apply_approved='1'");await q(migration);});
  assert.equal(await fieldDraftSchemaStatus(db.query),"partial");
  await db.query("SELECT platform.register_schema_migration($1,$2,'fixture','test only')",[FIELD_DRAFT_MIGRATION,FIELD_DRAFT_MIGRATION_SHA256]);
  assert.equal(await fieldDraftSchemaStatus(db.query),"ready");
  await db.query("ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean DEFAULT false");
  await db.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state,notion_created_at,address) VALUES($1,'emoro','Fixture','Quoting','has_contact','2026-12-01T00:00:00Z','Fictional property'),($2,'emporo','Fixture','Quoting','has_contact','2026-12-01T00:00:00Z','Other property')",[id,id2]);
  const before=await db.query("SELECT notion_id,business,status FROM platform.jobs ORDER BY notion_id");
  const draft=bindFieldDraft(identity,date,sample());
  const first=await saveFieldDraft(db.query,identity,date,0,draft,"fixture@example.invalid");
  assert.equal(first?.revision,1);
  assert.equal(await saveFieldDraft(db.query,identity,date,0,draft,"fixture@example.invalid"),null);
  const next=await saveFieldDraft(db.query,identity,date,1,{...draft,findingsSummary:"Updated fixture"},"fixture@example.invalid");
  assert.equal(next?.revision,2);assert.equal(await saveFieldDraft(db.query,identity,date,1,draft,"fixture@example.invalid"),null);
  const fresh=await readFieldDraft(db.query,identity,date);
  assert.equal(fresh?.draft.findingsSummary,"Updated fixture");
  assert.equal(fresh?.draft.locationDetails?.[0].measurements.length,"125");
  assert.equal(fresh?.draft.photos[0]?.locationRecordId,"loc-1");
  const secondDate="2027-01-02";assert.ok(await saveFieldDraft(db.query,identity,secondDate,0,emptyFieldDraft(identity,secondDate),"fixture@example.invalid"));
  assert.deepEqual((await listFieldDrafts(db.query,identity)).map(x=>x.attendanceDate),[secondDate,date]);
  assert.equal(await readFieldDraft(db.query,{...identity,business:"emporo"},date),null);
  assert.equal(await saveFieldDraft(db.query,{...identity,business:"emporo"},date,0,draft,"fixture@example.invalid"),null);
  await assert.rejects(readFieldDraft(db.query,{...identity,address:"Other address"},date),/identity changed/);
  assert.deepEqual(await db.query("SELECT notion_id,business,status FROM platform.jobs ORDER BY notion_id"),before);
  await db.query("UPDATE platform.jobs SET inactive=true WHERE notion_id=$1",[id]);
  assert.equal(await readFieldDraft(db.query,identity,date),null);
  assert.equal(await saveFieldDraft(db.query,identity,date,2,draft,"fixture@example.invalid"),null);
 }finally{await db.close();}
});

test("schema admission requires exact migration checksum, structure, constraints and usable index",async()=>{
 const columns=Object.entries({org_id:"text",business:"text",job_id:"text",attendance_date:"date",revision:"integer",draft_json:"jsonb",created_at:"timestamp with time zone",updated_at:"timestamp with time zone",updated_by:"text"}).map(([column_name,data_type])=>({column_name,data_type,is_nullable:"NO"}));
 const constraints=[
  ["report_field_pk","p","PRIMARY KEY (org_id, business, job_id, attendance_date)"],
  ["report_field_job_fk","f","FOREIGN KEY (job_id) REFERENCES platform.jobs(notion_id) ON DELETE RESTRICT"],
  ["report_field_org_check","c","CHECK ((org_id = 'oro'::text))"],
  ["report_field_business_check","c","CHECK ((business = ANY (ARRAY['emoro'::text, 'emporo'::text])))"],
  ["report_field_revision_check","c","CHECK (((revision >= 1) AND (revision <= 2147483646)))"],
  ["report_field_payload_check","c","CHECK (((jsonb_typeof(draft_json) = 'object'::text) AND (octet_length((draft_json)::text) <= 250000)))"],
  ["report_field_actor_check","c","CHECK (((char_length(updated_by) >= 1) AND (char_length(updated_by) <= 320)))"],
 ].map(([name,kind,definition])=>({name,kind,definition,valid:true}));
 const mock=(options:{present?:boolean;registered?:boolean;badChecksum?:boolean;badIndex?:boolean;badConstraint?:boolean}={})=>async<T,>(sql:string):Promise<T[]>=>{
  if(sql.includes("AS table_present"))return [{table_present:options.present!==false,ledger_present:true}] as T[];
  if(sql.includes("SELECT checksum"))return (options.registered===false?[]:[{checksum:options.badChecksum?"0".repeat(64):FIELD_DRAFT_MIGRATION_SHA256}]) as T[];
  if(sql.includes("information_schema.columns"))return columns as T[];
  if(sql.includes("pg_constraint"))return (options.badConstraint?constraints.slice(1):constraints) as T[];
  if(sql.includes("pg_index"))return [{valid:!options.badIndex,ready:true}] as T[];
  throw Error("unexpected");
 };
 assert.equal(await fieldDraftSchemaStatus(mock({present:false,registered:false})),"absent");
 assert.equal(await fieldDraftSchemaStatus(mock({registered:false})),"partial");
 assert.equal(await fieldDraftSchemaStatus(mock({badChecksum:true})),"partial");
 assert.equal(await fieldDraftSchemaStatus(mock({badIndex:true})),"partial");
 assert.equal(await fieldDraftSchemaStatus(mock({badConstraint:true})),"partial");
 assert.equal(await fieldDraftSchemaStatus(mock()),"ready");
});
