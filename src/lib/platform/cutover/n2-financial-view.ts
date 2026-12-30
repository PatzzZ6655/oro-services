import type {Query} from "@/lib/jobs/queries";
import type {Business} from "@/lib/jobs-app/types";
import {openN2Runtime} from "./n2-runtime";
import {lookupN2Authority} from "./n2-authority";
import {resolveN1Owner,strictPageId,readN1NotionIdentity} from "./n1-ownership";
import {runQueryTransaction} from "@/lib/platform/invoices/query-transaction";
import {platformSources} from "@/lib/platform/catalog";
import {notionInvoiceDeskState} from "@/lib/platform/invoices/sent-status";

const hold=(reason:string):never=>{throw Error("N2 financial review: "+reason)};
const key=(id:string)=>strictPageId(id);
const clean=(v:unknown)=>typeof v==="string"?v.trim():"";
const amount=(v:unknown)=>v==null?"":typeof v==="string"||typeof v==="number"?String(v):hold("invalid_amount");
const normSql=(col:string)=>`lower(replace(${col},'-',''))`;
export type N2FinancialScope={query:Query;jobId:string;business:Business;identities:string[];revision:number};
/** Only registered, promoted identities have an authoritative read view. A
 * prepared or historical (not yet promoted) identity requires review. Legacy
 * financial writes remain disabled on this scope until each action has its
 * own verified current-revision and child/document proof. */
export async function openN2FinancialScope(input:{jobId:string;business:Business;query?:Query|null;env?:object}):Promise<N2FinancialScope|null>{
 const q=await openN2Runtime(input.query,input.env??process.env);if(!q)return null;
 const id=key(input.jobId);
 const authority=await lookupN2Authority(q,id,input.business);
 if(!authority){
  const history=await q("SELECT job_id FROM platform.job_calendar_historical_holds WHERE job_id=$1",[id]);
  if(history.length)hold("historical_job_requires_review");
  return null;
 }
 if(authority.phase!=="promoted")hold("prepared_or_held");
 const owner=await resolveN1Owner({jobId:id,business:input.business,query:q,mode:"read",env:input.env});
 if(owner.source!=="neon"||key(owner.id)!==authority.job_id)hold("authority_unverified");
 const aliases=await q<{alias_id:string;business:string}>("SELECT alias_id,business FROM platform.job_source_alias WHERE job_id=$1 ORDER BY alias_id",[authority.job_id]);
 const identities=[authority.job_id,...aliases.map(a=>{if(a.business!==input.business)hold("alias_brand");return key(a.alias_id)})];
 if(new Set(identities).size!==identities.length)hold("duplicate_alias");
 return {query:q,jobId:owner.id,business:input.business,identities,revision:authority.revision};
}
type Row={notion_id:string;business:string;job_id:string;number:string;status:string|null;issue_date:string|null;amount_ex:string|number|null;invoice_type?:string|null;paid_date?:string|null;pricing_type?:string|null;selected_option?:string|null;option_a_min?:string|number|null;option_a_max?:string|number|null;option_b_min?:string|number|null;option_b_max?:string|number|null;inactive?:boolean;document_status?:string|null;delivery_status?:string|null;payment_status?:string|null;property_id?:string|null;customer_id?:string|null;property_brand?:string|null;customer_brand?:string|null};
type Pointer={parent_id:string;business:string;label:string;external_id:string|null;url:string|null};
const idFromUrl=(url:string)=>{if(!url)return "";let parsed:URL;try{parsed=new URL(url)}catch{return hold("invalid_document_url")}if(parsed.protocol!=="https:"||!['drive.google.com','docs.google.com'].includes(parsed.hostname)||parsed.username||parsed.password||parsed.port)hold("unverified_document_url");const id=parsed.pathname.match(/\/(?:file|document|spreadsheets|presentation)\/d\/([A-Za-z0-9_-]+)(?:\/|$)/)?.[1]??parsed.searchParams.get("id")??"";if(!id||!(/^[A-Za-z0-9_-]+$/.test(id)))hold("unverified_document_pointer");return id};
function pointer(p:Pointer|undefined){
 const external=clean(p?.external_id),url=clean(p?.url);const fromUrl=idFromUrl(url);
 if(external&&!/^[A-Za-z0-9_-]+$/.test(external))hold("invalid_document_id");
 if(p&&!external&&!fromUrl)hold("empty_stored_pointer");
 if(external&&fromUrl&&external!==fromUrl)hold("pointer_mismatch");
 return {id:external||fromUrl,url};
}
function mergedPointers(a:Pointer|undefined,b:Pointer|undefined){const x=pointer(a),y=pointer(b);if(x.id&&y.id&&x.id!==y.id)hold("conflicting_pdf_pointers");return {id:x.id||y.id,url:y.url||x.url};}
const pdfHref=(p:{id:string;url:string})=>p.url||(p.id?`https://drive.google.com/file/d/${p.id}/view`:"");
const docHref=(p:{id:string;url:string})=>p.url||(p.id?`https://docs.google.com/document/d/${p.id}/edit`:"");
/** No Notion/Drive lookup or shadow enrichment. Unreconciled newer billing or
 * link records cause explicit hold rather than an empty/partial list. */
async function exactRows(scope:N2FinancialScope,kind:"quote"|"invoice"){
 return runQueryTransaction(scope.query,async q=>{
 await q("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
 const confirmed=await openN2FinancialScope({jobId:scope.jobId,business:scope.business,query:q,env:{PLATFORM_N2_AUTHORITY_REQUIRED:"1"}});
 if(!confirmed||confirmed.revision!==scope.revision||JSON.stringify(confirmed.identities)!==JSON.stringify(scope.identities))hold("authority_snapshot_changed");
const old=scope.identities;const canonical=key(scope.jobId);
 const checks=await q<{n:number}>(`SELECT (SELECT count(*) FROM platform.billing_docs WHERE ${normSql("job_id")}=ANY($1::text[]) AND kind=$2)
 + CASE WHEN $2='quote' THEN (SELECT count(*) FROM platform.flourish_quotes WHERE ${normSql("job_id")}=ANY($1::text[])) + (SELECT count(*) FROM platform.quote_links WHERE ${normSql("job_id")}=ANY($1::text[])) ELSE 0 END AS n`,[old,kind]);
 if(checks.length!==1||Number(checks[0]?.n)!==0)hold("unreconciled_billing_or_links");
 const rows=kind==="quote"?await q<Row>(`SELECT r.notion_id,r.business,r.job_id,r.quote_number AS number,r.status,r.issue_date,r.quoted_amount_ex_gst AS amount_ex,r.pricing_type,r.selected_option,r.option_a_min,r.option_a_max,r.option_b_min,r.option_b_max,(to_jsonb(r)->>'inactive')::boolean AS inactive,r.property_id,r.customer_id,p.business AS property_brand,c.business AS customer_brand FROM platform.quotes r LEFT JOIN platform.properties p ON p.notion_id=r.property_id LEFT JOIN platform.contacts c ON c.notion_id=r.customer_id WHERE ${normSql("r.job_id")}=ANY($1::text[]) ORDER BY r.notion_id`,[old]):await q<Row>(`SELECT r.notion_id,r.business,r.job_id,r.invoice_number AS number,r.status,r.issue_date,r.amount_ex_gst AS amount_ex,r.invoice_type,r.paid_date,(to_jsonb(r)->>'inactive')::boolean AS inactive,to_jsonb(r)->>'document_status' AS document_status,to_jsonb(r)->>'delivery_status' AS delivery_status,to_jsonb(r)->>'payment_status' AS payment_status,r.property_id,r.customer_id,p.business AS property_brand,c.business AS customer_brand FROM platform.invoices r LEFT JOIN platform.properties p ON p.notion_id=r.property_id LEFT JOIN platform.contacts c ON c.notion_id=r.customer_id WHERE ${normSql("r.job_id")}=ANY($1::text[]) ORDER BY r.notion_id`,[old]);
 const ids=new Set<string>(),numbers=new Set<string>();
 for(const row of rows){
  if(row.inactive===true)hold("inactive_financial_child");
  if((row.property_id&&row.property_brand!==scope.business)||(row.customer_id&&row.customer_brand!==scope.business))hold("child_relationship_brand");
  const id=key(row.notion_id),number=clean(row.number);if(key(row.job_id)!==canonical||row.business!==scope.business||!number||ids.has(id)||numbers.has(number.toLowerCase()))hold("child_identity_or_brand");
  // A real invoice/quote prefix is an additional brand check, never inferred from title.
  const prefix=scope.business==="emporo"?"EMP_":"EMB_";if(!number.toUpperCase().startsWith(prefix))hold("number_brand_or_test");
  ids.add(id);numbers.add(number.toLowerCase());
 }
 const attached=await q<{n:number}>(`SELECT (SELECT count(*) FROM platform.billing_docs WHERE kind=$1 AND lower(trim(coalesce(nullif(number,''),nullif(sections->>CASE WHEN $1='quote' THEN 'quoteNumber' ELSE 'invoiceNumber' END,''),note,'')))=ANY($2::text[]))
 + CASE WHEN $1='quote' THEN (SELECT count(*) FROM platform.quote_links WHERE lower(trim(quote_id))=ANY($2::text[]) OR lower(replace(quote_id,'-',''))=ANY($3::text[])) + (SELECT count(*) FROM platform.flourish_quotes WHERE lower(trim(quote_number))=ANY($2::text[])) ELSE 0 END AS n`,[kind,[...numbers],[...ids]]);
 if(attached.length!==1||Number(attached[0]?.n)!==0)hold("unreconciled_financial_number_or_link");
 const docs=await q<Pointer>(`SELECT parent_id,business,label,external_id,url FROM platform.documents WHERE parent_kind=$1 AND ${normSql("parent_id")}=ANY($2::text[]) ORDER BY parent_id,label`,[kind,[...ids]]);
 const pointers=new Map<string,Map<string,Pointer>>();
 for(const doc of docs){const id=key(doc.parent_id);if(doc.business!==scope.business||!ids.has(id)||!clean(doc.label))hold("document_brand_or_parent");const map=pointers.get(id)??new Map<string,Pointer>();if(map.has(doc.label))hold("duplicate_document_label");map.set(doc.label,doc);pointers.set(id,map)}
 return rows.map(row=>({row,docs:pointers.get(key(row.notion_id))??new Map<string,Pointer>()}));
 });
}
export async function readN2QuoteList(scope:N2FinancialScope){
 return (await exactRows(scope,"quote")).map(({row,docs})=>{
  if([...docs.keys()].some(label=>! /^(quote|variation_1|variation_2|aftercare|fence)_(doc|pdf|url)$/.test(label)))hold("unknown_quote_document_label");
  const side=(label:string)=>{const doc=pointer(docs.get(`${label}_doc`));const pdf=mergedPointers(docs.get(`${label}_pdf`),docs.get(`${label}_url`));return {docId:doc.id,docUrl:docHref(doc),pdfUrl:pdfHref(pdf)}};
  const main=side("quote"),v1=side("variation_1"),v2=side("variation_2"),fence=side("fence"),aftercare=side("aftercare");
  return {pageId:row.notion_id,quoteId:row.number,docId:main.docId,docUrl:main.docUrl,pdfUrl:main.pdfUrl,doc1:v1.docId,doc1Url:v1.docUrl,pdf1Url:v1.pdfUrl,doc2:v2.docId,doc2Url:v2.docUrl,pdf2Url:v2.pdfUrl,aftercareDocId:aftercare.docId,aftercareDocUrl:aftercare.docUrl,aftercarePdfUrl:aftercare.pdfUrl,fenceDocId:fence.docId,fenceDocUrl:fence.docUrl,fencePdfUrl:fence.pdfUrl,fenceQuote:Boolean(fence.docId)&&!main.docId,moved1:false,moved2:false,fenceFiled:"",formalPdfVersions:[],status:row.status??"",decisionStatus:row.status??"",source:"formal",description:"",amountEx:amount(row.amount_ex),amountInc:"",emailText:"",notionUrl:"",issueDate:row.issue_date??"",pricingType:row.pricing_type??"",selectedOption:row.selected_option??"",optionAMin:amount(row.option_a_min),optionAMax:amount(row.option_a_max),optionBMin:amount(row.option_b_min),optionBMax:amount(row.option_b_max),reviewRequired:true};
 });
}
export async function readN2InvoiceList(scope:N2FinancialScope){
 return (await exactRows(scope,"invoice")).map(({row,docs})=>{
  // Current copy labels are invoice-type-specific; never choose an arbitrary PDF.
  const relevant=[...docs.keys()];
  if(relevant.some(label=>! /^(deposit|general|final|stage_1|stage_2|fence)_(doc|pdf|url)$/.test(label)))hold("unknown_invoice_document_label");const docLabels=relevant.filter(l=>l.endsWith("_doc"));const pdfLabels=relevant.filter(l=>l.endsWith("_pdf"));const urlLabels=relevant.filter(l=>l.endsWith("_url"));
  if(docLabels.length>1||pdfLabels.length>1||urlLabels.length>1||relevant.some(l=>!/(?:_doc|_pdf|_url)$/.test(l)))hold("ambiguous_invoice_document_labels");
  const doc=pointer(docs.get(docLabels[0]??"")),pdf=mergedPointers(docs.get(pdfLabels[0]??""),docs.get(urlLabels[0]??""));
  const state=notionInvoiceDeskState(row.status??"",row.paid_date??"");
  return {id:row.notion_id,invoiceNumber:row.number,docId:doc.id,docUrl:docHref(doc),pdfUrl:pdfHref(pdf),pdfId:pdf.id,amountEx:amount(row.amount_ex),amountInc:"",issueDate:row.issue_date??"",dueDate:"",sent:state.sent,sentAt:"",paidAt:state.paidAt,invoiceType:row.invoice_type??"",reminderSentAt:"",status:row.status??"",documentStatus:row.document_status??"",deliveryStatus:row.delivery_status??"",paymentStatus:row.payment_status??"",reviewRequired:true};
 });
}
type ChildScopeInput={kind:"quote"|"invoice";pageId:string;jobId?:string;business?:Business;query?:Query|null;env?:object;fetchImpl?:typeof fetch;token?:string};
/** A freshly created legacy Notion child may not yet be copied into Neon.
 * Verify the exact live page, data source, one complete Job relation, and the
 * parent job's actual source/brand; a supplied job id alone is not proof. */
async function verifiedUncopiedChild(input:ChildScopeInput){
 const env=input.env??process.env,token=(input.token??(env as {NOTION_TOKEN?:string}).NOTION_TOKEN??"").trim();
 if(!token)hold("unverified_legacy_child");
 const id=key(input.pageId),fetchImpl=input.fetchImpl??fetch;
 const response=await fetchImpl(`https://api.notion.com/v1/pages/${id}`,{method:"GET",headers:{authorization:`Bearer ${token}`,"notion-version":"2025-09-03"},signal:AbortSignal.timeout(8000)}).catch(()=>null);
 if(!response?.ok)hold("unverified_legacy_child");
 const page=await response!.json().catch(()=>null) as {id?:string;archived?:boolean;in_trash?:boolean;parent?:{data_source_id?:string};properties?:{Job?:{relation?:{id?:string}[];has_more?:boolean}}}|null;
 if(!page?.id||key(page.id)!==id||page.archived||page.in_trash||!page.parent?.data_source_id)hold("unverified_legacy_child");
 const source=key(page!.parent!.data_source_id!),kind=input.kind==="quote"?"quotes":"invoices";
 const brands=(["emoro","emporo"] as const).filter(b=>key(platformSources[b][kind])===source);
 const rel=page!.properties?.Job;
 if(brands.length!==1||rel?.has_more===true||!Array.isArray(rel?.relation)||rel.relation.length!==1||!rel.relation[0]?.id)hold("unverified_legacy_child");
 const business=brands[0]!,jobId=key(rel!.relation![0]!.id!);
 if(input.business&&input.business!==business)hold("child_brand_mismatch");
 if(input.jobId&&key(input.jobId)!==jobId)hold("child_job_mismatch");
 const parent=await readN1NotionIdentity(jobId,fetchImpl,{...env,NOTION_TOKEN:token});
 if(parent.business!==business)hold("child_parent_brand_mismatch");
 return {job_id:jobId,business};
}
/** Direct child-only helpers may use ordinary uncopied legacy documents only
 * after positive provider proof. A registered/held parent remains guarded. */
export async function openN2ChildFinancialScope(input:ChildScopeInput):Promise<N2FinancialScope|null>{
 const q=await openN2Runtime(input.query,input.env??process.env);if(!q)return null;
 const table=input.kind==="quote"?"quotes":"invoices";
 const rows=await q<{job_id:string|null;business:string}>(`SELECT job_id,business FROM platform.${table} WHERE ${normSql("notion_id")}=$1`,[key(input.pageId)]);
 if(rows.length>1||rows.length===1&&(!rows[0]?.job_id||!['emoro','emporo'].includes(rows[0].business)))hold("unverified_legacy_child");
 const row=rows[0]??await verifiedUncopiedChild(input);
 if(input.business&&row.business!==input.business)hold("child_brand_mismatch");
 if(input.jobId&&key(row.job_id!)!==key(input.jobId))hold("child_job_mismatch");
 const scope=await openN2FinancialScope({jobId:row.job_id!,business:row.business as Business,query:q,env:input.env});
 // A child absent from the authoritative registry's financial rows cannot be
 // represented as an empty successful read or patched in Notion.
 if(!rows.length&&scope)hold("uncopied_registered_child");
 return scope;
}
export async function assertN2LegacyFinancialJobWrite(input:{jobId:string;business:Business;query?:Query|null;env?:object}){
 if(await openN2FinancialScope(input))hold("legacy_financial_action_requires_review");
}
export async function assertN2LegacyFinancialChildWrite(input:ChildScopeInput){
 if(await openN2ChildFinancialScope(input))hold("legacy_financial_child_action_requires_review");
}
