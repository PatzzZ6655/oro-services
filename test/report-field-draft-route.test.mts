import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {JOBS_COOKIE,signJobsSession} from "@/lib/jobs-app/session";
import * as billing from "@/lib/platform/billing/quote-store";
import * as identityModule from "@/lib/platform/reports/plumbing/field-draft-identity";
import * as store from "@/lib/platform/reports/plumbing/field-draft-store";
import * as fieldSchema from "@/lib/platform/reports/plumbing/field-draft-schema";
import * as photos from "@/lib/jobs-app/photo-drive";
import {testBranchId} from "@/lib/platform/automations/types";
import {invoiceReportEmailReviewHash} from "@/lib/platform/reports/plumbing/invoice-report-review";
const jobId="a".repeat(32),date="2027-01-01",actor="fixture@example.test",photoId="fixturephoto1001";
const identity={orgId:"oro" as const,business:"emoro" as const,jobId,address:"Fictional property",agencyCompanyName:"Fixture Agency"};
test("authenticated field route only saves explicit partial drafts, rejects branch mismatch and stale revisions",async t=>{
 const flags=["JOBS_ALLOWED_EMAILS","JOBS_SESSION_SECRET","PLATFORM_REPORT_FIELD_DRAFT_ENABLED","PLATFORM_NEON_ONLY","PLATFORM_NOTION_EXIT_GUARD_ENABLED"];
 const old=Object.fromEntries(flags.map(k=>[k,process.env[k]]));
 try{
  process.env.JOBS_ALLOWED_EMAILS=actor;process.env.JOBS_SESSION_SECRET="fixture-field-secret-not-live";process.env.PLATFORM_NEON_ONLY="1";process.env.PLATFORM_NOTION_EXIT_GUARD_ENABLED="1";delete process.env.PLATFORM_REPORT_FIELD_DRAFT_ENABLED;
  t.mock.module("next/server.js",{namedExports:{connection:async()=>{}}});
  t.mock.module(new URL("../src/lib/platform/reports/plumbing/field-draft-schema.ts",import.meta.url).href,{namedExports:{...fieldSchema,fieldDraftSchemaStatus:async()=>"ready"}});
  let saves=0,opens=0,branch=testBranchId,revision=0,reads=0,changeOnRead=false,photoReads=0;let fixtureSaved:store.SavedFieldDraft|null=null;
  t.mock.module(new URL("../src/lib/platform/billing/quote-store.ts",import.meta.url).href,{namedExports:{...billing,openBillingQuery:async()=>{opens++;return {query:async()=>{throw Error("unexpected DB access")},branch}}}});
  t.mock.module(new URL("../src/lib/platform/reports/plumbing/field-draft-identity.ts",import.meta.url).href,{namedExports:{...identityModule,resolveFieldDraftIdentity:async(_q:unknown,b:string,j:string)=>b==="emoro"&&j===jobId?identity:null}});
  t.mock.module(new URL("../src/lib/jobs-app/photo-drive.ts",import.meta.url).href,{namedExports:{...photos,listBoundReportPhotoChoices:async()=>[{fileId:photoId,label:"Ground Floor / Living Room / before",level:"Ground Floor",area:"Living Room"}],readBoundReportPhotos:async()=>{photoReads++;return null}}});
  t.mock.module(new URL("../src/lib/platform/reports/plumbing/field-draft-store.ts",import.meta.url).href,{namedExports:{...store,listFieldDrafts:async()=>[],readFieldDraft:async()=>{reads++;return changeOnRead&&reads>1&&fixtureSaved?{...fixtureSaved,revision:fixtureSaved.revision+1}:fixtureSaved},saveFieldDraft:async(_q:unknown,_i:unknown,d:string,expected:number,draft:unknown,by:string)=>{assert.equal(d,date);assert.equal(by,actor);saves++;if(expected!==revision)return null;return {attendanceDate:d,revision:++revision,updatedAt:"2027-01-01T00:00:00Z",draft}}}});
  const {POST}=await import("@/app/jobs/api/reports/plumbing/field-draft/route");
  const cookie=`${JOBS_COOKIE}=${encodeURIComponent(await signJobsSession(actor))}`;
  const req=(body:Record<string,unknown>,auth=true)=>new Request("http://localhost:3000/jobs/api/reports/plumbing/field-draft",{method:"POST",headers:{"content-type":"application/json",origin:"http://localhost:3000",...(auth?{cookie}:{})},body:JSON.stringify({business:"emoro",jobId,...body})});
  assert.equal((await POST(req({action:"list"},false))).status,401);
  assert.equal((await POST(req({action:"list"}))).status,403);assert.equal(opens,0);
  process.env.PLATFORM_REPORT_FIELD_DRAFT_ENABLED="1";
  branch="wrong-branch";assert.equal((await POST(req({action:"list"}))).status,503);branch=testBranchId;
  assert.equal((await POST(req({action:"list",business:"emporo"}))).status,409);
  const ctx=await POST(req({action:"load",attendanceDate:date}));assert.equal(ctx.status,200);const loaded=await ctx.json();assert.equal(loaded.revision,0);
  const gallery=await POST(req({action:"photos"}));assert.equal(gallery.status,200);assert.equal((await gallery.json()).photos[0].area,"Living Room");assert.equal(saves,0);
  assert.equal((await POST(req({action:"save",attendanceDate:date,expectedRevision:0,draft:{...loaded.draft,billingEntity:"emporo"}}))).status,422);assert.equal(saves,0);
  const saved=await POST(req({action:"save",attendanceDate:date,expectedRevision:0,draft:loaded.draft}));assert.equal(saved.status,200);assert.equal((await saved.json()).revision,1);
  assert.equal((await POST(req({action:"save",attendanceDate:date,expectedRevision:0,draft:loaded.draft}))).status,409);
  assert.equal(saves,2);
  fixtureSaved={attendanceDate:date,revision:2,updatedAt:"2027-01-01T00:00:00Z",draft:{...loaded.draft,workCompleted:"Fictional completed work.",recommendations:"Replace another part later.",locationDetails:[{id:"pending-1",level:"Ground",area:"Kitchen",element:"Cabinet",observation:"Loose shelf",result:"issue_noted"},{id:"done-1",level:"Ground",area:"Hall",element:"Door",observation:"Hinge",result:"rectified"}]}};
  const options=await POST(req({action:"document-options",attendanceDate:date}));assert.equal(options.status,200);assert.deepEqual((await options.json()).issues.map((x:{id:string})=>x.id),["pending-1"]);
  const inv=await POST(req({action:"document-draft",attendanceDate:date,expectedRevision:2,kind:"invoice"}));assert.equal(inv.status,200);const invJson=await inv.json();assert.match(invJson.document.wording,/Fictional completed work/);assert.doesNotMatch(invJson.document.wording,/Replace another part/);assert.deepEqual(invJson.document.priceSuggestions,[]);
  const quote=await POST(req({action:"document-draft",attendanceDate:date,expectedRevision:2,kind:"quote",selectedIssueIds:["pending-1"]}));assert.equal(quote.status,200);assert.match((await quote.json()).document.scope,/Loose shelf/);
  assert.equal((await POST(req({action:"document-draft",attendanceDate:date,expectedRevision:1,kind:"invoice"}))).status,409);
  assert.equal((await POST(req({action:"document-draft",attendanceDate:date,expectedRevision:2,kind:"quote",selectedIssueIds:["done-1"]}))).status,422);assert.equal(saves,2);
  // A preview uses the saved exact revision, not the requested prose or the invoice.
  assert.equal((await POST(req({action:"pdf-preview",attendanceDate:date,expectedRevision:1}))).status,409);
  assert.equal((await POST(req({action:"pdf-preview",attendanceDate:date,expectedRevision:2}))).status,422);
  fixtureSaved={attendanceDate:date,revision:3,updatedAt:"2027-01-01T00:00:00Z",draft:store.bindFieldDraft(identity,date,{...loaded.draft,reportPurpose:"service",explicitFormalOverride:true,generalScopeConfirmed:true,selectedModules:["recommendations_compliance"],checkResults:{recommendations_compliance:{verification:"satisfactory",handover:"satisfactory"}},findingsSummary:"Fictional observation.",workCompleted:"Fictional completed work.",photos:[]})};
  const preview=await POST(req({action:"pdf-preview",attendanceDate:date,expectedRevision:3,draft:{billingEntity:"emporo",findingsSummary:"Ignore supplied draft"}}));
  assert.equal(preview.status,200);assert.equal(preview.headers.get("x-oro-report-preview"),"true");
  assert.equal(preview.headers.get("x-oro-report-revision"),"3");
  assert.match(preview.headers.get("content-disposition")??"",/EMB_RPT_DRAFT_R3_Maintenance_Report.pdf/);
  assert.ok((await PDFDocument.load(await preview.arrayBuffer())).getPageCount()>0);assert.equal(saves,2);assert.equal(photoReads,0);
  reads=0;changeOnRead=true;assert.equal((await POST(req({action:"pdf-preview",attendanceDate:date,expectedRevision:3}))).status,409);changeOnRead=false;
  fixtureSaved={...fixtureSaved,draft:{...fixtureSaved.draft,photos:[{id:"photo1",fileId:photoId,caption:"Fixture photo",evidenceNote:"",moduleId:""}]}};
  assert.equal((await POST(req({action:"pdf-preview",attendanceDate:date,expectedRevision:3}))).status,422);assert.equal(photoReads,1);assert.equal(saves,2);

 }finally{for(const k of flags)if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k];}
});
test("invoice review hash binds selected field attendance revision; removing or changing origin changes proof",()=>{
 const pair={ok:true,liveSend:false,writesDatabase:false,reviewHash:"a".repeat(64),reportSnapshotHash:"b".repeat(64),reportNumber:"EMB_RPT_9999",attachments:[]} as const;
 const email={pair:{...pair,attachments:[]},business:"emoro" as const,recipient:"fixture@example.invalid",subject:"Fixture",text:"Fixture"};
 const withOrigin=invoiceReportEmailReviewHash({...email,fieldOrigin:{attendanceDate:date,revision:1}});
 assert.notEqual(withOrigin,invoiceReportEmailReviewHash(email));
 assert.notEqual(withOrigin,invoiceReportEmailReviewHash({...email,fieldOrigin:{attendanceDate:date,revision:2}}));
});
