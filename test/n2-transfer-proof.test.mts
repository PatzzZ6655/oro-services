import assert from "node:assert/strict";
import test from "node:test";
import {prepareN2Transfer,assertN2TransferUnchanged,n2RequiredDependencies,type TransferEvidence} from "@/lib/platform/cutover/n2-transfer-proof";
const id=(n:number)=>n.toString(16).padStart(32,"0"),h=(n:number)=>n.toString(16).padStart(64,"0");
const now="2026-12-30T01:10:00Z";
function fixture():TransferEvidence{return {source:{business:"emporo",jobId:id(1),quoteId:id(2),jobPropertyId:id(3),quotePropertyId:id(3),customerId:id(4),contactId:id(5),contactRole:"tenant",jobStatus:"In Progress (Waiting)",quoteStatus:"Quote Pending Approve"},current:{jobId:id(1),quoteId:id(2),business:"emoro",quoteBusiness:"emoro",propertyId:id(3),propertyBrand:"emporo",quotePropertyId:id(6),quotePropertyBrand:"emoro",customerId:id(7),customerBrand:"emoro",quoteCustomerId:id(7),quoteCustomerBrand:"emoro",contacts:[{id:id(7),business:"emoro",role:"customer"}],jobStatus:"In Progress (Waiting)",quoteStatus:"Quote Pending Approve",quoteNumber:"EMP_Q_TEST",quoteAmount:null,selectedOption:null,calendarId:"historic-evt",documents:[{id:"d",business:"emporo",label:"quote_doc",pointerHash:h(1)},{id:"p",business:"emporo",label:"quote_pdf",pointerHash:h(2)},{id:"u",business:"emporo",label:"quote_url",pointerHash:h(3)}],jobRowHash:h(4),quoteRowHash:h(5),dependencyDigest:h(6),dependencies:{...Object.fromEntries(n2RequiredDependencies.map(k=>[k,0])),quotes:1,job_contacts:1,invoices:0,warranties:0,job_visits:0,billing_docs:0,quote_links:0,booking_cards:0,email_outbox:0,job_tenants:0,job_step_log:0,notion_backup_outbox:0,missed_step_alerts:5,status_edits:1,visit_alerts:1}},verifiedContacts:{customerId:id(4),customerBusiness:"emporo",customerRole:"customer",contactId:id(5),contactBusiness:"emporo",contactRole:"tenant",customerLinkedJobIds:[id(1),id(9)],contactLinkedJobIds:[id(1),id(9)],customerExists:false,contactExists:false,sourceSnapshotHash:h(7)},pdf:{brand:"emporo",sha256:h(8),numberMatches:true},calendar:{id:"historic-evt",actualBrand:"emoro",confirmed:true,start:"2026-11-20T09:00:00+11:00",end:"2026-11-20T10:00:00+11:00",attendees:0,sourceId:"historic-evt",targetId:"historic-evt"},observedAt:"2026-12-30T01:05:00Z"};}
test("N2 transfer proof repairs both job and quote relationships and preserves historical records",()=>{const f=fixture(),x=prepareN2Transfer(f,now);assert.equal(x.plan.jobChanges.customerId,id(4));assert.equal(x.plan.quoteChanges.propertyId,id(3));assert.equal(x.plan.quoteChanges.customerId,id(4));assert.equal(x.plan.preserve.oldCustomerId,id(7));assert.equal(x.plan.preserve.quoteAmount,null);assert.equal(x.plan.preserve.calendarId,"historic-evt");assert.equal(x.plan.preserve.historicalCalendarBrand,"emoro");assert.equal(x.plan.preserve.historicalDependencies.missed_step_alerts,5);assert.equal(x.requiresIndependentApproval,true);assert.equal(assertN2TransferUnchanged(x.digest,f,now).digest,x.digest);});
test("N2 proof handles transfer with no historical event and preserves non-null pricing unchanged",()=>{const f=fixture();f.current.calendarId=null;f.calendar=null;f.current.quoteAmount="12000.00";const x=prepareN2Transfer(f,now);assert.equal(x.plan.preserve.quoteAmount,"12000.00");assert.equal(x.plan.preserve.calendarId,null)});
const cases:[string,(f:TransferEvidence)=>void,RegExp][]=[
["source property differs",f=>{f.source.quotePropertyId=id(8)},/property_or_identity/],
["target wrong brand",f=>{f.current.quoteBusiness="emporo"},/brand_mismatch/],
["source contact role unverified",f=>{f.source.contactRole=null;f.verifiedContacts.contactRole=null},/contact_role/],
["contact ID already exists",f=>{f.verifiedContacts.contactExists=true},/collision/],
["unlinked contact",f=>{f.verifiedContacts.contactLinkedJobIds=[]},/source_contact/],
["unexpected current contacts",f=>{f.current.contacts.push({id:id(8),business:"emoro",role:"tenant"})},/contact_graph/],
["quote number wrong",f=>{f.current.quoteNumber="EMB_Q_TEST"},/quote_status_or_document/],
["wrong document brand",f=>{f.current.documents[0]!.business="emoro"},/document_pointer/],
["missing documents",f=>{f.current.documents.pop()},/document_pointer/],
["invoice present",f=>{f.current.dependencies.invoices=1},/unexpected_dependency:invoices/],
["unrecognized zero relation",f=>{f.current.dependencies.new_relation=0},/unexpected_dependency:new_relation/],
["unrecognized nonzero relation",f=>{f.current.dependencies.new_relation=1},/unexpected_dependency:new_relation/],
["incomplete dependency inventory",f=>{delete f.current.dependencies.email_outbox},/incomplete_dependency/],
["future calendar",f=>{f.calendar!.end="2027-01-01T10:00:00Z"},/historical_reference/],
["calendar attendees",f=>{f.calendar!.attendees=1},/historical_reference/],
["calendar id changed",f=>{f.calendar!.targetId="new-event"},/historical_reference/],
["stale snapshot",f=>{f.observedAt="2026-12-30T00:40:00Z"},/stale_snapshot/],
];for(const [label,mutate,error] of cases)test(`N2 evidence hold: ${label}`,()=>{const f=fixture();mutate(f);assert.throws(()=>prepareN2Transfer(f,now),error)});
test("N2 approval digest rejects changed protected pricing/alert fingerprints",()=>{const f=fixture(),x=prepareN2Transfer(f,now);f.current.quoteRowHash=h(99);assert.throws(()=>assertN2TransferUnchanged(x.digest,f,now),/evidence_changed/);});
