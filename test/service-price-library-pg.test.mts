import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openIsolatedPg,isolatedPgUrl} from "./isolated-pg";
import {runQueryTransaction} from "@/lib/platform/invoices/query-transaction";
import {computeMigrationChecksum} from "@/lib/platform/migrations/ledger";
import {serviceLibrarySchemaReady} from "@/lib/platform/service-catalogue/library-runtime";
import {initialServiceVersions,catalogueAsOf,priceLibrarySelection} from "@/lib/platform/service-catalogue/library";
import {appendApprovedVersion,loadLibraryVersions,buildInitialInternalLibrarySeed} from "@/lib/platform/service-catalogue/library-store";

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

test("PG16 initial private seed atomically inserts one version for each of 36 services",async()=>{
 const d=await openIsolatedPg({migrations:["063_schema_migration_ledger.sql"]});
 try{
  await runQueryTransaction(d.query,async q=>{await q("SET LOCAL oro.service_library_isolated_approved='1'");await q(migration);});
  await d.query("SELECT platform.register_schema_migration($1,$2,'fixture','isolated test only')",[migrationName,computeMigrationChecksum(migration)]);
  const date="2027-01-04";
  const records=buildInitialInternalLibrarySeed(date,"Fixture owner","fixture-approved-manifest");
  await runQueryTransaction(d.query,async q=>{for(const row of records)await appendApprovedVersion(q,"oro",row);});
  const rows=await loadLibraryVersions(d.query,"oro",date);
  assert.deepEqual(rows.sort((a,b)=>a.serviceId.localeCompare(b.serviceId)),records);
  assert.equal(rows.length,36);
  assert.ok(rows.every(r=>r.version===1&&r.effectiveFrom===date&&!r.public));
  const seedInput={orgId:"oro",billingEntity:"emoro" as const,asOf:date,attendances:[{attendanceId:"fixture",serviceIds:["emb-handy-general-labour"],handymanMinutes:30}],items:[],custom:[]};
  assert.equal(priceLibrarySelection(seedInput,rows).totalIncGstCents,12000);
  assert.equal(priceLibrarySelection({...seedInput,attendances:[{attendanceId:"fixture",serviceIds:["emb-handy-general-labour","emp-plumb-general-first-hour"],handymanMinutes:30,plumbingMinutes:30}]},rows).totalIncGstCents,19400);
  await assert.rejects(loadLibraryVersions(d.query,"oro","2027-01-03"),/unavailable or empty/);
  await assert.rejects(runQueryTransaction(d.query,async q=>{for(const row of records)await appendApprovedVersion(q,"oro",row);}),/Invalid version/);
  assert.equal((await loadLibraryVersions(d.query,"oro",date)).length,36);
 }finally{await d.close();}
});

import { reviewLibraryPrice } from "../src/lib/platform/service-catalogue/library-review";
import { prepareCatalogueDocument,priorCatalogueDocuments } from "../src/lib/platform/service-catalogue/document-preflight";
import {createHash} from "node:crypto";
import {readCatalogueReceiptProof,persistCatalogueReceipt} from "../src/lib/platform/invoices/catalogue-delivery-proof";
import {claimOfficialCatalogueInvoicePdf,registerOfficialCatalogueInvoicePdf} from "../src/lib/platform/invoices/catalogue-pdf-retention";
import { reserveCatalogueDraft,registerVerifiedCatalogueDraft } from "../src/lib/platform/service-catalogue/document-reservation";

test("PG16 catalogue reservations serialize new drafts and preserve verified snapshot before copy",async()=>{
 const url=new URL(isolatedPgUrl());assert.ok(["127.0.0.1","localhost","[::1]"].includes(url.hostname));assert.equal(url.pathname,"/oro_a2_test");
 const d=await openIsolatedPg({migrations:["056_email_outbox_invoice_lifecycle.sql","063_schema_migration_ledger.sql","064_invoice_lifecycle_backfill_audit.sql","066_invoice_lifecycle_atomic_write.sql","046_notion_backup_outbox.sql","051_flourish_quotes.sql","071_a11_link_persistence.sql"]});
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
  const [invoice]=await d.query<Record<string,unknown>>("SELECT notion_id,job_id,business,status,amount_ex_gst::text,document_status,delivery_status,payment_status,reminder_send FROM platform.invoices WHERE invoice_number=$1",[reservation.number]);
  assert.deepEqual(invoice,{notion_id:reservation.reservationId,job_id:id,business:"emoro",status:"Draft",amount_ex_gst:"80.00",document_status:"draft",delivery_status:"not_sent",payment_status:"unpaid",reminder_send:false});
  assert.deepEqual(await d.query("SELECT label,external_id FROM platform.documents WHERE parent_kind='invoice' AND parent_id=$1",[reservation.reservationId]),[{label:"general_doc",external_id:"fixture-doc-id"}]);
  assert.deepEqual(await d.query("SELECT status FROM platform.jobs WHERE notion_id=$1",[id]),[{status:"Quoting"}]);
  await assert.rejects(registerVerifiedCatalogueDraft(d.query,plan,reservation,"fixture-other-doc"));
  const bytes=new TextEncoder().encode("%PDF-fixture");
  const proof={docId:"fixture-doc-id",sourceRevision:"fixture-rev",sourceSha256:"a".repeat(64),pdfSha256:createHash("sha256").update(bytes).digest("hex"),reviewHash:plan.reviewHash,bytes};
  const req={business:"emoro" as const,jobId:id,number:reservation.number,proof};
  await assert.rejects(claimOfficialCatalogueInvoicePdf(d.query,{...req,business:"emporo"}),/identity/);
  const claim=await claimOfficialCatalogueInvoicePdf(d.query,req);
  await assert.rejects(claimOfficialCatalogueInvoicePdf(d.query,req),/already attempted/);
  const {bytes:unused,...metadata}=proof;
  const retained={...metadata,pdfId:"fixture-pdf-id",pdfUrl:"https://drive.google.com/file/d/fixture-pdf-id/view",fileName:reservation.number+" fixture.pdf"};
  await assert.rejects(registerOfficialCatalogueInvoicePdf(d.query,{...req,claimId:claim,proof:{...retained,pdfSha256:"c".repeat(64)}}),/exact draft/);
  await registerOfficialCatalogueInvoicePdf(d.query,{...req,claimId:claim,proof:retained});
  assert.deepEqual(await d.query("SELECT label,external_id FROM platform.documents WHERE parent_kind='invoice' AND parent_id=$1 ORDER BY label",[reservation.reservationId]),[{label:"final_pdf",external_id:"fixture-pdf-id"},{label:"general_doc",external_id:"fixture-doc-id"}]);
  assert.deepEqual(await d.query("SELECT status FROM platform.invoices WHERE notion_id=$1",[reservation.reservationId]),[{status:"Draft"}]);
  await assert.rejects(registerOfficialCatalogueInvoicePdf(d.query,{...req,claimId:claim,proof:retained}),/identity|pointer changed/);
  const receiptProof=await readCatalogueReceiptProof(d.query,req);assert.ok(receiptProof);assert.equal(receiptProof.pdfSha256,retained.pdfSha256);
  const receipt={messageId:"fixture-accepted-id",subject:"Fictional invoice",reportAttachmentReview:{reviewHash:"f".repeat(64),storeKey:"fixture",reportNumber:"fixture-report",taxSha256:retained.pdfSha256,reportSha256:"d".repeat(64),reportFilename:"report.pdf"}};
  await assert.rejects(persistCatalogueReceipt(d.query,req,receiptProof,{...receipt,messageId:""}),/receipt/);
  await persistCatalogueReceipt(d.query,req,receiptProof,receipt);
  assert.deepEqual(await d.query("SELECT status,delivery_status,reminder_send FROM platform.invoices WHERE notion_id=$1",[reservation.reservationId]),[{status:"Sent",delivery_status:"sent",reminder_send:false}]);
  assert.equal((await d.query("SELECT id FROM platform.billing_events WHERE doc_id=$1::uuid AND action='sent'",[reservation.reservationId])).length,1);
  await assert.rejects(persistCatalogueReceipt(d.query,req,receiptProof,receipt),/eligible/);
  const quoteJob="b".repeat(32);
  await d.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state,notion_created_at,address) VALUES($1,'emoro','Fixture quote','Quoting','has_contact','2026-12-01T00:00:00Z','Fictional property 2')",[quoteJob]);
  const quoteIdentity={...identity,jobId:quoteJob,documentKind:"quote" as const};
  const quoteReview=reviewLibraryPrice(quoteIdentity,selection,versions);
  const quote=prepareCatalogueDocument({identity:quoteIdentity,selection,reviewHash:quoteReview.reviewHash,quotePricing:"one"},versions,await priorCatalogueDocuments(d.query,quoteJob));
  const qr=await reserveCatalogueDraft(d.query,quote,0);
  await assert.rejects(registerVerifiedCatalogueDraft(d.query,quote,qr,"fixture-quote-doc"),/source quote proof/);
  await registerVerifiedCatalogueDraft(d.query,quote,qr,"fixture-quote-doc",undefined,{sourceSha256:"a".repeat(64),sourceRevision:"fixture-revision"});
  assert.deepEqual(await d.query("SELECT notion_id,job_id,quote_number,status,quoted_amount_ex_gst::text FROM platform.quotes WHERE notion_id=$1",[qr.reservationId]),[{notion_id:qr.reservationId,job_id:quoteJob,quote_number:qr.number,status:"Draft",quoted_amount_ex_gst:"80.00"}]);
  assert.deepEqual(await d.query("SELECT label,external_id FROM platform.documents WHERE parent_kind='quote' AND parent_id=$1",[qr.reservationId]),[{label:"quote_doc",external_id:"fixture-quote-doc"}]);
 }finally{await d.close();}
});
