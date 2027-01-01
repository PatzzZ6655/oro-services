import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openIsolatedPg,isolatedPgUrl} from "./isolated-pg";
import {runQueryTransaction} from "@/lib/platform/invoices/query-transaction";
import {computeMigrationChecksum} from "@/lib/platform/migrations/ledger";
import {serviceLibrarySchemaReady} from "@/lib/platform/service-catalogue/library-runtime";
import {initialServiceVersions,catalogueAsOf,priceLibrarySelection} from "@/lib/platform/service-catalogue/library";
import {appendApprovedVersion,loadLibraryVersions} from "@/lib/platform/service-catalogue/library-store";

const migrationName="077_service_price_library.sql";
const migration=readFileSync(new URL("../db/migrations/"+migrationName,import.meta.url),"utf8");
test("PG16 service library: isolated migration, scoped reads, append-only versions, concurrency and historical snapshot",async()=>{
 // Do not permit this test fixture to connect to a non-loopback database.
 const url=new URL(isolatedPgUrl());assert.ok(["127.0.0.1","localhost","[::1]"].includes(url.hostname));assert.equal(url.pathname,"/oro_a2_test");
 const d=await openIsolatedPg({migrations:["063_schema_migration_ledger.sql"]});
 try{
  assert.equal(await serviceLibrarySchemaReady(d.query),false);
  const before=await d.query("SELECT count(*)::text AS n FROM platform.jobs");
  await assert.rejects(d.query(migration),/isolated-only/);
  await runQueryTransaction(d.query,async q=>{await q("SET LOCAL oro.service_library_isolated_approved='1'");await q(migration);});
  assert.equal(await serviceLibrarySchemaReady(d.query),false);
  await d.query("SELECT platform.register_schema_migration($1,$2,'fixture','isolated test only')",[migrationName,computeMigrationChecksum(migration)]);
  assert.equal(await serviceLibrarySchemaReady(d.query),true);
  await assert.rejects(loadLibraryVersions(d.query,"oro","2027-01-01"),/unavailable or empty/);
  const base=initialServiceVersions.find(x=>x.serviceId==="emb-handy-general-labour")!;
  const v1={...base,approvedBy:"fixture",approvalRef:"fixture-v1"};
  await appendApprovedVersion(d.query,"oro",v1);
  const scope=await loadLibraryVersions(d.query,"oro","2027-01-01");
  assert.equal(scope.length,1);assert.equal(scope[0]!.version,1);
  assert.equal(scope[0]!.rate.kind,"timed");
  const x={orgId:"oro",billingEntity:"emoro" as const,asOf:"2027-01-01",attendances:[{attendanceId:"fixture-1",serviceIds:[v1.serviceId],handymanMinutes:60}],items:[],custom:[]};
  const snapshot=priceLibrarySelection(x,scope);assert.equal(snapshot.totalIncGstCents,8800);
  const foreign={...v1,orgId:"other",rate:v1.rate.kind==="timed"?{kind:"timed" as const,service:{...v1.rate.service,orgId:"other"}}:v1.rate};
  await appendApprovedVersion(d.query,"other",foreign);
  assert.equal((await loadLibraryVersions(d.query,"oro","2027-01-01")).length,1);
  await assert.rejects(appendApprovedVersion(d.query,"oro",foreign),/scope/);
  const v2={...v1,version:2,effectiveFrom:"2027-01-02",approvalRef:"fixture-v2",active:false,public:false};
  const outcomes=await Promise.allSettled([appendApprovedVersion(d.query,"oro",v2),appendApprovedVersion(d.query,"oro",v2)]);
  assert.equal(outcomes.filter(x=>x.status==="fulfilled").length,1);
  assert.equal(outcomes.filter(x=>x.status==="rejected").length,1);
  assert.equal(catalogueAsOf(await loadLibraryVersions(d.query,"oro","2027-01-01"),"oro","2027-01-01")[0]?.version,1);
  await assert.rejects(loadLibraryVersions(d.query,"oro","2027-01-02"),/unavailable or empty/);
  assert.equal(snapshot.totalIncGstCents,8800);
  await assert.rejects(d.query("UPDATE platform.service_catalogue SET service_name='bad' WHERE org_id='oro'"),/append-only/);
  await assert.rejects(d.query("DELETE FROM platform.service_catalogue WHERE org_id='oro'"),/append-only/);
  await assert.rejects(d.query("TRUNCATE platform.service_catalogue"),/append-only/);
  await assert.rejects(appendApprovedVersion(d.query,"oro",{...v1,version:4,effectiveFrom:"2027-01-03"}),/Invalid version/);
  assert.deepEqual(await d.query("SELECT count(*)::text AS n FROM platform.jobs"),before);
  await d.query("ALTER TABLE platform.service_catalogue DISABLE TRIGGER service_library_immutable");
  assert.equal(await serviceLibrarySchemaReady(d.query),false);
 }finally{await d.close();}
});

import { reviewLibraryPrice } from "../src/lib/platform/service-catalogue/library-review";
import { prepareCatalogueDocument,priorCatalogueDocuments } from "../src/lib/platform/service-catalogue/document-preflight";
import { reserveCatalogueDraft,registerVerifiedCatalogueDraft } from "../src/lib/platform/service-catalogue/document-reservation";

test("PG16 catalogue reservations serialize new drafts and preserve verified snapshot before copy",async()=>{
 const url=new URL(isolatedPgUrl());assert.ok(["127.0.0.1","localhost","[::1]"].includes(url.hostname));assert.equal(url.pathname,"/oro_a2_test");
 const d=await openIsolatedPg({migrations:["063_schema_migration_ledger.sql","046_notion_backup_outbox.sql","051_flourish_quotes.sql","071_a11_link_persistence.sql"]});
 try{
  await runQueryTransaction(d.query,async q=>{await q("SET LOCAL oro.service_library_isolated_approved='1'");await q(migration);});
  await d.query("SELECT platform.register_schema_migration($1,$2,'fixture','isolated test only')",[migrationName,computeMigrationChecksum(migration)]);
  const row={...initialServiceVersions.find(x=>x.serviceId==="emb-handy-general-labour")!,approvedBy:"fixture",approvalRef:"fixture-approval"};
  await appendApprovedVersion(d.query,"oro",row);
  const id="a".repeat(32);
  await d.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state,notion_created_at,address) VALUES($1,'emoro','Fixture','Quoting','has_contact','2026-12-01T00:00:00Z','Fictional property')",[id]);
  const identity={orgId:"oro",business:"emoro" as const,jobId:id,documentKind:"general_invoice" as const,asOf:"2027-01-01"};
  const selection={orgId:"oro",billingEntity:"emoro" as const,asOf:identity.asOf,attendances:[{attendanceId:"fixture",serviceIds:[row.serviceId],handymanMinutes:60}],items:[],custom:[]};
  const versions=(await loadLibraryVersions(d.query,"oro",identity.asOf)).map(({approvedBy,approvalRef,...r})=>r);
  const review=reviewLibraryPrice(identity,selection,versions);
  const plan=prepareCatalogueDocument({identity,selection,reviewHash:review.reviewHash,invoiceType:"general"},versions,await priorCatalogueDocuments(d.query,id));
  const outcomes=await Promise.allSettled([reserveCatalogueDraft(d.query,plan,0),reserveCatalogueDraft(d.query,plan,0)]);
  const success=outcomes.filter((x):x is PromiseFulfilledResult<Awaited<ReturnType<typeof reserveCatalogueDraft>>> =>x.status==="fulfilled");
  assert.equal(success.length,1);
  assert.equal(outcomes.filter(x=>x.status==="rejected").length,1);
  const reservation=success[0]!.value;
  const [reserved]=await d.query<{sections:Record<string,unknown>}>("SELECT sections FROM platform.billing_docs WHERE id=$1::uuid",[reservation.reservationId]);
  assert.ok(reserved?.sections.cataloguePricing);assert.equal(reserved?.sections.docId,undefined);
  await assert.rejects(registerVerifiedCatalogueDraft(d.query,{...plan,snapshot:{...plan.snapshot,totalIncGstCents:1}},reservation,"fixture-doc-id"));
  await registerVerifiedCatalogueDraft(d.query,plan,reservation,"fixture-doc-id");
  const [saved]=await d.query<{sections:Record<string,unknown>}>("SELECT sections FROM platform.billing_docs WHERE id=$1::uuid",[reservation.reservationId]);
  assert.equal(saved?.sections.amountInc,"88.00");
  assert.equal(saved?.sections.docId,"fixture-doc-id");
  await assert.rejects(registerVerifiedCatalogueDraft(d.query,plan,reservation,"fixture-other-doc"));
 }finally{await d.close();}
});
