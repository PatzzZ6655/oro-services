/** N2-A offline evidence planner. This has no DB or network access, and is not
 * wired into a production route. An approved, fresh snapshot must precede a
 * separate transaction implementation. Never treat the digest as authorization. */
import {createHash} from "node:crypto";

export type Brand = "emoro" | "emporo";
export type HistoricalCalendar = {id:string; actualBrand:Brand; confirmed:boolean; start:string; end:string; attendees:number; sourceId:string; targetId:string};
export type SourceRelations = {business:Brand; jobId:string; quoteId:string; jobPropertyId:string; quotePropertyId:string; customerId:string; contactId:string; contactRole:"tenant"|"owner"|"neighbour"|"other"|null; jobStatus:string; quoteStatus:string};
export type DocumentPointer = {id:string; business:Brand; label:"quote_doc"|"quote_pdf"|"quote_url"; pointerHash:string};
export type TransferEvidence = {
 source:SourceRelations;
 current:{jobId:string; quoteId:string; business:Brand; quoteBusiness:Brand; propertyId:string; propertyBrand:Brand; quotePropertyId:string; quotePropertyBrand:Brand; customerId:string; customerBrand:Brand; quoteCustomerId:string; quoteCustomerBrand:Brand; contacts:{id:string;role:string;business:Brand}[]; jobStatus:string; quoteStatus:string; quoteNumber:string; quoteAmount:string|null; selectedOption:string|null; calendarId:string|null; documents:DocumentPointer[]; jobRowHash:string; quoteRowHash:string; dependencies:Record<string,number>; dependencyDigest:string};
 verifiedContacts:{customerId:string;customerBusiness:Brand;customerRole:"customer";contactId:string;contactBusiness:Brand;contactRole:SourceRelations["contactRole"];customerLinkedJobIds:string[];contactLinkedJobIds:string[];customerExists:boolean;contactExists:boolean;sourceSnapshotHash:string};
 pdf:{brand:Brand; sha256:string; numberMatches:boolean};
 calendar:HistoricalCalendar|null;
 observedAt:string;
};
const id=(s:string)=>{const raw=s.toLowerCase();if(!/^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.test(raw))throw new Error("N2 transfer hold: invalid_identity");return raw.replace(/-/g,"");};
const same=(a:string,b:string)=>id(a)===id(b);
const sha=(x:string)=>/^[0-9a-f]{64}$/.test(x);
const hold=(k:string):never=>{throw new Error("N2 transfer hold: "+k)};
const finiteDate=(x:string)=>{const t=Date.parse(x);return Number.isFinite(t)?t:hold("invalid_date")};
const stable=(v:unknown):string=>v===null||typeof v!=="object"?JSON.stringify(v):Array.isArray(v)?"["+v.map(stable).join(",")+"]":"{"+Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>JSON.stringify(k)+":"+stable(v)).join(",")+"}";
const digest=(v:unknown)=>createHash("sha256").update(stable(v)).digest("hex");
// All other live relations in the target's dependency inventory must be zero.
// Historical notification/audit records are preserved byte-for-byte, not retagged.
const allowed:Record<string,number>={quotes:1,job_contacts:1,missed_step_alerts:Number.MAX_SAFE_INTEGER,status_edits:Number.MAX_SAFE_INTEGER,visit_alerts:Number.MAX_SAFE_INTEGER};
// Complete known job_id inventory plus source-specific outbox/child relations.
// New schema tables must be added to the reviewed reader before write admission.
export const n2RequiredDependencies = ["quotes","job_contacts","invoices","warranties","job_visits","billing_docs","quote_links","booking_cards","email_outbox","job_tenants","job_step_log","notion_backup_outbox","billing_agency_jobs","completion_emails","contact_mutes","departures","feedback","flourish_quotes","intro_bounces","intro_emails","invoice_gmail_session_fixture","invoice_versions","job_edits","job_files","leaves","missed_step_alerts","missed_step_dismissals","pm_review_emails","status_edits","telegram_callbacks","tenant_chases","today_diffs","visit_alerts","vouchers","workbench_review_items","quote_acceptance_audit","quote_formal_pdfs","quote_otp_challenges","booking_reschedule_requests","parent_jobs","workbench_evidence_events","workbench_calendar_events","workbench_a12_state","workbench_slack_parity","billing_lines","billing_events","invoice_published_pdf","invoice_send_approval","invoice_send_family_barrier","invoice_gmail_send_attempt_ledger","invoice_gmail_void_audit","email_send_attempt_ledger","email_send_revision_auth","invoice_lifecycle_backfill_audit","invoice_lifecycle_review","other_documents","invoice_supersessions"] as const;
export function prepareN2Transfer(input:TransferEvidence, now:string){
 const s=input.source,c=input.current,v=input.verifiedContacts;const at=finiteDate(input.observedAt),time=finiteDate(now);
 if(at>time||time-at>15*60*1000)hold("stale_snapshot");
 if(s.business!=="emporo"||c.business!=="emoro"||c.quoteBusiness!=="emoro"||v.customerBusiness!=="emporo"||v.contactBusiness!=="emporo"||input.pdf.brand!=="emporo")hold("brand_mismatch");
 if(!same(s.jobId,c.jobId)||!same(s.quoteId,c.quoteId)||!same(s.jobPropertyId,s.quotePropertyId)||!same(s.jobPropertyId,c.propertyId)||c.propertyBrand!=="emporo"||c.quotePropertyBrand!=="emoro"||same(c.quotePropertyId,c.propertyId))hold("property_or_identity_mismatch");
 if(!same(s.customerId,v.customerId)||!same(s.contactId,v.contactId)||same(s.customerId,s.contactId)||same(s.customerId,c.customerId)||c.customerBrand!=="emoro"||c.quoteCustomerBrand!=="emoro"||!same(c.customerId,c.quoteCustomerId))hold("customer_mismatch");
 if(v.customerExists||v.contactExists||v.customerRole!=="customer"||!s.contactRole||v.contactRole!==s.contactRole)hold("contact_role_or_collision");
 if(!v.customerLinkedJobIds.some(x=>same(x,s.jobId))||!v.contactLinkedJobIds.some(x=>same(x,s.jobId)))hold("unverified_source_contact_relation");
 if(c.contacts.length!==1||!same(c.contacts[0]!.id,c.customerId)||c.contacts[0]!.role!=="customer"||c.contacts[0]!.business!=="emoro")hold("unexpected_contact_graph");
 if(c.jobStatus!==s.jobStatus||c.quoteStatus!==s.quoteStatus||!c.quoteNumber.startsWith("EMP_Q_")||!input.pdf.numberMatches||!sha(input.pdf.sha256))hold("quote_status_or_document_mismatch");
 if(!sha(c.jobRowHash)||!sha(c.quoteRowHash)||!sha(c.dependencyDigest)||!sha(v.sourceSnapshotHash))hold("missing_snapshot_hash");
 if(c.documents.length!==3||new Set(c.documents.map(d=>d.label)).size!==3||new Set(c.documents.map(d=>d.id)).size!==3||c.documents.some(d=>d.business!=="emporo"||!sha(d.pointerHash)))hold("document_pointer_conflict");
 if(n2RequiredDependencies.some(k=>!Object.prototype.hasOwnProperty.call(c.dependencies,k)))hold("incomplete_dependency_inventory");
 for(const [k,n] of Object.entries(c.dependencies)){if(!n2RequiredDependencies.some(x=>x===k)||!Number.isSafeInteger(n)||n<0||n>(allowed[k]??0))hold("unexpected_dependency:"+k)}
 if(c.dependencies.quotes!==1||c.dependencies.job_contacts!==1)hold("incomplete_target_graph");
 const e=input.calendar;
 if(c.calendarId){if(!e||e.id!==c.calendarId||e.sourceId!==e.id||e.targetId!==e.id||!e.confirmed||e.actualBrand!=="emoro"||e.attendees!==0||finiteDate(e.end)>time||finiteDate(e.start)>=finiteDate(e.end))hold("calendar_historical_reference_unverified");}
 else if(e)hold("unexpected_calendar");
 // No amounts, document bytes, original customer, historical calendar, or alerts
 // are written by this plan. Do not create cross-brand calendar copies.
 const plan={jobId:id(c.jobId),quoteId:id(c.quoteId),oldBusiness:"emoro" as const,newBusiness:"emporo" as const,jobChanges:{business:"emporo" as const,customerId:id(s.customerId)},quoteChanges:{business:"emporo" as const,propertyId:id(s.jobPropertyId),customerId:id(s.customerId)},relationChanges:{detachCustomerId:id(c.customerId),attachCustomerId:id(s.customerId),attachContactId:id(s.contactId),contactRole:s.contactRole},preserve:{quoteNumber:c.quoteNumber,quoteAmount:c.quoteAmount,selectedOption:c.selectedOption,jobStatus:c.jobStatus,quoteStatus:c.quoteStatus,calendarId:c.calendarId,calendarOngoing:false,historicalCalendarBrand:e?.actualBrand??null,documents:c.documents,oldCustomerId:id(c.customerId),historicalDependencies:Object.fromEntries(Object.entries(c.dependencies).filter(([k])=>k!=="quotes"&&k!=="job_contacts"))},proof:{observedAt:input.observedAt,jobRowHash:c.jobRowHash,quoteRowHash:c.quoteRowHash,dependencyDigest:c.dependencyDigest,sourceSnapshotHash:v.sourceSnapshotHash,pdfSha256:input.pdf.sha256}};
 return {plan,digest:digest(plan),requiresIndependentApproval:true as const};
}
/** Verify exact repeat observation before a future write; never auto-approve. */
export function assertN2TransferUnchanged(approvedDigest:string, input:TransferEvidence, now:string){const view=prepareN2Transfer(input,now);if(!sha(approvedDigest)||approvedDigest!==view.digest)hold("evidence_changed");return view;}
