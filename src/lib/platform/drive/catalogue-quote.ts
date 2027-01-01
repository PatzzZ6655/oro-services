import {quoteWordTemplate,quoteWordFolder,copyQuoteWord,quoteWordFileName,quoteWordBlocked} from "./quote-word";
import {invoiceDocBatch} from "./invoice-template";
import {quotePlaceholderValues,quoteCopyFixRequests,quoteHeaderRequests,quoteAmountRequests,quoteLeftoverPlaceholderRequests,quoteAddressee} from "@/lib/jobs-app/quote-doc";
import {quoteReplaceRequests} from "@/lib/jobs-app/draft-copy";
import {quoteValidUntil} from "@/lib/jobs-app/quote-valid";
import {readQuoteDocText} from "@/lib/platform/billing/quote-pdf";
import {invoiceEditorEntity} from "@/lib/platform/invoices/editor/entities";
import {catalogueFormalQuoteFields,assertCatalogueFormalQuoteSource} from "@/lib/platform/quotes/online/catalogue-formal-draft";
import {formalSnapshotInput,hashBytes} from "@/lib/platform/quotes/online/formal-pdf/source";
import type {CatalogueDocumentPlan} from "@/lib/platform/service-catalogue/document-preflight";
import type {Business} from "@/lib/jobs-app/types";

const normalize=(text:string)=>text.normalize("NFC").replace(/\s+/g," ").trim();
const revision=(doc:unknown)=>{const rev=(doc as {revisionId?:unknown}).revisionId;if(typeof rev!=="string"||!rev)throw Error("Quote source revision unavailable.");return rev;};
async function meta(token:string,id:string,fetchImpl:typeof fetch){
 const res=await fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?fields=id,name,mimeType,trashed,parents,version&supportsAllDrives=true`,{headers:{authorization:`Bearer ${token}`},signal:AbortSignal.timeout(20000)});
 if(!res.ok)throw Error("Quotation file identity unavailable.");
 const row=await res.json() as {id?:string;name?:string;mimeType?:string;trashed?:boolean;parents?:string[];version?:string};
 if(row.id!==id||row.mimeType!=="application/vnd.google-apps.document"||row.trashed!==false||!row.version)throw Error("Quotation file identity changed.");
 return row;
}
export async function verifyCatalogueQuoteTemplate(input:{token:string;business:Business;fetchImpl:typeof fetch}){
 const id=quoteWordTemplate[input.business].one;
 const before=await meta(input.token,id,input.fetchImpl);
 const source=await readQuoteDocText(id,input.fetchImpl,input.token);
 const entity=invoiceEditorEntity(input.business),abn=source.text.match(/\bABN\s*:?\s*([\d ]{11,20})/gi)??[];
 if((source.doc as {documentId?:unknown}).documentId!==id||!abn.some(a=>a.replace(/\D/g,"")===entity.abn.replace(/\D/g,""))||!source.text.toLowerCase().includes(entity.email.toLowerCase())||!["customer_name","property_address","quote_number","issue_date","valid_until","stimated_total","Amount_estimate","{{service_overview}}","{{work_item_1_desc}}"].every(s=>source.text.includes(s)))throw Error("Original single-price quote template was not verified.");
 const after=await meta(input.token,id,input.fetchImpl);
 if(before.version!==after.version)throw Error("Original quote template changed during verification.");
 return {id,version:before.version,text:source.text};
}
export type VerifiedQuoteSource={sourceSha256:string;sourceRevision:string};
/** Existing original template, first new copy only; all writes revision-bound.
 * Readback ties explicit user scope, reviewed line breakdown and full formal
 * source to the single registered quote, never a second quote system. */
export async function writeCatalogueQuoteCopy(input:{plan:CatalogueDocumentPlan;number:string;scope:string;customer:string;address:string;recipientEmail:string;token:string;template:Awaited<ReturnType<typeof verifyCatalogueQuoteTemplate>>;fetchImpl:typeof fetch;now?:Date}):Promise<{docId:string;verifiedTable:true;source:VerifiedQuoteSource}>{
 const {plan,number,token,fetchImpl}=input,business=plan.identity.business;
 if(quoteWordBlocked(number)||input.template.id!==quoteWordTemplate[business].one)throw Error("Protected quote source.");
 const fields=catalogueFormalQuoteFields(plan,input.scope),issue=plan.identity.asOf,validUntil=quoteValidUntil(issue),customer=quoteAddressee({agency:input.customer});
 const name=quoteWordFileName(business,number,input.address,issue);
 if(!customer||!input.address.trim()||!/^\S+@\S+\.\S+$/.test(input.recipientEmail))throw Error("Verified job customer and email required.");
 const copied=await copyQuoteWord({token,business,pricing:"one",name,fetchImpl});
 const metadata=await meta(token,copied.id,fetchImpl);
 if(metadata.name!==name||metadata.parents?.length!==1||metadata.parents[0]!==quoteWordFolder[business])throw Error("New quote draft is not in the verified folder.");
 const original=await readQuoteDocText(copied.id,fetchImpl,token),doc=original.doc;
 if((doc as {documentId?:unknown}).documentId!==copied.id||original.text!==input.template.text||(await meta(token,input.template.id,fetchImpl)).version!==input.template.version)throw Error("Quote copy does not match the verified original.");
 const proseRequests=quoteReplaceRequests(quotePlaceholderValues(fields.sections)).map(request=>{
  if(request.replaceAllText.containsText.text==="{{work_item_1_desc}}")return {...request,replaceAllText:{...request.replaceAllText,replaceText:fields.sections.workItems[0]!.desc}};
  return request;
 });
 const requests=[...proseRequests,...quoteCopyFixRequests({docText:original.text,today:issue,addressee:customer}),...quoteHeaderRequests({docText:original.text,quoteId:number,issueDate:issue,validUntil,address:input.address}),...quoteAmountRequests(original.text,fields.amount),{replaceAllText:{containsText:{text:"variation_threshold",matchCase:true},replaceText:""}},...quoteLeftoverPlaceholderRequests(original.text)];
 await invoiceDocBatch(token,copied.id,requests,fetchImpl,revision(doc));
 const result=await readQuoteDocText(copied.id,fetchImpl,token);
 const ref={business,jobId:plan.identity.jobId,quoteId:number,docId:copied.id,recipientEmail:input.recipientEmail};
 if((result.doc as {documentId?:unknown}).documentId!==copied.id||result.title!==name)throw Error("Created quotation identity changed.");
 assertCatalogueFormalQuoteSource(plan,ref,result.text,input.now??new Date());
 const source=formalSnapshotInput(ref,result.text,input.now??new Date());
 if(normalize(source.address??"")!==normalize(input.address)||normalize(source.customerName??"")!==normalize(customer)||normalize(String((source.scopeItems as string[])[0]))!==normalize(input.scope))throw Error("Quote scope or customer was altered.");
 if(!normalize(result.text).includes(normalize(fields.sections.workItems[0]!.desc)))throw Error("Quote itemised pricing was altered.");
 return {docId:copied.id,verifiedTable:true,source:{sourceSha256:hashBytes(result.text),sourceRevision:revision(result.doc)}};
}
