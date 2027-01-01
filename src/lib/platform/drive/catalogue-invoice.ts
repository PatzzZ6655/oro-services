import type { InvoiceTask } from "@/lib/jobs-app/invoice";
import { draftInvoiceFolder,generalInvoiceFileName,invoiceFillRequests,invoiceModuleDeletes,invoiceModulesOff,invoiceRecordDueDate,type InvoiceModules } from "@/lib/platform/billing/invoice-copy";
import { extractA9DocsText } from "@/lib/platform/invoices/a9-document-content";
import { a10PostFillLayoutEdits,assertA10PaymentIdentity,verifyA10DraftCopy,type A10Template } from "@/lib/platform/invoices/a10-production-template";
import { fillReviewedCatalogueTable,assertCatalogueAmountTable } from "@/lib/platform/invoices/catalogue-amount-table";
import type { CatalogueDocumentPlan } from "@/lib/platform/service-catalogue/document-preflight";
import { copyGeneralTemplate,invoiceDocJson,invoiceDocBatch } from "./invoice-template";

export type CatalogueInvoiceNarrative={primaryObjective:string;tasks:readonly InvoiceTask[];recommendation:string;notesText:string;modules:InvoiceModules};
const revision=(doc:unknown)=>{const id=(doc as {revisionId?:unknown})?.revisionId;if(typeof id!=="string"||!id)throw new Error("Draft revision unavailable.");return id;};
const normal=(s:string)=>s.replace(/\s+/g," ").trim();
export function verifyCatalogueInvoiceIdentity(input:{record:A10Template;doc:unknown;number:string;customer:string;address:string}){
 const text=extractA9DocsText(input.doc);
 assertA10PaymentIdentity(input.record,text);
 const n=normal(text);
 if(!n.includes(input.number)||!n.includes(normal(input.customer))||!n.includes(normal(input.address)))throw new Error("Copied invoice identity does not match the verified job.");
 if(/(?:invoice_number|customer_name|property_address)\b/.test(text))throw new Error("Required invoice placeholders remain.");
}

/** Writes only a freshly copied verified V4 General draft. Source template
 * remains unchanged; every writable Docs batch uses requiredRevisionId.
 * No registration, status transition, PDF export or send happens here. */
export async function writeCatalogueGeneralInvoiceCopy(input:{
 plan:CatalogueDocumentPlan;record:A10Template;number:string;customer:string;address:string;
 narrative:CatalogueInvoiceNarrative;token:string;fetchImpl:typeof fetch;env:object;
}):Promise<{docId:string;verifiedTable:true}>{
 const {plan,record}=input;
 if(plan.mode!=="new_general_invoice"||record.kind!=="general"||record.business!==plan.identity.business||!input.customer.trim()||!input.address.trim())throw new Error("Expected verified General invoice identity.");
 const prefix=record.business==="emoro"?"EMB_INV_":"EMP_INV_";
 if(!new RegExp("^"+prefix+"\\d+$").test(input.number))throw new Error("Invalid reserved invoice number.");
 const issueDate=plan.identity.asOf,dueDate=invoiceRecordDueDate("general",issueDate);
 const name=generalInvoiceFileName({number:input.number,address:input.address,issueDate,business:record.business});
 const copied=await copyGeneralTemplate({token:input.token,business:record.business,name,templateId:record.docId,fetchImpl:input.fetchImpl});
 if(copied.id===record.docId)throw new Error("Protected invoice template cannot be edited.");
 await verifyA10DraftCopy({record,docId:copied.id,expectedParentId:draftInvoiceFolder[record.business],token:input.token,fetchImpl:input.fetchImpl,env:input.env});
 const read=()=>invoiceDocJson(input.token,copied.id,input.fetchImpl);
 const write=(requests:readonly unknown[],requiredRevisionId:string)=>invoiceDocBatch(input.token,copied.id,requests,input.fetchImpl,requiredRevisionId);
 const modules:InvoiceModules={...invoiceModulesOff,...input.narrative.modules,materials:false,callout:false,variation:false,deduction:false};
 let doc=await read();assertA10PaymentIdentity(record,extractA9DocsText(doc));
 const deletes=invoiceModuleDeletes(doc,modules,{preservePayment:true});
 if(deletes.length){await write(deletes,revision(doc));doc=await read();assertA10PaymentIdentity(record,extractA9DocsText(doc));}
 const requests=invoiceFillRequests({customerName:input.customer,address:input.address,invoiceNumber:input.number,issueDate,dueDate,primaryObjective:input.narrative.primaryObjective,tasks:input.narrative.tasks,recommendation:modules.recommendation?input.narrative.recommendation:"",notesMode:modules.customNote?"custom":"remove",notesText:modules.customNote?input.narrative.notesText:"",keepRecommendation:modules.recommendation,keepCustomNote:modules.customNote,kind:"general",business:record.business});
 await write(requests,revision(doc));
 const verify=(value:unknown)=>verifyCatalogueInvoiceIdentity({record,doc:value,number:input.number,customer:input.customer,address:input.address});
 await fillReviewedCatalogueTable({snapshot:plan.snapshot,readDraft:read,writeDraft:write,verifyDraftIdentity:verify});
 doc=await read();verify(doc);const layout=a10PostFillLayoutEdits(doc);
 if(layout.length)await write(layout,revision(doc));
 doc=await read();verify(doc);assertCatalogueAmountTable(doc,plan.snapshot);
 return {docId:copied.id,verifiedTable:true};
}
