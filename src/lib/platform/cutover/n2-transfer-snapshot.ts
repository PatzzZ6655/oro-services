import "server-only";
import {createHash} from "node:crypto";
import type {Query} from "@/lib/jobs/queries";
import {runQueryTransaction} from "@/lib/platform/invoices/query-transaction";
import {n2PreviewQuery} from "./n2-preview-query";
import {n2FormalSchemaReady,n2WorkingIdentity,n2LoopbackIdentity,readN2DatabaseIdentity} from "./n2-formal-schema";
import {n2RequiredDependencies} from "./n2-transfer-proof";
const hash=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const h=(col:string)=>`encode(sha256(convert_to(to_jsonb(${col})::text,'UTF8')),'hex')`;
const reject=(r:string):never=>{throw Error("N2 snapshot hold: "+r)};
const canonical=(v:string)=>{const c=v.replace(/-/g,"").toLowerCase();if(!/^[0-9a-f]{32}$/.test(c))reject("invalid_identity");return c};
const norm=(column:string)=>`lower(replace(${column}::text,'-',''))`;
const references=(column:string)=>`(${norm(column)} IN ($1,$2) OR upper(${column}::text)=upper($3))`;
// Deliberately conservative: even a reference buried in persisted JSON makes the
// transfer ineligible, instead of assuming cached workbench state is harmless.
const jsonRef=(column:string)=>`(strpos(${norm(column)},$1)>0 OR strpos(${norm(column)},$2)>0 OR strpos(upper(${column}::text),upper($3))>0)`;
const quoteLink=(a:string)=>`${norm(a+'.job_id')}=$1 OR ${references(a+'.quote_id')} OR ${jsonRef(a+'.snapshot_json')}`;
const quoteDocIds=`SELECT d.external_id FROM platform.documents d WHERE d.parent_kind='quote' AND ${norm('d.parent_id')}=$2 AND COALESCE(d.external_id,'')<>''`;
const bill=(a:string)=>`${norm(a+'.job_id')}=$1 OR ${references(a+'.number')} OR ${references(a+'.number_base')} OR ${jsonRef(a+'.sections')} OR ${a}.gdoc_id IN (${quoteDocIds}) OR ${a}.pdf_id IN (${quoteDocIds})`;
const invIds=`SELECT ${norm('i.notion_id')} FROM platform.invoices i WHERE ${norm('i.job_id')}=$1`;
const invoice=(column:string)=>`(${references(column)} OR ${norm(column)} IN (${invIds}))`;
const invNum=(column:string)=>`(${references(column)} OR ${column} IN (SELECT i.invoice_number FROM platform.invoices i WHERE ${norm('i.job_id')}=$1))`;
const outbox=(a:string)=>`${norm(a+'.job_id')}=$1 OR ${invoice(a+'.invoice_id')} OR ${jsonRef(a+'.payload')}`;
const outboxIds=`SELECT o.id FROM platform.email_outbox o WHERE ${outbox('o')}`;
const families=`SELECT b.family_key FROM platform.invoice_send_family_barrier b WHERE ${invoice('b.invoice_id')} OR ${invoice('b.root_invoice_id')} OR ${invNum('b.invoice_number')} OR b.outbox_id IN (${outboxIds})`;
const logicalKeys=`SELECT o.logical_send_key FROM platform.email_outbox o WHERE (${outbox('o')}) AND o.logical_send_key<>''`;
const cond=(k:string):{table:string;where:string}=>{
 if(k==="parent_jobs")return {table:"jobs",where:`${norm('t.parent_job_id')}=$1`};
 if(k==="notion_backup_outbox")return {table:k,where:`${invoice('t.notion_id')} OR ${jsonRef('t.payload')}`};
 if(k==="quote_links")return {table:k,where:quoteLink('t')};
 if(["quote_acceptance_audit","quote_formal_pdfs","quote_otp_challenges"].includes(k))return {table:k,where:`t.quote_link_id IN (SELECT l.id FROM platform.quote_links l WHERE ${quoteLink('l')})`};
 if(k==="booking_reschedule_requests")return {table:k,where:`t.booking_card_id IN (SELECT b.id FROM platform.booking_cards b WHERE ${norm('b.job_id')}=$1)`};
 if(k==="vouchers")return {table:k,where:`${norm('t.job_id')}=$1 OR ${norm('t.redeemed_job_id')}=$1`};
 if(k==="flourish_quotes")return {table:k,where:`${norm('t.job_id')}=$1 OR ${references('t.quote_number')} OR t.doc_id IN (${quoteDocIds})`};
 if(k==="billing_docs")return {table:k,where:bill('t')};
 if(k==="billing_lines"||k==="billing_events")return {table:k,where:`t.doc_id IN (SELECT b.id FROM platform.billing_docs b WHERE ${bill('b')})`+(k==="billing_events"?` OR ${jsonRef('t.detail')}`:"")};
 if(k==="workbench_evidence_events")return {table:k,where:`${norm('t.matched_job_id')}=$1 OR ${jsonRef('t.payload_json')}`};
 if(k==="workbench_calendar_events")return {table:k,where:`${jsonRef('t.payload_json')} OR t.event_id IN (SELECT j.google_calendar_event_id FROM platform.jobs j WHERE ${norm('j.notion_id')}=$1 AND COALESCE(j.google_calendar_event_id,'')<>'')`};
 if(k==="workbench_review_items")return {table:k,where:`${norm('t.job_id')}=$1 OR ${jsonRef('t.payload_json')}`};
 if(k==="workbench_a12_state")return {table:k,where:['jobs_json','activity_json','health_json'].map(col=>jsonRef('t.'+col)).join(' OR ')};
 if(k==="workbench_slack_parity")return {table:k,where:jsonRef('t.result_json')};
 if(k==="email_outbox")return {table:k,where:outbox('t')};
 if(k==="invoice_versions")return {table:k,where:`${norm('t.job_id')}=$1 OR ${invNum('t.number')}`};
 if(k==="invoice_gmail_session_fixture")return {table:k,where:`${norm('t.job_id')}=$1 OR ${invoice('t.notion_id')} OR ${invNum('t.invoice_number')}`};
 if(k==="invoice_published_pdf")return {table:k,where:`${invoice('t.invoice_id')} OR ${invNum('t.invoice_number')}`};
 if(k==="invoice_send_approval")return {table:k,where:`${invoice('t.invoice_id')} OR ${invoice('t.root_invoice_id')} OR ${invoice('t.notion_id')} OR ${invNum('t.invoice_number')} OR t.family_key IN (${families})`};
 if(k==="invoice_send_family_barrier")return {table:k,where:`${invoice('t.invoice_id')} OR ${invoice('t.root_invoice_id')} OR ${invNum('t.invoice_number')} OR t.outbox_id IN (${outboxIds})`};
 if(k==="invoice_gmail_send_attempt_ledger"||k==="invoice_gmail_void_audit")return {table:k,where:`t.outbox_id IN (${outboxIds}) OR t.family_key IN (${families})`+(k==="invoice_gmail_void_audit"?` OR ${invNum('t.invoice_number')}`:"")};
 if(k==="email_send_attempt_ledger"||k==="email_send_revision_auth")return {table:k,where:`t.${k==="email_send_attempt_ledger"?"outbox_id":"consumed_by_outbox_id"} IN (${outboxIds}) OR t.logical_send_key IN (${logicalKeys})`};
 if(k==="invoice_lifecycle_backfill_audit"||k==="invoice_lifecycle_review")return {table:k,where:invoice('t.notion_id')};
 if(k==="invoice_supersessions")return {table:"invoices",where:invoice('t.superseded_by_invoice_id')};
 if(k==="other_documents")return {table:"documents",where:`(${invoice('t.parent_id')}) AND NOT (t.parent_kind='quote' AND ${norm('t.parent_id')}=$2)`};
 return {table:k,where:`${norm('t.job_id')}=$1`};
};
export const n2FormalTransferTables=()=>[...new Set([
 "jobs","quotes","properties","contacts","documents",
 ...n2RequiredDependencies.map(k=>cond(k).table),
 "job_source_authority","job_source_alias","job_source_authority_audit","job_calendar_historical_holds","job_source_automation_holds"
])].sort();
// The review catalog covers explicit identity fields (including the previously
// overlooked aliases), not every arbitrary JSON string in the application.
// New tables/columns with these signatures must be reviewed before admission.
const knownColumns:Record<string,string[]> = {
  jobs:["parent_job_id"], vouchers:["job_id","redeemed_job_id"],
  quote_links:["job_id","quote_id"], quote_acceptance_audit:["quote_link_id"],
  quote_formal_pdfs:["quote_link_id"], quote_otp_challenges:["quote_link_id"],
  booking_reschedule_requests:["booking_card_id"],workbench_evidence_events:["matched_job_id"],
  documents:["parent_id"],billing_lines:["doc_id"],billing_events:["doc_id"],flourish_quotes:["job_id","doc_id"],
  email_outbox:["job_id","invoice_id","logical_send_key"], invoice_published_pdf:["invoice_id"],
  invoice_send_approval:["invoice_id","root_invoice_id","family_key"],invoice_send_family_barrier:["invoice_id","root_invoice_id","outbox_id","family_key"],
  invoices:["job_id","superseded_by_invoice_id"],invoice_gmail_send_attempt_ledger:["outbox_id","family_key"],
  invoice_gmail_void_audit:["outbox_id","family_key"],email_send_attempt_ledger:["outbox_id","logical_send_key"],email_send_revision_auth:["consumed_by_outbox_id","logical_send_key"],
};
const formalRegistryColumns:Record<string,string[]>={job_source_authority:["job_id"],job_source_alias:["job_id","alias_id"],job_source_authority_audit:["job_id"],job_calendar_historical_holds:["job_id"],job_source_automation_holds:["job_id","source_job_id"]};
const identityColumns=["job_id","parent_job_id","redeemed_job_id","matched_job_id","quote_id","quote_link_id","booking_card_id","invoice_id","root_invoice_id","superseded_by_invoice_id","outbox_id","consumed_by_outbox_id","doc_id","parent_id","family_key","logical_send_key","alias_id","source_job_id"];
async function reviewedCatalog(q:Query,formal:boolean){
 const rows=await q<{table_name:string;column_name:string}>(`SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='platform' AND column_name=ANY($1::text[]) ORDER BY table_name,column_name`,[identityColumns]);
 for(const r of rows){const allowed=(formal?formalRegistryColumns[r.table_name]:undefined)??knownColumns[r.table_name]??(n2RequiredDependencies.some(k=>k===r.table_name)?["job_id"]:[]);if(!allowed.includes(r.column_name))reject("unreviewed_identity_relation:"+r.table_name+"."+r.column_name)}
 return hash(rows);
}
export async function readN2TransferSnapshot(q:Query,jobId:string,quoteId:string,formal=false){
 const job=canonical(jobId),quote=canonical(quoteId);
 const catalog=await reviewedCatalog(q,formal);
 const js=await q<{data:Record<string,unknown>;digest:string}>(`SELECT to_jsonb(j) data,${h('j')} digest FROM platform.jobs j WHERE ${norm('j.notion_id')}=$1`,[job]);
 const ps=await q<{data:Record<string,unknown>;digest:string}>(`SELECT to_jsonb(p) data,${h('p')} digest FROM platform.quotes p WHERE ${norm('p.notion_id')}=$1`,[quote]);
 if(js.length!==1||ps.length!==1)reject("missing_or_ambiguous_target");const j=js[0]!,p=ps[0]!;
 const number=p.data.quote_number;if(typeof number!=="string"||!number.trim())reject("missing_quote_number");
 const deps:Record<string,{n:number;digest:string}>={};
 for(const k of n2RequiredDependencies){
  const a=cond(k);
  // Three typed parameters even for predicates using only one, so links by
  // historical quote number and normalized IDs use the same immutable snapshot.
  const [x]=await q<{n:number;digest:string}>(`SELECT count(*)::int n,encode(sha256(convert_to(COALESCE(string_agg(${h('t')},'' ORDER BY ${h('t')}),''),'UTF8')),'hex') digest FROM platform.${a.table} t CROSS JOIN (SELECT $1::text,$2::text,$3::text) bound WHERE ${a.where}`,[job,quote,number]);
  if(!x)reject("missing_dependency");deps[k]=x!;
 }
 const docs=await q<{id:string;business:string;label:string;pointerHash:string}>(`SELECT d.id,d.business,d.label,${h('d')} "pointerHash" FROM platform.documents d WHERE parent_kind='quote' AND ${norm('parent_id')}=$1 ORDER BY id`,[quote]);
 const registry:Record<string,{n:number;digest:string}>={};
 if(formal){
   const rules:Record<string,string>={
     job_source_authority:"t.job_id IN ($1,$2)",
     job_source_alias:"t.job_id IN ($1,$2) OR t.alias_id IN ($1,$2)",
     job_source_authority_audit:"t.job_id IN ($1,$2)",
     job_calendar_historical_holds:`t.job_id IN ($1,$2) OR t.event_id IN (SELECT j.google_calendar_event_id FROM platform.jobs j WHERE ${norm('j.notion_id')}=$1 AND COALESCE(j.google_calendar_event_id,'')<>'')`,
     job_source_automation_holds:"t.job_id IN ($1,$2) OR t.source_job_id IN ($1,$2)"
   };
   for(const [table,where] of Object.entries(rules)){
     const [r]=await q<{n:number;digest:string}>(`SELECT count(*)::int n,encode(sha256(convert_to(COALESCE(string_agg(${h('t')},'' ORDER BY ${h('t')}),''),'UTF8')),'hex') digest FROM platform.${table} t WHERE ${where}`,[job,quote]);
     if(!r)reject("missing_registry_dependency");
     registry[table]=r!;
   }
 }
 return {job:j,quote:p,deps,registry,dependencyDigest:hash(formal?{catalog,deps,registry}:{catalog,deps}),docs};
}
/** Formal preflight only. A connection-bound repeatable read preserves a
 * coherent approval snapshot; SELECT projection never updates source data.
 * A second observation must be made in the separately approved executor. */
export async function readN2FormalTransferPreflight(query:Query,jobId:string,quoteId:string,mode:"working"|"fixture-rehearsal"){
 return runQueryTransaction(query,async tx=>{
   await tx("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
   const q=n2PreviewQuery(tx),identity=await readN2DatabaseIdentity(q);
   if(mode==="working"?!n2WorkingIdentity(identity):mode!=="fixture-rehearsal"||!n2LoopbackIdentity(identity))reject("formal_target_refused");
   if(!await n2FormalSchemaReady(q))reject("formal_schema_unverified");
   const snapshot=await readN2TransferSnapshot(q,jobId,quoteId,true);
   return {...snapshot,registryClear:Object.values(snapshot.registry).every(x=>x.n===0)};
 });
}
